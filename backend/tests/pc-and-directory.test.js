/**
 * PC, assignment restriction, the employee directory, and the salesperson field.
 *
 * Four changes that share one question — WHO is this person and what may they
 * do to somebody else's work — so they are proved together:
 *
 *   1. the pickers and the assignment endpoints offer and accept EMPLOYEES only
 *   2. a PC may work and finish a task assigned to somebody else
 *   3. only a PC (or the wildcard) may decide who does a task
 *   5. an FMS order carries a salesperson, and it must be an employee
 *
 * Everything runs against an in-memory MongoDB (tests/helpers/mongo.js). No
 * mail is sent: the suite never loads `.env`, so SMTP_HOST and
 * HRMS_MAIL_ENABLED are unset and `sendInboxMail` returns at its first gate.
 */

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import User from '../models/User.js';
import Employee from '../models/hrms/Employee.js';
import Delegation from '../models/Delegation.js';
import { ChecklistRoutine, ChecklistOccurrence } from '../models/Checklist.js';
import { O2dOrder } from '../models/o2d/O2dOrder.js';
import delegationRoutes from '../modules/delegation/delegation.routes.js';
import checklistRoutes from '../modules/checklist/checklist.routes.js';
import { listEmployeeAccounts, isEmployeeAccount } from '../utils/employeeDirectory.js';
import { resolveBuddyChain, resolveActiveAssignee, BuddyChainError } from '../modules/workqueue/buddy.service.js';
import { createOrder, updateOrder, resolveSalesPerson } from '../modules/o2d/order.service.js';
import { seedO2dStages } from '../config/seedO2dStages.js';
import { assertSafeMongoUri, isLocalMongoUri } from '../config/database.js';
import { buildTestApp, stubProtect, withServer, get, post, put, patch } from './helpers/http.js';
import { startTestMongo, stopTestMongo, clearCollections } from './helpers/mongo.js';

const DP = '/api/v1/delegation';
const CP = '/api/v1/checklist';

let seq = 0;

/** A real account, with the Employee record the directory reads. */
async function makeUser(name, { role = 'Billing', status = 'Active', employeeStatus = 'active', withEmployee = true } = {}) {
  seq += 1;
  const user = await User.create({
    user: name, email: `pc${seq}@shraddha.com`, password: 'Password123!', role, status,
  });
  let employee = null;
  if (withEmployee) {
    employee = await Employee.create({
      userId: user._id,
      employeeCode: `PCT${String(seq).padStart(3, '0')}`,
      firstName: name.split(' ')[0],
      lastName: name.split(' ').slice(1).join(' ') || 'X',
      dateOfJoining: new Date('2024-01-01'),
      status: employeeStatus,
    });
  }
  return { user, employee, id: String(user._id), name };
}

const appFor = (user, routes, prefix) => buildTestApp({
  mount: (app) => {
    app.use((req, res, next) => stubProtect(user)(req, res, next));
    app.use(prefix, routes);
  },
});

const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

let pc; let billing; let doerUser; let customer; let exited; let suspended;

before(async () => {
  await startTestMongo();
});
after(async () => {
  await stopTestMongo();
});

beforeEach(async () => {
  await clearCollections();
  seq = 0;
  pc = await makeUser('Priya Coordinator', { role: 'PC' });
  billing = await makeUser('Bhavna Billing', { role: 'Billing' });
  doerUser = await makeUser('Dev Doer', { role: 'Accounts' });
  customer = await makeUser('Acme Traders', { role: 'Customer', withEmployee: false });
  exited = await makeUser('Esha Exited', { role: 'Billing', employeeStatus: 'exited' });
  suspended = await makeUser('Sam Suspended', { role: 'Billing', status: 'Suspended' });
});

// ───────────────────────────────────────────────────────────────────────────
// 1. The employee directory
// ───────────────────────────────────────────────────────────────────────────

