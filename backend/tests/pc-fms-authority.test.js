/**
 * The Process Coordinator's authority over FMS, and the fence around it.
 *
 * ---------------------------------------------------------------------------
 * THREE PROMISES, PROVED TOGETHER BECAUSE THEY CONSTRAIN EACH OTHER
 * ---------------------------------------------------------------------------
 *
 *   1. A PC may VIEW, WORK and COMPLETE any FMS stage, including one assigned
 *      to somebody else — from Order Tracker and from the mirrored Work Queue
 *      task alike, because both go through one `canWorkStage`. The audit trail
 *      names BOTH the employee the work belonged to and the PC who recorded it.
 *
 *   2. ONLY a PC decides who works an FMS stage. This is the half that is easy
 *      to get wrong in the safe-looking direction: the assign endpoints used to
 *      ride on `work_o2d_stage`, which Billing, Accounts, Billing Head, Sales
 *      and the Warehouse all hold. Several tests below exist purely to prove
 *      that a role which can COMPLETE a stage can no longer RE-POINT it.
 *
 *   3. Assigning mirrors the stage into the employee's Checklist, exactly once,
 *      and keeps the two in step through reassignment and completion.
 *
 * They constrain each other because the obvious implementation of (1) — "let
 * the PC through every O2D check" — would also hand them (2) by accident on
 * any route that re-asked "may you work this stage". The assign path asks a
 * DIFFERENT question now, and `pc cannot be reached by a doer` below is what
 * holds that separation in place.
 *
 * Runs against a real mongod: the no-duplicate guarantee in (3) is a unique
 * partial index, not an `if`, and asserting it against a stub would prove
 * nothing.
 */

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { startTestMongo, stopTestMongo, clearCollections, syncIndexes } from './helpers/mongo.js';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import { O2dOrder, o2dKey } from '../models/o2d/O2dOrder.js';
import { O2dOrderStage } from '../models/o2d/O2dOrderStage.js';
import { O2dStageMaster } from '../models/o2d/O2dStageMaster.js';
import { Delegation } from '../models/Delegation.js';
import { ChecklistRoutine, ChecklistOccurrence } from '../models/Checklist.js';
import { seedO2dStages } from '../config/seedO2dStages.js';
import { createStagesForOrder, O2dWorkflowError } from '../modules/o2d/stage.engine.js';
import { assignStageToUser, unassignStage, completeMirroredTask } from '../modules/o2d/o2dDelegationSync.service.js';
import { mirrorKindForStage, MIRROR_KIND } from '../modules/o2d/stageMirror.service.js';
import { myTasks, canWorkStage, canActOnBehalf } from '../modules/o2d/task.service.js';
import { closeStage, evidenceFor } from './helpers/o2dStage.js';
import { STAGES, O2D_AUDIT_ACTIONS } from '../shared/constants/o2d.js';
import { PERMISSIONS } from '../config/permissions.js';
import { hasPermission } from '../middlewares/rbac.js';
import { buildTestApp, stubProtect, withServer, post, del } from './helpers/http.js';
import o2dRoutes from '../modules/o2d/o2d.routes.js';
import checklistRoutes from '../modules/checklist/checklist.routes.js';

const API = '/api/v1/o2d';
const ist = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);

before(async () => {
  // o2d.routes.js's domain fence reads this at mount time.
  process.env.PORTAL = 'employee';
  await startTestMongo();
  await syncIndexes(
    O2dOrder, O2dOrderStage, O2dStageMaster, Delegation, ChecklistRoutine, ChecklistOccurrence, User, AuditLog,
  );
});
after(async () => { await stopTestMongo(); });

let seq = 0;
let pc; let billing; let otherBilling; let accounts; let admin;

async function account(role) {
  seq += 1;
  return User.create({
    email: `pcfms${seq}@example.com`,
    password: 'x'.repeat(12),
    user: `Test ${role} ${seq}`,
    role,
    status: 'Active',
  });
}

beforeEach(async () => {
  await clearCollections();
  await seedO2dStages();
  pc = await account('PC');
  billing = await account('Billing');
  otherBilling = await account('Billing');
  accounts = await account('Accounts');
  admin = await account('Super Admin');
});

