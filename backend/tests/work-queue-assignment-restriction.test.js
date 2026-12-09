/**
 * ONLY THE PC MAY NAME A DOER — THE WORK QUEUE HALF.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS FILE EXISTS WHEN pc-fms-authority.test.js ALREADY PASSES
 * ---------------------------------------------------------------------------
 *
 * That file proves the restriction on the FMS/O2D side: a role that can
 * COMPLETE a stage can no longer RE-POINT it. It says nothing about the Work
 * Queue, and the Work Queue is where the complaint actually came from —
 * "Billing team members can assign tasks to other employees" is about
 * Delegation and Checklist, not Order Tracker.
 *
 * The two sides are enforced by DIFFERENT code. FMS assignment goes through
 * `assignStageToUser`; the Work Queue has four separate doors, and each one
 * was found and closed individually:
 *
 *   POST   /delegation                      create a task FOR somebody
 *   PATCH  /delegation/:id/assignee         re-point a buddy task
 *   PUT    /delegation/:id                  edit the buddy chain
 *   PATCH  /checklist/tasks/:id/reassign    re-point a checklist occurrence
 *   POST   /checklist/routines              create a routine FOR somebody
 *
 * A test that proved only one of them would be the most dangerous kind of
 * green tick: four doors shut and a fifth standing open reads exactly the same
 * on a dashboard. So every door is tried here, from the same Billing account,
 * and each is asserted to be shut AND to have changed nothing.
 *
 * ---------------------------------------------------------------------------
 * THE OTHER HALF OF THE REQUIREMENT IS A NEGATIVE
 * ---------------------------------------------------------------------------
 *
 * "Ensure employees can still view and complete their assigned tasks." A
 * restriction that also stopped Billing working is not a fix, it is an outage,
 * and it would look identical in the permission matrix. So the same Billing
 * account that is refused above is then driven through its actual day — list
 * its tasks, remark, complete — and every one of those must succeed.
 *
 * NOTE ON WHAT THIS FILE CANNOT PROVE. These assertions run against the
 * COMPILED baseline in config/permissions.js. In a deployment where a role has
 * a row in the `roles` collection, that row decides and the baseline is not
 * consulted (`resolveRolePermissions`). Those stored rows were written while
 * the key was still in the doer bundle, which is what
 * scripts/revoke-task-assignment.js exists to clear. Green here therefore
 * means "the code is right"; it does not mean "the live database is clean".
 * See the report accompanying this change.
 */

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { startTestMongo, stopTestMongo, clearCollections, syncIndexes } from './helpers/mongo.js';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import { Delegation } from '../models/Delegation.js';
import { ChecklistRoutine, ChecklistOccurrence } from '../models/Checklist.js';
import { PERMISSIONS } from '../config/permissions.js';
import { resolveRolePermissions } from '../utils/roleResolver.js';
import { can } from '../middlewares/rbac.js';
import { buildTestApp, stubProtect, withServer, get, post, put, patch } from './helpers/http.js';
import delegationRoutes from '../modules/delegation/delegation.routes.js';
import checklistRoutes from '../modules/checklist/checklist.routes.js';

const D = '/api/v1/delegation';
const C = '/api/v1/checklist';

before(async () => {
  process.env.PORTAL = 'employee';
  await startTestMongo();
  await syncIndexes(Delegation, ChecklistRoutine, ChecklistOccurrence, User, AuditLog);
});
after(async () => { await stopTestMongo(); });

let seq = 0;
let pc; let billing; let otherEmployee; let accounts; let admin;

const account = async (role) => {
  seq += 1;
  return User.create({
    email: `wqar${seq}@example.com`,
    password: 'x'.repeat(12),
    user: `Test ${role} ${seq}`,
    role,
    status: 'Active',
  });
};

beforeEach(async () => {
  await clearCollections();
  pc = await account('PC');
  billing = await account('Billing');
  otherEmployee = await account('Billing');
  accounts = await account('Accounts');
  admin = await account('Super Admin');
});

const appFor = (user) => buildTestApp({
  mount: (app) => {
    app.use((req, res, next) => stubProtect(user)(req, res, next));
    app.use(D, delegationRoutes);
    app.use(C, checklistRoutes);
  },
});

const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

