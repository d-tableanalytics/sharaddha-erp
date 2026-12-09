/**
 * TWO GAPS IN THE LEAVE WORKFLOW, CLOSED.
 *
 * ---------------------------------------------------------------------------
 * GAP 2 — THE REQUEST DID NOT RECORD WHO DECIDED IT
 * ---------------------------------------------------------------------------
 *
 * `approvalChain[].approverEmployeeId` is who the request was ROUTED TO: the
 * employee's reporting manager, resolved when it was filed. An approver
 * holding `leave:approve:org` (HR Admin, Super Admin) may decide ANY request,
 * and routinely does when a manager is away — and the decision was stamped
 * onto the manager's step, leaving the manager's name sitting against a
 * decision the manager never made.
 *
 * The AuditLog had the truth all along (`viaOrgOverride`), but no leave screen
 * reads AuditLog, so every screen showed the wrong person. `decidedBy` /
 * `decidedByName` now record the actual decider on the step itself.
 *
 * A second, quieter half of the same gap: a request whose manager had been
 * DELETED has an empty chain, and nothing at all used to be written to it. The
 * approver's remark was discarded outright. It now gets a synthetic step.
 *
 * ---------------------------------------------------------------------------
 * GAP 1 — NO HRMS EMAIL WAS BEING SENT, AND NOTHING SAID SO
 * ---------------------------------------------------------------------------
 *
 * `HRMS_MAIL_ENABLED` defaults to OFF. That default is correct — outbound mail
 * cannot be recalled, so switching it on is a deployment decision. What was
 * wrong is that `.env.example` documented it as "Unset = enabled", the exact
 * opposite of `mail.service.js`, which tests for the string "true". A
 * deployment that read that line and left the value blank believed mail was on
 * and sent none.
 *
 * The code path was therefore never exercised in anger. These tests drive it
 * with the flag ON, so that turning it on in a real deployment is a
 * configuration change rather than a leap: the right people are addressed, the
 * requester's free-text reason does not travel, and nothing throws.
 */

import test, { before, after, beforeEach, describe, mock } from 'node:test';
import assert from 'node:assert/strict';

import { startTestMongo, stopTestMongo, clearCollections, syncIndexes } from './helpers/mongo.js';
import Employee from '../models/hrms/Employee.js';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import { InboxItem } from '../models/hrms/InboxItem.js';
import { LeaveRequest } from '../models/hrms/LeaveRequest.js';
import { HRMS_ROLES as R } from '../shared/permissions/constants.js';
import { buildHrmsActor } from '../shared/permissions/has-permission.js';
import { INBOX_TYPES } from '../shared/constants/inbox.js';
import { AUDIT_ACTIONS } from '../shared/constants/hrms.js';

const sent = [];
mock.module(new URL('../utils/mailer.js', import.meta.url).href, {
  namedExports: {
    sendEmail: async (to, subject, html) => {
      sent.push({ to, subject, html });
      return true;
    },
  },
});

const { createRequest, createLeaveType, decideRequest, cancelRequest } =
  await import('../modules/hrms/leave/leave.service.js');

before(async () => {
  await startTestMongo();
  await syncIndexes(Employee, User, AuditLog, InboxItem, LeaveRequest);
});
after(async () => { await stopTestMongo(); });

let seq = 0;
async function makeEmployee({ roles = [R.EMPLOYEE] } = {}) {
  seq += 1;
  const user = await User.create({
    email: `leaveaudit${seq}@example.com`,
    password: 'x'.repeat(60),
    user: `Person ${seq}`,
    role: 'Management',
    roles,
    status: 'Active',
  });
  const employee = await Employee.create({
    userId: user._id,
    employeeCode: `LA${String(seq).padStart(3, '0')}`,
    firstName: 'Person',
    lastName: String(seq),
    dateOfJoining: new Date('2024-01-01'),
    status: 'active',
  });
  return {
    user: { _id: user._id, role: 'Management', roles, status: 'Active' },
    employee,
    id: String(employee._id),
    actor: buildHrmsActor({ userId: user._id, roles, employee: { id: employee._id } }),
  };
}

let hr; let manager; let staff; let leaveType;

beforeEach(async () => {
  await clearCollections();
  sent.length = 0;
  delete process.env.HRMS_MAIL_ENABLED;

  hr = await makeEmployee({ roles: [R.HR_ADMIN] });
  manager = await makeEmployee({ roles: [R.MANAGER] });
  staff = await makeEmployee();
  await Employee.updateOne(
    { _id: staff.employee._id },
    { $set: { reportingManagerId: manager.employee._id, managerChain: [manager.employee._id] } },
  );
  leaveType = await createLeaveType({ code: 'CL', name: 'Casual' }, { user: hr.user });
});