/** An order sitting on stage 3 (Send SOR + PI) — Billing's, and Checklist-kind. */
const orderAtStage3 = async () => {
  seq += 1;
  const po = `PO-PCF-${seq}`;
  const order = await O2dOrder.create({
    poNumber: po,
    poNumberKey: o2dKey(po),
    poDate: ist('2026-09-14', '09:00'),
    customerName: 'ABC Industries',
    customerKey: o2dKey('ABC Industries'),
    promiseDate: ist('2026-09-25', '10:00'),
  });
  await createStagesForOrder(order, { actor: admin, now: ist('2026-09-14', '10:00') });
  await closeStage({
    orderId: order._id, stageNumber: STAGES.SUBMIT_PO_TO_BILLING, actor: billing, now: ist('2026-09-14', '11:00'),
  });
  return O2dOrder.findById(order._id);
};

const appFor = (user) => buildTestApp({
  mount: (app) => {
    app.use(stubProtect(user));
    app.use(API, o2dRoutes);
    app.use('/api/v1/checklist', checklistRoutes);
  },
});

const liveOccurrenceFor = (stageId) =>
  ChecklistOccurrence.find({ sourceStageId: stageId }).lean();

// ---------------------------------------------------------------------------

describe('the two new FMS keys', () => {
  test('a PC holds both; an FMS doer holds neither', () => {
    assert.equal(hasPermission(pc, PERMISSIONS.ASSIGN_O2D_STAGE), true);
    assert.equal(hasPermission(pc, PERMISSIONS.ACT_ON_BEHALF_O2D), true);

    for (const doer of [billing, accounts]) {
      assert.equal(hasPermission(doer, PERMISSIONS.ASSIGN_O2D_STAGE), false,
        `${doer.role} must not be able to schedule FMS work`);
      assert.equal(hasPermission(doer, PERMISSIONS.ACT_ON_BEHALF_O2D), false,
        `${doer.role} must not be able to work somebody else's stage`);
    }
  });

  test('the wildcard satisfies both — break-glass when the PC is away', () => {
    assert.equal(hasPermission(admin, PERMISSIONS.ASSIGN_O2D_STAGE), true);
    assert.equal(canActOnBehalf(admin), true);
  });

  test('WORK_O2D_STAGE no longer carries assignment with it', () => {
    // The whole of requirement 2 in one line: every FMS doer still works
    // stages, and none of them schedules them.
    assert.equal(hasPermission(billing, PERMISSIONS.WORK_O2D_STAGE), true);
    assert.equal(hasPermission(billing, PERMISSIONS.ASSIGN_O2D_STAGE), false);
  });
});

describe('only the PC assigns an FMS stage', () => {
  test('Billing — who completes this very stage — is refused, at the service', async () => {
    const order = await orderAtStage3();
    await assert.rejects(
      () => assignStageToUser({
        orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: otherBilling._id, actor: billing,
      }),
      (err) => {
        assert.ok(err instanceof O2dWorkflowError);
        // `statusCode`, not `status` — see the class in stage.engine.js.
        assert.equal(err.statusCode, 403);
        assert.equal(err.code, 'O2D_NOT_ASSIGNER');
        return true;
      },
    );
    // And nothing was half-written. The stage is still nobody's in
    // particular, and its Checklist task is still the UNCLAIMED TEAM one it
    // was born with — not a row named to the person Billing tried to pick.
    const stage = await O2dOrderStage.findOne({ order: order._id, stageNumber: STAGES.SEND_SOR_PI }).lean();
    assert.equal(stage.assignedTo, null);
    const live = await liveOccurrenceFor(stage._id);
    assert.equal(live.length, 1);
    assert.equal(live[0].doer, null, 'still the team task, not a personal one');
  });

  test('Billing is refused at the route, before the service is reached', async () => {
    const order = await orderAtStage3();
    await withServer(appFor(billing), async (url) => {
      const res = await post(url, `${API}/orders/${order._id}/stages/${STAGES.SEND_SOR_PI}/assign`, {
        userId: String(otherBilling._id),
      });
      assert.equal(res.status, 403);
    });
  });

  test('Billing cannot UNASSIGN either — that is re-pointing by another route', async () => {
    const order = await orderAtStage3();
    await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });

    await assert.rejects(
      () => unassignStage({ orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, actor: billing }),
      (err) => err.code === 'O2D_NOT_ASSIGNER' && err.statusCode === 403,
    );

    await withServer(appFor(billing), async (url) => {
      const res = await del(url, `${API}/orders/${order._id}/stages/${STAGES.SEND_SOR_PI}/assign`);
      assert.equal(res.status, 403);
    });

    // Still assigned to the person the PC named.
    const stage = await O2dOrderStage.findOne({ order: order._id, stageNumber: STAGES.SEND_SOR_PI }).lean();
    assert.equal(String(stage.assignedTo), String(billing._id));
  });

  test('a PC assigns a stage no PC role would ever work itself', async () => {
    const order = await orderAtStage3();
    // Stage 3 belongs to Billing. The PC is named by no stage master at all,
    // which is exactly why the old `canWorkStage` gate was the wrong question.
    await withServer(appFor(pc), async (url) => {
      const res = await post(url, `${API}/orders/${order._id}/stages/${STAGES.SEND_SOR_PI}/assign`, {
        userId: String(billing._id),
      });
      assert.equal(res.status, 200);
    });

    const stage = await O2dOrderStage.findOne({ order: order._id, stageNumber: STAGES.SEND_SOR_PI }).lean();
    assert.equal(String(stage.assignedTo), String(billing._id));
    assert.equal(String(stage.assignedBy), String(pc._id));
  });

  test('the assignment is audited with both names', async () => {
    const order = await orderAtStage3();
    await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });

    const row = await AuditLog.findOne({ action: O2D_AUDIT_ACTIONS.STAGE_ASSIGNED }).lean();
    assert.ok(row, 'an assignment must be audited');
    assert.equal(String(row.user), String(pc._id), 'the PC who acted');
    assert.equal(String(row.meta.assignedTo), String(billing._id), 'the employee it went to');
    assert.equal(row.meta.assignedToName, billing.user);
  });
});