/** A task assigned to `doer`, created the way the PC legitimately would. */
const taskFor = async (doer, extra = {}) => Delegation.create({
  taskTitle: 'Reconcile the day book',
  doerId: doer._id,
  doerFirstName: doer.user,
  assignerId: pc._id,
  assignedById: pc._id,
  assignedByName: pc.user,
  dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
  status: 'Pending',
  priority: 'Medium',
  // Explicit: a task that REQUIRES verification cannot be completed by its own
  // doer by design, and that rule is not what this file is about.
  verificationRequired: false,
  ...extra,
});

// ─────────────────────────────────────────────────────────────────────────────
describe('the permission itself', () => {
  test('assign_work_queue_task belongs to the PC and to nobody else who does tasks', () => {
    assert.ok(
      resolveRolePermissions('PC').includes(PERMISSIONS.ASSIGN_WORK_QUEUE_TASK),
      'the PC must hold it, or nobody can schedule work at all',
    );
    for (const role of ['Billing', 'Accounts', 'Billing Head', 'Sales', 'Warehouse User']) {
      assert.ok(
        !resolveRolePermissions(role).includes(PERMISSIONS.ASSIGN_WORK_QUEUE_TASK),
        `${role} must not hold assign_work_queue_task`,
      );
    }
  });

  test('the doer bundle still carries everything needed to DO the work', () => {
    const doer = resolveRolePermissions('Billing');
    for (const key of [
      PERMISSIONS.VIEW_WORK_QUEUE,
      PERMISSIONS.EDIT_WORK_QUEUE_TASK,
      PERMISSIONS.COMPLETE_WORK_QUEUE_TASK,
    ]) {
      assert.ok(doer.includes(key), `Billing lost ${key}; the restriction has become an outage`);
    }
  });

  test('the matrix cell resolves the same way the routes ask it', () => {
    assert.equal(can(pc, 'work_queue', 'assignment', 'edit'), true);
    assert.equal(can(billing, 'work_queue', 'assignment', 'edit'), false);
    assert.equal(can(accounts, 'work_queue', 'assignment', 'edit'), false);
    // Break-glass. An absent PC must not leave the business unable to re-point.
    assert.equal(can(admin, 'work_queue', 'assignment', 'edit'), true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('every door that names a doer is shut to Billing', () => {
  test('1. POST /delegation — cannot create a task for another employee', async () => {
    await withServer(appFor(billing), async (url) => {
      const res = await post(url, D, {
        taskTitle: 'Chase the courier',
        doerId: otherEmployee._id.toString(),
        dueDate: tomorrow(),
      });
      assert.equal(res.status, 403, JSON.stringify(res.body));
    });
    assert.equal(await Delegation.countDocuments({}), 0, 'nothing may be written by a refused call');
  });

  test('2. PATCH /delegation/:id/assignee — cannot re-point a buddy task', async () => {
    const task = await taskFor(billing, {
      assignmentType: 'buddy',
      buddyChain: [
        { userId: billing._id, name: billing.user, order: 0 },
        { userId: otherEmployee._id, name: otherEmployee.user, order: 1 },
      ],
    });

    await withServer(appFor(billing), async (url) => {
      const res = await patch(url, `${D}/${task._id}/assignee`, {
        doerId: otherEmployee._id.toString(),
      });
      assert.equal(res.status, 403, JSON.stringify(res.body));
    });

    const after = await Delegation.findById(task._id);
    assert.equal(String(after.doerId), String(billing._id), 'the doer must be untouched');
  });

  test('3. PUT /delegation/:id — cannot edit the buddy chain', async () => {
    const task = await taskFor(billing, {
      assignmentType: 'buddy',
      buddyChain: [{ userId: billing._id, name: billing.user, order: 0 }],
    });

    await withServer(appFor(billing), async (url) => {
      const res = await put(url, `${D}/${task._id}`, {
        buddyChain: [
          { userId: otherEmployee._id.toString(), name: otherEmployee.user, order: 0 },
        ],
      });
      assert.equal(res.status, 403, JSON.stringify(res.body));
    });

    const after = await Delegation.findById(task._id);
    assert.equal(after.buddyChain.length, 1);
    assert.equal(String(after.buddyChain[0].userId), String(billing._id));
  });

  test('4. PATCH /checklist/tasks/:id/reassign — cannot re-point an occurrence', async () => {
    const routine = await ChecklistRoutine.create({
      taskName: 'Daily cash count',
      taskCode: `CC-${seq += 1}`,
      frequency: 'daily',
      doer: billing._id,
      createdBy: pc._id,
      startDate: new Date(),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const occurrence = await ChecklistOccurrence.create({
      routine: routine._id,
      taskName: routine.taskName,
      taskCode: routine.taskCode,
      doer: billing._id,
      frequency: 'daily',
      plannedDate: new Date(),
      status: 'pending',
    });

    await withServer(appFor(billing), async (url) => {
      const res = await patch(url, `${C}/tasks/${occurrence._id}/reassign`, {
        newDoer: otherEmployee._id.toString(),
      });
      assert.equal(res.status, 403, JSON.stringify(res.body));
    });

    const after = await ChecklistOccurrence.findById(occurrence._id);
    assert.equal(String(after.doer), String(billing._id));
  });

  test('5. POST /checklist/routines — cannot create a routine for another employee', async () => {
    await withServer(appFor(billing), async (url) => {
      const res = await post(url, `${C}/routines`, {
        taskName: 'Weekly ledger review',
        taskCode: `WLR-${seq += 1}`,
        frequency: 'weekly',
        doer: otherEmployee._id.toString(),
        startDate: new Date().toISOString(),
        endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      assert.equal(res.status, 403, JSON.stringify(res.body));
      assert.match(res.body.message, /Only the PC/);
    });
    assert.equal(await ChecklistRoutine.countDocuments({}), 0);
  });

  /**
   * The deliberate exception, asserted so nobody "tidies" it away: making a
   * routine for YOURSELF is not assignment, and every doer keeps it.
   */
  test('…but Billing may still create a checklist routine for ITSELF', async () => {
    await withServer(appFor(billing), async (url) => {
      const res = await post(url, `${C}/routines`, {
        taskName: 'My own reminder',
        taskCode: `OWN-${seq += 1}`,
        frequency: 'daily',
        doer: billing._id.toString(),
        startDate: new Date().toISOString(),
        endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
      assert.ok(res.status < 300, `self-assignment must stay open: ${JSON.stringify(res.body)}`);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('the restriction is not an outage — Billing still works its queue', () => {
  test('can list the tasks assigned to it', async () => {
    await taskFor(billing);
    await withServer(appFor(billing), async (url) => {
      const res = await get(url, D);
      assert.equal(res.status, 200, JSON.stringify(res.body));
    });
  });

  test('can open its own task', async () => {
    const task = await taskFor(billing);
    await withServer(appFor(billing), async (url) => {
      const res = await get(url, `${D}/${task._id}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
    });
  });

  test('can add a remark to its own task', async () => {
    const task = await taskFor(billing);
    await withServer(appFor(billing), async (url) => {
      const res = await post(url, `${D}/${task._id}/remarks`, { text: 'Chased the vendor.' });
      assert.ok(res.status < 300, JSON.stringify(res.body));
    });
  });

  test('can complete its own task', async () => {
    const task = await taskFor(billing);
    await withServer(appFor(billing), async (url) => {
      const res = await put(url, `${D}/${task._id}`, { status: 'Completed' });
      assert.ok(res.status < 300, JSON.stringify(res.body));
    });
    assert.equal((await Delegation.findById(task._id)).status, 'Completed');
  });

  test('can complete its own checklist occurrence', async () => {
    const routine = await ChecklistRoutine.create({
      taskName: 'Daily cash count',
      taskCode: `CC2-${seq += 1}`,
      frequency: 'daily',
      doer: billing._id,
      createdBy: pc._id,
      startDate: new Date(),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const occurrence = await ChecklistOccurrence.create({
      routine: routine._id,
      taskName: routine.taskName,
      taskCode: routine.taskCode,
      doer: billing._id,
      frequency: 'daily',
      plannedDate: new Date(),
      status: 'pending',
    });

    await withServer(appFor(billing), async (url) => {
      const res = await patch(url, `${C}/tasks/${occurrence._id}/complete`, {});
      assert.ok(res.status < 300, JSON.stringify(res.body));
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('the PC keeps every capability the requirement reserves for it', () => {
  test('can create a task for another employee', async () => {
    await withServer(appFor(pc), async (url) => {
      const res = await post(url, D, {
        taskTitle: 'Chase the courier',
        doerId: billing._id.toString(),
        dueDate: tomorrow(),
      });
      assert.ok(res.status < 300, JSON.stringify(res.body));
    });
    const made = await Delegation.findOne({ taskTitle: 'Chase the courier' });
    assert.equal(String(made.doerId), String(billing._id));
  });

  test('can re-point a buddy task', async () => {
    const task = await taskFor(billing, {
      assignmentType: 'buddy',
      buddyChain: [
        { userId: billing._id, name: billing.user, order: 0 },
        { userId: otherEmployee._id, name: otherEmployee.user, order: 1 },
      ],
    });

    await withServer(appFor(pc), async (url) => {
      const res = await patch(url, `${D}/${task._id}/assignee`, {
        doerId: otherEmployee._id.toString(),
      });
      assert.ok(res.status < 300, JSON.stringify(res.body));
    });
  });

  test('can reassign a checklist occurrence', async () => {
    const routine = await ChecklistRoutine.create({
      taskName: 'Daily cash count',
      taskCode: `CC3-${seq += 1}`,
      frequency: 'daily',
      doer: billing._id,
      createdBy: pc._id,
      startDate: new Date(),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const occurrence = await ChecklistOccurrence.create({
      routine: routine._id,
      taskName: routine.taskName,
      taskCode: routine.taskCode,
      doer: billing._id,
      frequency: 'daily',
      plannedDate: new Date(),
      status: 'pending',
    });

    await withServer(appFor(pc), async (url) => {
      const res = await patch(url, `${C}/tasks/${occurrence._id}/reassign`, {
        newDoer: otherEmployee._id.toString(),
      });
      assert.ok(res.status < 300, JSON.stringify(res.body));
    });

    const after = await ChecklistOccurrence.findById(occurrence._id);
    assert.equal(String(after.doer), String(otherEmployee._id));
  });

  test('can complete a task that belongs to somebody else', async () => {
    const task = await taskFor(billing);
    await withServer(appFor(pc), async (url) => {
      const res = await put(url, `${D}/${task._id}`, { status: 'Completed' });
      assert.ok(res.status < 300, JSON.stringify(res.body));
    });
    assert.equal((await Delegation.findById(task._id)).status, 'Completed');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('nothing existing was disturbed', () => {
  /**
   * The requirement asks that existing assignments survive. The risk is not
   * that a permission change rewrites rows — it cannot — but that a refused
   * call leaves a half-applied edit behind it.
   */
  test('a refused assignment attempt writes nothing at all', async () => {
    const task = await taskFor(billing, {
      assignmentType: 'buddy',
      buddyChain: [{ userId: billing._id, name: billing.user, order: 0 }],
    });
    const before = (await Delegation.findById(task._id)).toObject();
    const auditsBefore = await AuditLog.countDocuments({});

    await withServer(appFor(billing), async (url) => {
      await patch(url, `${D}/${task._id}/assignee`, { doerId: otherEmployee._id.toString() });
      await put(url, `${D}/${task._id}`, {
        buddyChain: [{ userId: otherEmployee._id.toString(), name: otherEmployee.user, order: 0 }],
      });
      await post(url, D, {
        taskTitle: 'Sneak', doerId: otherEmployee._id.toString(), dueDate: tomorrow(),
      });
    });

    const after = (await Delegation.findById(task._id)).toObject();
    assert.equal(String(after.doerId), String(before.doerId));
    assert.equal(after.buddyChain.length, before.buddyChain.length);
    assert.equal(after.status, before.status);
    assert.equal(await Delegation.countDocuments({}), 1, 'no task was created');

    /*
     * The refusals ARE recorded, and that is deliberate: `recordDenied`
     * (utils/deniedAccess.js) writes an audit row on every permission refusal,
     * so an attempt to assign work is evidence whether or not it succeeded.
     * Asserted rather than merely tolerated — a change that stopped logging
     * denials would otherwise pass this file silently.
     */
    assert.ok(
      await AuditLog.countDocuments({}) > auditsBefore,
      'a refused assignment attempt should still leave a denied-access record',
    );
  });

  test('a task already assigned to Billing stays assigned to Billing', async () => {
    const task = await taskFor(billing);
    await withServer(appFor(billing), async (url) => {
      await get(url, D);
      await post(url, `${D}/${task._id}/remarks`, { text: 'Working on it.' });
    });
    const after = await Delegation.findById(task._id);
    assert.equal(String(after.doerId), String(billing._id));
    assert.equal(String(after.assignerId), String(pc._id), 'the original assigner is preserved');
  });
});