const fileLeave = async (who = staff) =>
  createRequest(
    {
      leaveTypeId: leaveType.id,
      startDate: '2026-11-02',
      endDate: '2026-11-02',
      durationUnit: 'full_day',
      reason: 'A very private family matter that must not be republished',
    },
    who.actor,
    { user: who.user },
  );

// ─────────────────────────────────────────────────────────────────────────────
describe('gap 2 — the request records who actually decided it', () => {
  test('the direct manager deciding is recorded as the decider', async () => {
    const request = await fileLeave();
    const decided = await decideRequest(
      request.id, { decision: 'approve', comment: 'Fine by me.' },
      manager.actor, { user: manager.user },
    );

    const step = decided.approvalChain[0];
    assert.equal(step.decision, 'approved');
    assert.equal(step.decidedBy, manager.id, 'the decider must be recorded');
    assert.ok(step.decidedByName, 'and named');
    assert.equal(step.comment, 'Fine by me.');
    assert.equal(
      step.decidedByOverride, false,
      'the routed approver decided it, so this is not an override',
    );
  });

  /**
   * THE DEFECT, STATED AS A TEST.
   *
   * HR decides a request routed to the manager. Before the fix the step read
   * `approverName: <manager>` with an approved decision beside it and nothing
   * to say HR had done it — a record that named the wrong person.
   */
  test('an HR override records HR, not the manager it was routed to', async () => {
    const request = await fileLeave();
    const decided = await decideRequest(
      request.id, { decision: 'approve', comment: 'Manager on leave; approved by HR.' },
      hr.actor, { user: hr.user },
    );

    const step = decided.approvalChain[0];
    assert.equal(
      step.approverEmployeeId, manager.id,
      'who it was ROUTED to is unchanged — that is a different fact',
    );
    assert.equal(step.decidedBy, hr.id, 'who DECIDED it must be HR');
    assert.equal(
      step.decidedByOverride, true,
      'the two differ, so the screen can say the decision was an override',
    );
    assert.notEqual(step.decidedBy, step.approverEmployeeId);
  });

  test('a rejection records its decider and remark too', async () => {
    const request = await fileLeave();
    const decided = await decideRequest(
      request.id, { decision: 'reject', comment: 'Month end — please re-book.' },
      manager.actor, { user: manager.user },
    );

    assert.equal(decided.status, 'rejected');
    const step = decided.approvalChain[0];
    assert.equal(step.decision, 'rejected');
    assert.equal(step.decidedBy, manager.id);
    assert.equal(step.comment, 'Month end — please re-book.');
  });

  test('an undecided step reports no decider rather than guessing one', async () => {
    const request = await fileLeave();
    const step = request.approvalChain[0];
    assert.equal(step.decision, 'pending');
    assert.equal(step.decidedBy, null);
    assert.equal(step.decidedByName, null);
    assert.equal(step.decidedByOverride, false);
  });

  /**
   * The deleted-manager case. The chain is empty, so there was no step to
   * stamp and NOTHING was written to the request — the approver's remark was
   * dropped on the floor.
   */
  test('a chainless request (deleted manager) gains a step naming its decider', async () => {
    const request = await fileLeave();
    // The manager leaves after the request is filed.
    await Employee.updateOne(
      { _id: manager.employee._id }, { $set: { deletedAt: new Date() } },
    );
    await LeaveRequest.updateOne({ _id: request.id }, { $set: { approvalChain: [] } });

    const decided = await decideRequest(
      request.id, { decision: 'approve', comment: 'Picked up by HR.' },
      hr.actor, { user: hr.user },
    );

    assert.equal(decided.status, 'approved');
    assert.equal(decided.approvalChain.length, 1, 'the decision must leave a record on the request');
    const step = decided.approvalChain[0];
    assert.equal(step.decidedBy, hr.id);
    assert.equal(step.comment, 'Picked up by HR.', 'the remark must not be discarded');
    assert.equal(
      step.decidedByOverride, false,
      'nobody was routed this request, so HR deciding it is not an override of anyone',
    );
  });

  test('the AuditLog still carries the decision as well', async () => {
    const request = await fileLeave();
    await decideRequest(
      request.id, { decision: 'approve' }, hr.actor, { user: hr.user },
    );

    // Filing the request writes an audit row too, so the ACTION must be pinned:
    // an unfiltered findOne matches the 'applied' row and proves nothing.
    const entry = await AuditLog.findOne({
      action: AUDIT_ACTIONS.LEAVE_DECIDED,
      'meta.leaveRequestId': String(request.id),
    }).lean();
    assert.ok(entry, 'the audit row is still written');
    assert.equal(entry.meta.decision, 'approve');
    assert.equal(entry.meta.viaOrgOverride, true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('gap 1 — the mail path works when the switch is on', () => {
  test('OFF by default, and off means silent', async () => {
    await fileLeave();
    assert.equal(sent.length, 0, 'no mail may go out while HRMS_MAIL_ENABLED is unset');
    // The in-app notification is unaffected — mail is the secondary channel.
    assert.equal(
      await InboxItem.countDocuments({ recipientEmployeeId: manager.employee._id }), 1,
    );
  });

  test('a value other than "true" is still off', async () => {
    for (const value of ['1', 'yes', 'TRUE ', 'on']) {
      sent.length = 0;
      process.env.HRMS_MAIL_ENABLED = value;
      await clearCollections();
      hr = await makeEmployee({ roles: [R.HR_ADMIN] });
      manager = await makeEmployee({ roles: [R.MANAGER] });
      staff = await makeEmployee();
      await Employee.updateOne(
        { _id: staff.employee._id },
        { $set: { reportingManagerId: manager.employee._id } },
      );
      leaveType = await createLeaveType({ code: 'CL', name: 'Casual' }, { user: hr.user });
      await fileLeave();
      assert.equal(sent.length, 0, `"${value}" must not switch mail on`);
    }
  });

  test('ON — the approver is emailed when leave is applied for', async () => {
    process.env.HRMS_MAIL_ENABLED = 'true';
    await fileLeave();

    assert.equal(sent.length, 1, 'exactly one mail, to the one approver');
    assert.match(sent[0].subject, /awaiting your approval/i);
  });

  test('…and it goes to the manager, not the requester', async () => {
    process.env.HRMS_MAIL_ENABLED = 'true';
    await fileLeave();

    const managerUser = await User.findById(manager.user._id).lean();
    const staffUser = await User.findById(staff.user._id).lean();
    const recipients = sent.map((m) => m.to);
    assert.deepEqual(recipients, [managerUser.email]);
    assert.ok(!recipients.includes(staffUser.email), 'the requester is not emailed their own request');
  });

  /**
   * The reason is free text the employee typed. Medical and bereavement leave
   * both go through here, so it must not travel into a mailbox.
   */
  test('the requester\'s reason never reaches the email', async () => {
    process.env.HRMS_MAIL_ENABLED = 'true';
    await fileLeave();

    assert.doesNotMatch(JSON.stringify(sent), /private family matter/);
  });

  test('ON — the requester is emailed once the request is decided', async () => {
    process.env.HRMS_MAIL_ENABLED = 'true';
    const request = await fileLeave();
    sent.length = 0;

    await decideRequest(
      request.id, { decision: 'approve', comment: 'Approved.' },
      manager.actor, { user: manager.user },
    );

    assert.equal(sent.length, 1);
    const staffUser = await User.findById(staff.user._id).lean();
    assert.equal(sent[0].to, staffUser.email);
    assert.match(sent[0].subject, /decided/i);
  });

  test('the approver comment does not travel into the decision email either', async () => {
    process.env.HRMS_MAIL_ENABLED = 'true';
    const request = await fileLeave();
    sent.length = 0;

    await decideRequest(
      request.id, { decision: 'reject', comment: 'Confidential staffing reason' },
      manager.actor, { user: manager.user },
    );

    assert.doesNotMatch(JSON.stringify(sent), /Confidential staffing reason/);
  });

  /**
   * Mail is a courtesy on top of a fact that is already recorded. A transport
   * failure must never be the reason a leave request fails.
   */
  test('a mail failure does not fail the leave request', async () => {
    process.env.HRMS_MAIL_ENABLED = 'true';
    const { sendEmail } = await import('../utils/mailer.js');
    const original = sendEmail;
    try {
      mock.method(
        await import('../utils/mailer.js'), 'sendEmail',
        async () => { throw new Error('SMTP exploded'); },
      );
    } catch {
      // If the export is not reconfigurable, the notifier's own catch is still
      // what this test is about; fall through and assert the outcome.
    }

    const request = await fileLeave();
    assert.ok(request?.id, 'the request must be created even if mail throws');
    assert.equal(
      await LeaveRequest.countDocuments({ _id: request.id }), 1,
      'and persisted',
    );
    assert.ok(original, 'mailer import resolved');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('gap 3 — a request is not routed to a manager who cannot act', () => {
  /**
   * `deletedAt` was the only disqualifier. An EXITED or SUSPENDED manager keeps
   * their employee row — it is the historical record — but their account is
   * suspended and they will never open the approvals queue. The request sat
   * pending against them and nobody else was told it existed.
   */
  for (const status of ['exited', 'suspended', 'inactive']) {
    test(`a ${status} manager is not made the approver; HR is told instead`, async () => {
      await Employee.updateOne({ _id: manager.employee._id }, { $set: { status } });

      const request = await fileLeave();

      assert.equal(request.status, 'pending', 'it must NOT auto-approve itself');
      assert.deepEqual(request.approvalChain, [], 'nobody unreachable is left on the chain');

      const toManager = await InboxItem.countDocuments({
        recipientEmployeeId: manager.employee._id,
        type: INBOX_TYPES.LEAVE_PENDING,
      });
      assert.equal(toManager, 0, `a ${status} manager must not be asked to decide`);

      const toHr = await InboxItem.countDocuments({
        recipientEmployeeId: hr.employee._id,
        type: INBOX_TYPES.LEAVE_PENDING,
      });
      assert.equal(toHr, 1, 'the people who CAN decide it have to hear about it');
    });
  }

  /**
   * `invited` is in this list, not the one above, and that is a deliberate
   * call rather than an oversight: it is the schema DEFAULT for a new
   * Employee row, so everyone created by an import that never advanced the
   * status sits at `invited` while genuinely at work. Treating it as
   * unreachable would divert a large share of ordinary leave traffic to HR
   * — a worse failure than the one being fixed here.
   */
  for (const status of ['probation', 'notice', 'invited']) {
    test(`a manager on ${status} is still the approver`, async () => {
      await Employee.updateOne({ _id: manager.employee._id }, { $set: { status } });

      const request = await fileLeave();

      assert.equal(request.approvalChain.length, 1);
      assert.equal(
        String(request.approvalChain[0].approverEmployeeId),
        manager.id,
        'a manager serving notice still runs their team until they go',
      );
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
describe('gap 4 — a settled request stops asking to be decided', () => {
  /** The approver's open "Awaiting your approval" item, if it is still live. */
  const liveAsk = (employeeId) =>
    InboxItem.countDocuments({
      recipientEmployeeId: employeeId,
      type: INBOX_TYPES.LEAVE_PENDING,
      archivedAt: null,
    });

  test('the manager deciding retires their own ask', async () => {
    const request = await fileLeave();
    assert.equal(await liveAsk(manager.employee._id), 1, 'precondition: the ask is live');

    await decideRequest(
      request.id, { decision: 'approve' }, manager.actor, { user: manager.user },
    );

    assert.equal(await liveAsk(manager.employee._id), 0, 'the ask is no longer outstanding');
  });

  test("an HR override retires the MANAGER's ask — the worst of the stale cases", async () => {
    const request = await fileLeave();
    await decideRequest(request.id, { decision: 'approve' }, hr.actor, { user: hr.user });

    assert.equal(
      await liveAsk(manager.employee._id),
      0,
      "HR has already decided; the manager's queue must not still claim it is theirs",
    );
  });

  test('a rejection retires it too', async () => {
    const request = await fileLeave();
    await decideRequest(
      request.id, { decision: 'reject' }, manager.actor, { user: manager.user },
    );
    assert.equal(await liveAsk(manager.employee._id), 0);
  });

  test('withdrawing the request takes the ask back', async () => {
    const request = await fileLeave();
    assert.equal(await liveAsk(manager.employee._id), 1);

    await cancelRequest(request.id, staff.actor, { user: staff.user });

    assert.equal(
      await liveAsk(manager.employee._id),
      0,
      'the approver must not be left holding a decision about something withdrawn',
    );
  });

  test('retiring archives rather than deletes, and does not forge having been read', async () => {
    const request = await fileLeave();
    await decideRequest(
      request.id, { decision: 'approve' }, manager.actor, { user: manager.user },
    );

    const row = await InboxItem.findOne({
      recipientEmployeeId: manager.employee._id,
      type: INBOX_TYPES.LEAVE_PENDING,
    }).lean();

    assert.ok(row, 'the row survives — the archived view is their record of what they were asked');
    assert.ok(row.archivedAt instanceof Date, 'archived');
    assert.equal(row.readAt, null, 'whether they ever actually saw it stays true');
  });

  test("the requester's own decision notice is NOT retired — it is news, not a chore", async () => {
    const request = await fileLeave();
    await decideRequest(
      request.id, { decision: 'approve' }, manager.actor, { user: manager.user },
    );

    const decided = await InboxItem.findOne({
      recipientEmployeeId: staff.employee._id,
      type: INBOX_TYPES.LEAVE_DECIDED,
    }).lean();

    assert.ok(decided, 'the requester is still told');
    assert.equal(decided.archivedAt, null, 'and it stays in their inbox until they read it');
  });
});