describe('a PC works a stage that is somebody else\'s', () => {
  test('canWorkStage admits the PC, and still refuses an unrelated doer', async () => {
    // Accounts owns stage 5, not stage 3 — so it is the honest control case:
    // a role with WORK_O2D_STAGE that this stage does not belong to.
    assert.equal(await canWorkStage(pc, STAGES.SEND_SOR_PI), true);
    assert.equal(await canWorkStage(accounts, STAGES.SEND_SOR_PI), false);
  });

  test('the PC completes an assigned stage, and the trail names the employee', async () => {
    const order = await orderAtStage3();
    const { stage } = await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });

    await closeStage({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, actor: pc, now: ist('2026-09-15', '10:00'),
    });

    const after = await O2dOrderStage.findById(stage._id).lean();
    assert.ok(['DONE_ON_TIME', 'DONE_LATE'].includes(after.status));
    // The row never changes hands: the KPI stays with the employee.
    assert.equal(String(after.assignedTo), String(billing._id));
    assert.equal(String(after.completedBy), String(pc._id));

    const row = await AuditLog.findOne({
      action: O2D_AUDIT_ACTIONS.STAGE_COMPLETED,
      'meta.stageNumber': STAGES.SEND_SOR_PI,
    }).lean();
    assert.ok(row);
    assert.equal(row.meta.onBehalf, true);
    assert.equal(String(row.meta.assignedTo), String(billing._id));
    assert.equal(String(row.meta.completedBy), String(pc._id));
    assert.match(row.remarks, /on behalf of/);
  });

  test('an ordinary completion by the assignee is NOT marked on-behalf', async () => {
    const order = await orderAtStage3();
    await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });
    await closeStage({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, actor: billing, now: ist('2026-09-15', '10:00'),
    });

    const row = await AuditLog.findOne({
      action: O2D_AUDIT_ACTIONS.STAGE_COMPLETED,
      'meta.stageNumber': STAGES.SEND_SOR_PI,
    }).lean();
    assert.equal(row.meta.onBehalf, false);
    assert.doesNotMatch(row.remarks, /on behalf of/);
  });

  test('the PC completes it from the mirrored Checklist task too — one rule, two doors', async () => {
    const order = await orderAtStage3();
    const { stage } = await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });

    const [occurrence] = await liveOccurrenceFor(stage._id);
    assert.ok(occurrence, 'the assignment must have produced a Checklist task');

    const mirror = await ChecklistOccurrence.findById(occurrence._id);
    await completeMirroredTask(mirror, {
      actor: pc,
      // The stage's real required fields, from the same spec the server
      // validates against — this test is about WHO may close it, not the form.
      evidence: await evidenceFor(order._id, STAGES.SEND_SOR_PI),
    });

    const after = await O2dOrderStage.findById(stage._id).lean();
    assert.ok(['DONE_ON_TIME', 'DONE_LATE'].includes(after.status), 'the REAL stage moved');
  });

  test('a doer who neither owns the stage nor holds the PC key is still refused', async () => {
    const order = await orderAtStage3();
    const { stage } = await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });
    const mirror = await ChecklistOccurrence.findOne({ sourceStageId: stage._id });

    await assert.rejects(
      () => completeMirroredTask(mirror, { actor: accounts, evidence: {} }),
      (err) => err.statusCode === 403 && err.code === 'O2D_NOT_YOUR_STAGE',
    );
  });

  test('My Tasks shows the PC a stage named to somebody else, and marks it actionable', async () => {
    const order = await orderAtStage3();
    await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });

    const { data } = await myTasks(pc, {});
    const row = data.find((r) => r.stageNumber === STAGES.SEND_SOR_PI);
    assert.ok(row, 'a PC with an empty role-stage map must still see the queue');
    assert.equal(row.actionable, true);
    assert.equal(row.assignedToOther, true);
  });
});