describe('Requirement 1 — the buddy list offers employees only', () => {
  test('the directory excludes customers, exited employees and inactive logins', async () => {
    const rows = await listEmployeeAccounts();
    const names = rows.map((r) => r.user);

    assert.ok(names.includes('Priya Coordinator'));
    assert.ok(names.includes('Bhavna Billing'));
    // The three that must never be offered, each for its own reason.
    assert.ok(!names.includes('Acme Traders'), 'a customer account was offered as an assignee');
    assert.ok(!names.includes('Esha Exited'), 'an employee who has left was offered');
    assert.ok(!names.includes('Sam Suspended'), 'a suspended login was offered');
  });

  test('isEmployeeAccount is fail-closed on a blank or unknown role', () => {
    assert.equal(isEmployeeAccount({ role: 'Billing' }), true);
    assert.equal(isEmployeeAccount({ role: 'Customer' }), false);
    assert.equal(isEmployeeAccount({ role: '' }), false);
    assert.equal(isEmployeeAccount({ role: 'Not A Real Role' }), false);
    assert.equal(isEmployeeAccount(null), false);
  });

  test('GET /checklist/users returns no customer — the endpoint that leaked', async () => {
    await withServer(appFor(pc.user, checklistRoutes, CP), async (url) => {
      const res = await get(url, `${CP}/users`);
      assert.equal(res.status, 200);
      const ids = res.body.data.map((u) => String(u._id));
      assert.ok(ids.includes(billing.id));
      assert.ok(!ids.includes(customer.id), 'GET /checklist/users still returns customers');
    });
  });

  test('GET /delegation/meta/users returns no customer', async () => {
    await withServer(appFor(pc.user, delegationRoutes, DP), async (url) => {
      const res = await get(url, `${DP}/meta/users`);
      assert.equal(res.status, 200);
      const ids = res.body.data.map((u) => String(u._id));
      assert.ok(!ids.includes(customer.id));
    });
  });

  test('a customer id is refused by the chain resolver, not merely hidden', async () => {
    await assert.rejects(
      () => resolveBuddyChain([billing.id, customer.id]),
      (err) => err instanceof BuddyChainError && /not an employee account/.test(err.message),
    );
    await assert.rejects(
      () => resolveActiveAssignee(customer.id),
      (err) => err instanceof BuddyChainError && /not an employee account/.test(err.message),
    );
  });

  test('the API refuses a customer id sent straight to the create endpoint', async () => {
    await withServer(appFor(pc.user, delegationRoutes, DP), async (url) => {
      // Single assignee — the path that used to accept anything at all.
      const single = await post(url, DP, {
        taskTitle: 'Reconcile ledger', doerId: customer.id, dueDate: inDays(3),
      });
      assert.equal(single.status, 400);
      assert.match(single.body.message, /not an employee account/);

      // And in a buddy chain.
      const chain = await post(url, DP, {
        taskTitle: 'Reconcile ledger', dueDate: inDays(3),
        assignmentType: 'buddy', buddyChain: [billing.id, customer.id],
      });
      assert.equal(chain.status, 400);
    });
  });

  test('an exited employee is still refused as a single assignee', async () => {
    await withServer(appFor(pc.user, delegationRoutes, DP), async (url) => {
      const res = await post(url, DP, {
        taskTitle: 'Stocktake', doerId: exited.id, dueDate: inDays(3),
      });
      assert.equal(res.status, 400);
    });
  });

  test('a customer account is left untouched by all of this', async () => {
    const live = await User.findById(customer.id).lean();
    assert.equal(live.status, 'Active');
    assert.equal(live.role, 'Customer');
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 2. PC acts on behalf
// ───────────────────────────────────────────────────────────────────────────

async function taskFor(owner, overrides = {}) {
  return Delegation.create({
    taskTitle: 'Close the month-end file',
    assignerId: billing.user._id,
    assignerName: billing.name,
    doerId: owner.user._id,
    doerFirstName: owner.name.split(' ')[0],
    doerLastName: owner.name.split(' ')[1] ?? 'X',
    startDate: new Date(),
    dueDate: new Date(Date.now() + 3 * 86_400_000),
    status: 'Pending',
    verificationRequired: false,
    ...overrides,
  });
}

describe('Requirement 2 — PC edits and completes on behalf of an employee', () => {
  test('the PC completes somebody else\'s delegated task; the assignee keeps it', async () => {
    const task = await taskFor(doerUser);
    await withServer(appFor(pc.user, delegationRoutes, DP), async (url) => {
      const res = await put(url, `${DP}/${task._id}`, { status: 'Completed' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    });

    const after = await Delegation.findById(task._id).lean();
    assert.equal(after.status, 'Completed');
    // OWNERSHIP IS PRESERVED — the whole point of "on behalf".
    assert.equal(String(after.doerId), doerUser.id);
    // …and the PC is who actually signed it.
    assert.equal(String(after.verifiedBy), pc.id);
  });

  test('an ordinary employee still cannot touch a task that is not theirs', async () => {
    const task = await taskFor(doerUser);
    await withServer(appFor(billing.user, delegationRoutes, DP), async (url) => {
      // Billing assigned it, so it IS theirs — use a task they have no part in.
      const other = await Delegation.create({
        taskTitle: 'Not yours', assignerId: pc.user._id, assignerName: pc.name,
        doerId: doerUser.user._id, doerFirstName: 'Dev', doerLastName: 'Doer',
        startDate: new Date(), dueDate: new Date(Date.now() + 86_400_000), status: 'Pending',
      });
      const res = await put(url, `${DP}/${other._id}`, { status: 'Completed' });
      // 404 rather than 403: a task they cannot see must not be probeable.
      assert.equal(res.status, 404);
      assert.ok(task);
    });
  });

  test('the PC is a doer, not an owner — it cannot rewrite the task\'s terms', async () => {
    const task = await taskFor(doerUser);
    await withServer(appFor(pc.user, delegationRoutes, DP), async (url) => {
      const res = await put(url, `${DP}/${task._id}`, { dueDate: inDays(30) });
      assert.equal(res.status, 403);
      assert.match(res.body.message, /assigned this task/);
    });
  });

  test('a verification gate still applies to the PC', async () => {
    const task = await taskFor(doerUser, { verificationRequired: true });
    await withServer(appFor(pc.user, delegationRoutes, DP), async (url) => {
      const res = await put(url, `${DP}/${task._id}`, { status: 'Completed' });
      assert.equal(res.status, 403);
      assert.equal(res.body.code, 'VERIFICATION_REQUIRED');
    });
  });

  test('a mandatory-evidence task still refuses the PC without evidence', async () => {
    const task = await taskFor(doerUser, { evidenceRequired: true });
    await withServer(appFor(pc.user, delegationRoutes, DP), async (url) => {
      const refused = await put(url, `${DP}/${task._id}`, { status: 'Completed' });
      assert.equal(refused.status, 400);
      assert.equal(refused.body.code, 'EVIDENCE_REQUIRED');

      const ok = await put(url, `${DP}/${task._id}`, {
        status: 'Completed', evidenceNotes: 'Filed under Oct/close.',
      });
      assert.equal(ok.status, 200);
    });
  });

  test('the PC completes a checklist occurrence for its doer, and proof is still required', async () => {
    const routine = await ChecklistRoutine.create({
      taskName: 'Daily cash count', taskCode: 'DCC-1', frequency: 'daily',
      doer: doerUser.user._id, doerFirstName: 'Dev', doerLastName: 'Doer',
      startDate: new Date(), endDate: new Date(), createdBy: pc.user._id, proofRequired: true,
    });
    const occ = await ChecklistOccurrence.create({
      routine: routine._id, taskName: 'Daily cash count', taskCode: 'DCC-1',
      doer: doerUser.user._id, doerFirstName: 'Dev', doerLastName: 'Doer',
      plannedDate: new Date(), status: 'pending', proofRequired: true, site: 'HO',
    });

    await withServer(appFor(pc.user, checklistRoutes, CP), async (url) => {
      const refused = await patch(url, `${CP}/tasks/${occ._id}/complete`, {});
      assert.equal(refused.status, 400, 'the mandatory proof rule was skipped for the PC');

      const ok = await patch(url, `${CP}/tasks/${occ._id}/complete`, { proofUrl: 'https://x/proof.pdf' });
      assert.equal(ok.status, 200);
    });

    const after = await ChecklistOccurrence.findById(occ._id).lean();
    assert.equal(after.status, 'completed');
    assert.equal(String(after.doer), doerUser.id, 'the occurrence changed hands');
    assert.equal(String(after.completedBy), pc.id, 'the PC was not recorded as the completer');
  });

  test('a Billing employee cannot complete a colleague\'s checklist occurrence', async () => {
    const occ = await ChecklistOccurrence.create({
      routine: (await ChecklistRoutine.create({
        taskName: 'T', taskCode: 'T-9', frequency: 'daily', doer: doerUser.user._id,
        startDate: new Date(), endDate: new Date(), createdBy: pc.user._id,
      }))._id,
      taskName: 'T', taskCode: 'T-9', doer: doerUser.user._id,
      plannedDate: new Date(), status: 'pending', site: 'HO',
    });
    await withServer(appFor(billing.user, checklistRoutes, CP), async (url) => {
      const res = await patch(url, `${CP}/tasks/${occ._id}/complete`, {});
      assert.equal(res.status, 403);
    });
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 3. Assignment is the PC's alone
// ───────────────────────────────────────────────────────────────────────────

describe('Requirement 3 — only the PC assigns work', () => {
  test('Billing can no longer create a task for somebody else', async () => {
    await withServer(appFor(billing.user, delegationRoutes, DP), async (url) => {
      const res = await post(url, DP, {
        taskTitle: 'Chase the invoice', doerId: doerUser.id, dueDate: inDays(2),
      });
      assert.equal(res.status, 403, 'Billing still holds the assignment key');
    });
  });

  test('the PC can', async () => {
    await withServer(appFor(pc.user, delegationRoutes, DP), async (url) => {
      const res = await post(url, DP, {
        taskTitle: 'Chase the invoice', doerId: doerUser.id, dueDate: inDays(2),
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(String(res.body.data.doerId), doerUser.id);
    });
  });

  test('Admin keeps assignment as the confirmed break-glass path', async () => {
    const admin = await makeUser('Anita Admin', { role: 'Admin' });
    await withServer(appFor(admin.user, delegationRoutes, DP), async (url) => {
      const res = await post(url, DP, {
        taskTitle: 'Emergency re-point', doerId: doerUser.id, dueDate: inDays(2),
      });
      assert.equal(res.status, 201);
    });
  });

  test('Billing cannot reassign a checklist occurrence', async () => {
    const occ = await ChecklistOccurrence.create({
      routine: (await ChecklistRoutine.create({
        taskName: 'R', taskCode: 'R-1', frequency: 'daily', doer: doerUser.user._id,
        startDate: new Date(), endDate: new Date(), createdBy: pc.user._id,
      }))._id,
      taskName: 'R', taskCode: 'R-1', doer: doerUser.user._id,
      plannedDate: new Date(), status: 'pending', site: 'HO',
    });
    await withServer(appFor(billing.user, checklistRoutes, CP), async (url) => {
      const res = await patch(url, `${CP}/tasks/${occ._id}/reassign`, { newDoer: billing.id });
      assert.equal(res.status, 403);
    });
  });

  test('Billing may still create a checklist FOR ITSELF, and only for itself', async () => {
    await withServer(appFor(billing.user, checklistRoutes, CP), async (url) => {
      const own = await post(url, `${CP}/routines`, {
        taskName: 'My own round', taskCode: `OWN-${Date.now()}`, frequency: 'once',
        startDate: today(), doer: billing.id,
      });
      assert.equal(own.status, 201, JSON.stringify(own.body));

      const other = await post(url, `${CP}/routines`, {
        taskName: 'Your round', taskCode: `OTH-${Date.now()}`, frequency: 'once',
        startDate: today(), doer: doerUser.id,
      });
      assert.equal(other.status, 403);
    });
  });

  test('the PC re-points a buddy task it did not set; Billing cannot', async () => {
    const task = await Delegation.create({
      taskTitle: 'Rotating cover', assignerId: billing.user._id, assignerName: billing.name,
      doerId: doerUser.user._id, doerFirstName: 'Dev', doerLastName: 'Doer',
      startDate: new Date(), dueDate: new Date(Date.now() + 3 * 86_400_000),
      status: 'Pending', assignmentType: 'buddy',
      buddyChain: [
        { userId: doerUser.user._id, name: doerUser.name },
        { userId: billing.user._id, name: billing.name },
      ],
    });

    // Billing holds no assignment cell: the route refuses before anything else.
    await withServer(appFor(billing.user, delegationRoutes, DP), async (url) => {
      const res = await patch(url, `${DP}/${task._id}/assignee`, { doerId: billing.id });
      assert.equal(res.status, 403);
    });

    // The PC did not set this task and is not its doer, and may still re-point
    // it — that is what "assignment is the PC's job" has to mean.
    await withServer(appFor(pc.user, delegationRoutes, DP), async (url) => {
      const res = await patch(url, `${DP}/${task._id}/assignee`, { doerId: billing.id });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    });

    const after = await Delegation.findById(task._id).lean();
    assert.equal(String(after.doerId), billing.id);
    assert.equal(after.assignmentSource, 'manual', 'a hand placement must pin the row');
  });

  test('a manager without the cell still edits a routine that keeps its assignee', async () => {
    // The regression this guards: the edit dialog posts the whole form, so
    // `assignmentType` is on EVERY save. Refusing on the field's presence
    // would block a manager renaming a routine they are not re-pointing.
    const management = await makeUser('Mohan Management', { role: 'Management' });
    const routine = await ChecklistRoutine.create({
      taskName: 'Weekly audit', taskCode: `WA-${Date.now()}`, frequency: 'weekly',
      doer: doerUser.user._id, doerFirstName: 'Dev', doerLastName: 'Doer',
      startDate: new Date(), endDate: new Date(Date.now() + 7 * 86_400_000),
      createdBy: pc.user._id, assignmentType: 'single',
    });

    await withServer(appFor(management.user, checklistRoutes, CP), async (url) => {
      const res = await put(url, `${CP}/routines/${routine._id}`, {
        taskName: 'Weekly audit (revised)',
        assignmentType: 'single',
        doer: String(doerUser.user._id),
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    });

    const after = await ChecklistRoutine.findById(routine._id).lean();
    assert.equal(after.taskName, 'Weekly audit (revised)');
    assert.equal(String(after.doer), doerUser.id, 'the assignee moved');
  });

  test('…but the same manager cannot re-point it', async () => {
    const management = await makeUser('Mohan Management', { role: 'Management' });
    const routine = await ChecklistRoutine.create({
      taskName: 'Weekly audit', taskCode: `WB-${Date.now()}`, frequency: 'weekly',
      doer: doerUser.user._id, doerFirstName: 'Dev', doerLastName: 'Doer',
      startDate: new Date(), endDate: new Date(Date.now() + 7 * 86_400_000),
      createdBy: pc.user._id, assignmentType: 'single',
    });

    await withServer(appFor(management.user, checklistRoutes, CP), async (url) => {
      const res = await put(url, `${CP}/routines/${routine._id}`, {
        assignmentType: 'single', doer: billing.id,
      });
      assert.equal(res.status, 403);
    });
  });

  test('turning a routine into a buddy chain needs the cell, and 403s without it', async () => {
    const management = await makeUser('Mohan Management', { role: 'Management' });
    const routine = await ChecklistRoutine.create({
      taskName: 'Cover rota', taskCode: `CR-${Date.now()}`, frequency: 'daily',
      doer: doerUser.user._id, doerFirstName: 'Dev', doerLastName: 'Doer',
      startDate: new Date(), endDate: new Date(Date.now() + 7 * 86_400_000),
      createdBy: pc.user._id, assignmentType: 'single',
    });

    await withServer(appFor(management.user, checklistRoutes, CP), async (url) => {
      const res = await put(url, `${CP}/routines/${routine._id}`, {
        assignmentType: 'buddy', buddyChain: [doerUser.id, billing.id],
      });
      assert.equal(res.status, 403);
    });

    await withServer(appFor(pc.user, checklistRoutes, CP), async (url) => {
      const res = await put(url, `${CP}/routines/${routine._id}`, {
        assignmentType: 'buddy', buddyChain: [doerUser.id, billing.id],
      });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    });
  });

  test('Billing keeps viewing, updating and completing its OWN task', async () => {
    const mine = await taskFor(billing);
    await withServer(appFor(billing.user, delegationRoutes, DP), async (url) => {
      const read = await get(url, `${DP}/${mine._id}`);
      assert.equal(read.status, 200);

      const done = await put(url, `${DP}/${mine._id}`, { status: 'Completed' });
      assert.equal(done.status, 200, 'the restriction broke an ordinary doer');
    });
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 5. The salesperson on an FMS order
// ───────────────────────────────────────────────────────────────────────────

describe('Requirement 5 — the FMS order salesperson', () => {
  const orderInput = (extra = {}) => ({
    poNumber: `PO-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    poDate: new Date(Date.now() - 86_400_000).toISOString(),
    customerName: 'Acme Traders',
    promiseDate: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    items: [],
    ...extra,
  });

  test('a named salesperson is stored with their name, not just a ref', async () => {
    await seedO2dStages();
    const { order } = await createOrder(orderInput({ salesPerson: billing.id }), pc.user);
    const row = await O2dOrder.findById(order._id).lean();
    assert.equal(String(row.salesPerson), billing.id);
    assert.equal(row.salesPersonName, 'Bhavna Billing',
      'the name was not denormalised, so every list and export shows a blank column');
  });

  test('an omitted salesperson still defaults to the creator — legacy behaviour', async () => {
    await seedO2dStages();
    const { order } = await createOrder(orderInput(), pc.user);
    const row = await O2dOrder.findById(order._id).lean();
    assert.equal(String(row.salesPerson), pc.id);
    assert.equal(row.salesPersonName, 'Priya Coordinator');
  });

  test('a customer cannot be an order\'s salesperson', async () => {
    await seedO2dStages();
    await assert.rejects(
      () => createOrder(orderInput({ salesPerson: customer.id }), pc.user),
      (err) => err.statusCode === 400 && err.code === 'O2D_SALESPERSON_INVALID',
    );
  });

  test('a suspended login cannot be one either, and nothing is written', async () => {
    await seedO2dStages();
    const input = orderInput({ salesPerson: suspended.id });
    await assert.rejects(() => createOrder(input, pc.user), (err) => err.statusCode === 400);
    assert.equal(await O2dOrder.countDocuments({ poNumber: input.poNumber }), 0);
  });

  test('the salesperson can be changed afterwards, and the name follows', async () => {
    await seedO2dStages();
    const { order } = await createOrder(orderInput(), pc.user);
    await updateOrder(String(order._id), { salesPerson: doerUser.id }, pc.user);
    const row = await O2dOrder.findById(order._id).lean();
    assert.equal(String(row.salesPerson), doerUser.id);
    assert.equal(row.salesPersonName, 'Dev Doer');
  });

  test('an edit cannot smuggle in a customer where a create could not', async () => {
    await seedO2dStages();
    const { order } = await createOrder(orderInput(), pc.user);
    await assert.rejects(
      () => updateOrder(String(order._id), { salesPerson: customer.id }, pc.user),
      (err) => err.statusCode === 400,
    );
  });

  test('a legacy order with no salesperson is read without complaint', async () => {
    await seedO2dStages();
    const { order } = await createOrder(orderInput(), pc.user);
    await O2dOrder.updateOne({ _id: order._id }, { $set: { salesPerson: null, salesPersonName: null } });
    const row = await O2dOrder.findById(order._id).lean();
    assert.equal(row.salesPerson, null);
    assert.equal(row.salesPersonName, null);
  });

  test('resolveSalesPerson with no id and no actor yields nulls', async () => {
    assert.deepEqual(await resolveSalesPerson(null), { salesPerson: null, salesPersonName: null });
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Production safety
// ───────────────────────────────────────────────────────────────────────────

describe('Production database safety', () => {
  test('NODE_ENV=test refuses to connect, whatever the URI says', () => {
    assert.throws(
      () => assertSafeMongoUri('mongodb://localhost:27017/x', { env: { NODE_ENV: 'test' } }),
      /NODE_ENV=test/,
    );
  });

  test('a remote URI is refused unless it is opted into explicitly', () => {
    const atlas = 'mongodb+srv://user:secret@cluster0.mongodb.net/erp';
    assert.throws(() => assertSafeMongoUri(atlas, { env: {} }), /Refusing to connect/);
    // …and the refusal does not print the password.
    try {
      assertSafeMongoUri(atlas, { env: {} });
    } catch (err) {
      assert.ok(!err.message.includes('secret'), 'the guard leaked the credential it refused');
    }
    assert.doesNotThrow(() => assertSafeMongoUri(atlas, { env: { DB_ALLOW_REMOTE: 'true' } }));
  });

  test('production connects to its remote cluster without an opt-in', () => {
    // The deployed .env is not the repository's, and a deploy never writes it.
    // If this ever throws again, every route on the live server answers 502.
    const atlas = 'mongodb+srv://user:secret@cluster0.mongodb.net/erp';
    assert.doesNotThrow(() => assertSafeMongoUri(atlas, { env: { NODE_ENV: 'production' } }));
  });

  test('localhost is allowed, Atlas is not local', () => {
    assert.equal(isLocalMongoUri('mongodb://127.0.0.1:27017/erp'), true);
    assert.equal(isLocalMongoUri('mongodb://localhost:27017/erp'), true);
    assert.equal(isLocalMongoUri('mongodb+srv://c.mongodb.net/erp'), false);
    assert.equal(isLocalMongoUri('mongodb://prod.example.com:27017/erp'), false);
  });

  test('this very suite is talking to an in-memory server, not production', async () => {
    const { default: mongoose } = await import('mongoose');
    assert.ok(['127.0.0.1', 'localhost'].includes(mongoose.connection.host),
      `tests are connected to ${mongoose.connection.host}`);
  });
});