describe('the stage mirrors into the Checklist, exactly once', () => {
  test('stage 3 is a Checklist stage, and one assignment makes one occurrence', async () => {
    assert.equal(mirrorKindForStage(STAGES.SEND_SOR_PI), MIRROR_KIND.CHECKLIST);

    const order = await orderAtStage3();
    const { stage, mirrorKind } = await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });
    assert.equal(mirrorKind, MIRROR_KIND.CHECKLIST);

    const live = await liveOccurrenceFor(stage._id);
    assert.equal(live.length, 1, 'exactly one live Checklist task per stage');
    assert.equal(String(live[0].doer), String(billing._id), 'it belongs to the assigned employee');
    assert.equal(live[0].status, 'pending');
    assert.equal(live[0].sourcePoNumber, order.poNumber);

    // And no Delegation was created alongside it — never one of each.
    assert.equal(await Delegation.countDocuments({ sourceStageId: stage._id }), 0);
  });

  test('reassignment moves the task rather than duplicating it', async () => {
    const order = await orderAtStage3();
    const { stage } = await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });
    await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: otherBilling._id, actor: pc,
    });

    const live = await liveOccurrenceFor(stage._id);
    assert.equal(live.length, 1, 'still exactly one live task after a reassignment');
    assert.equal(String(live[0].doer), String(otherBilling._id));

    /*
     * THREE rows in total, and that is right rather than a leak.
     *
     * Stage 3 unlocked before anybody was named, so it already had an
     * unclaimed TEAM task; the first assignment detached that, and the
     * reassignment detached the first assignee's. Both are KEPT as history —
     * §29's soft-delete ethos — and neither is live, which is the property
     * that actually matters and is asserted above.
     */
    const all = await ChecklistOccurrence.find({ sourceOrderId: order._id, sourceStageNumber: STAGES.SEND_SOR_PI }).lean();
    assert.equal(all.length, 3);
    assert.equal(all.filter((o) => o.sourceStageId).length, 1, 'only one is still linked to the stage');
    const detached = all.find((o) => !o.sourceStageId && String(o.doer) === String(billing._id));
    assert.ok(detached, "the first assignee's task is kept, not deleted");
    assert.equal(String(detached.reassignedTo), String(otherBilling._id));

    // One routine for the stage throughout — the stable identity.
    assert.equal(await ChecklistRoutine.countDocuments({ sourceStageId: stage._id }), 1);
  });

  test('completing the stage completes the employee\'s Checklist task, crediting the doer', async () => {
    const order = await orderAtStage3();
    const { stage } = await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });

    await closeStage({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, actor: pc, now: ist('2026-09-15', '10:00'),
    });

    const [occurrence] = await liveOccurrenceFor(stage._id);
    assert.equal(occurrence.status, 'completed');
    // The work stays the employee's; the PC is recorded as who closed it.
    assert.equal(String(occurrence.doer), String(billing._id));
    assert.equal(String(occurrence.completedBy), String(pc._id));
  });

  test('unassigning gives the stage back to the team without leaving two tasks', async () => {
    const order = await orderAtStage3();
    const { stage } = await assignStageToUser({
      orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, userId: billing._id, actor: pc,
    });
    await unassignStage({ orderId: order._id, stageNumber: STAGES.SEND_SOR_PI, actor: pc });

    const live = await liveOccurrenceFor(stage._id);
    assert.equal(live.length, 1, 'the open stage keeps exactly one task — now the team\'s');
    assert.equal(live[0].doer, null);

    const after = await O2dOrderStage.findById(stage._id).lean();
    assert.equal(after.assignedTo, null);
  });
});
