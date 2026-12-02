/**
 * "View means view, and View shows the data." — the Employee Portal half.
 *
 * The Customer Portal's copy of this file covers the booking and user screens;
 * this covers the three places the SAME two confusions lived here:
 *
 *   1. A VIEW TICK MUST NOT AUTHORISE A WRITE. Eight sub-modules spelled their
 *      View cell with the key that also authorises writing them, and ticking a
 *      cell hands out EVERY key on it — so FMS Masters' View granted
 *      `manage_o2d_masters` and Deleted Tasks' View granted the key that purges
 *      the bin. The registry splits those now (`legacyView`).
 *
 *   2. A VIEW TICK MUST ACTUALLY SHOW SOMETHING. FMS stage visibility was keyed
 *      off ROLE NAME against the stage masters, so a role granted FMS → View
 *      that nobody had named on a stage got an empty list; the Work Queue's
 *      "manager sees every row" was a hardcoded list of four role names that no
 *      amount of ticking could change; and the Executive Scoreboard's Edit cell
 *      was ignored entirely in favour of the same kind of list.
 */

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import Role from '../models/Role.js';
import { O2dStageMaster } from '../models/o2d/O2dStageMaster.js';
import { startTestMongo, stopTestMongo, syncIndexes, clearCollections } from './helpers/mongo.js';
import { can, loadRoles, resolveRolePermissions } from '../utils/roleResolver.js';
import { MODULES, compileGrants, keysAdmitting, keysAdmittingOn, keysForGrant } from '../config/moduleRegistry.js';
import { visibleStagesFor, applyStageVisibility } from '../modules/o2d/stageVisibility.service.js';

const WRITE_ACTIONS = ['create', 'edit', 'delete', 'approve'];

before(async () => {
  await startTestMongo();
  await syncIndexes(Role, O2dStageMaster);
});
after(stopTestMongo);

beforeEach(async () => {
  await clearCollections();
  await Role.create({ name: 'Super Admin', isSuperAdmin: true, isSystem: true, grants: [], permissions: [] });
  await loadRoles();
});

// ───────────────────────────────────────────────────────────────────────────
// 1. VIEW NEVER AUTHORISES A WRITE
// ───────────────────────────────────────────────────────────────────────────

describe('a View tick grants no write key', () => {
  test('no cell\'s View action lists a key that any write action also lists', () => {
    const writeKeys = new Set();
    for (const mod of MODULES) {
      for (const sub of mod.submodules) {
        for (const action of WRITE_ACTIONS) {
          for (const key of sub.actions?.[action] ?? []) writeKeys.add(key);
        }
      }
    }
    const offenders = [];
    for (const mod of MODULES) {
      for (const sub of mod.submodules) {
        for (const key of sub.actions?.view ?? []) {
          if (writeKeys.has(key)) offenders.push(`${mod.key}.${sub.key}:view -> ${key}`);
        }
      }
    }
    assert.deepEqual(offenders, []);
  });

  test('ticking View on any cell satisfies no write cell anywhere', () => {
    const offenders = [];
    for (const mod of MODULES) {
      for (const sub of mod.submodules) {
        if (!sub.actions?.view?.length) continue;
        const held = compileGrants([{ module: mod.key, submodule: sub.key, actions: ['view'] }]);
        for (const m2 of MODULES) {
          for (const s2 of m2.submodules) {
            for (const action of WRITE_ACTIONS) {
              const keys = keysAdmittingOn(s2, action);
              if (keys.length && keys.some((k) => held.has(k))) {
                offenders.push(`${mod.key}.${sub.key}:view -> ${m2.key}.${s2.key}:${action}`);
              }
            }
          }
        }
      }
    }
    assert.deepEqual(offenders, []);
  });

  test('FMS Masters: View reads the stage masters, Edit rewrites them', async () => {
    await Role.create({
      name: 'Stage Reader',
      grants: [{ module: 'o2d', submodule: 'masters', actions: ['view'] }],
    });
    await loadRoles();
    assert.deepEqual([...resolveRolePermissions('Stage Reader')], ['view_o2d_masters']);
    assert.equal(can({ role: 'Stage Reader' }, 'o2d', 'masters', 'view'), true);
    assert.equal(can({ role: 'Stage Reader' }, 'o2d', 'masters', 'edit'), false);
  });

  test('Deleted Tasks: View opens the bin, Delete and Approve do not come with it', async () => {
    await Role.create({
      name: 'Bin Reader',
      grants: [{ module: 'work_queue', submodule: 'trash', actions: ['view'] }],
    });
    await loadRoles();
    assert.deepEqual([...resolveRolePermissions('Bin Reader')], ['view_work_queue_trash']);
    assert.equal(can({ role: 'Bin Reader' }, 'work_queue', 'trash', 'view'), true);
    assert.equal(can({ role: 'Bin Reader' }, 'work_queue', 'trash', 'delete'), false);
    assert.equal(can({ role: 'Bin Reader' }, 'work_queue', 'trash', 'approve'), false);
  });

  test('a legacy key still admits, and is never granted', async () => {
    assert.deepEqual(keysForGrant('o2d', 'masters', 'view'), ['view_o2d_masters']);
    assert.ok(keysAdmitting('o2d', 'masters', 'view').includes('manage_o2d_masters'));

    await Role.create({
      name: 'Stage Editor', grants: [], permissions: ['manage_o2d_masters'],
    });
    await loadRoles();
    // The old key opens the door it always opened...
    assert.equal(can({ role: 'Stage Editor' }, 'o2d', 'masters', 'view'), true);
    assert.equal(can({ role: 'Stage Editor' }, 'o2d', 'masters', 'edit'), true);
    // ...and ticking View never hands it out.
    const viewOnly = compileGrants([{ module: 'o2d', submodule: 'masters', actions: ['view'] }]);
    assert.ok(!viewOnly.has('manage_o2d_masters'));
  });
});

// ───────────────────────────────────────────────────────────────────────────
// 2. VIEW SHOWS THE DATA
// ───────────────────────────────────────────────────────────────────────────

describe('FMS stage visibility', () => {
  const master = (stageNumber, ownerRole, extra = {}) => O2dStageMaster.create({
    stageNumber,
    key: `stage_${stageNumber}`,
    name: `Stage ${stageNumber}`,
    ownerRole,
    enabled: true,
    slaType: 'WORKING_DAYS',
    slaValue: 1,
    ...extra,
  });

  test('a role attached to some stages sees exactly those', async () => {
    await master(1, 'Billing');
    await master(2, 'Accounts');
    await master(3, 'Warehouse User');
    assert.deepEqual((await visibleStagesFor({ role: 'Billing' })).sort(), [1]);
  });

  test('a role attached to NO stage is unscoped, not blinded', async () => {
    // THE DEFECT. `[]` meant "scoped to nothing", so a role the Super Admin had
    // ticked FMS -> Stages -> View for opened the screen and saw no stages at
    // all. Nobody had scoped it; there is no scope to apply.
    await master(1, 'Billing');
    await master(2, 'Accounts');
    assert.equal(await visibleStagesFor({ role: 'Management' }), null);

    const rows = [{ stageNumber: 1 }, { stageNumber: 2 }];
    const out = applyStageVisibility(rows, await visibleStagesFor({ role: 'Management' }));
    assert.equal(out.scoped, false);
    assert.equal(out.stages.length, 2);
    assert.equal(out.hiddenStageCount, 0);
  });

  test('an attached role stays narrowed, and is told how much is hidden', async () => {
    await master(1, 'Billing');
    await master(2, 'Accounts');
    const visible = await visibleStagesFor({ role: 'Billing' });
    const out = applyStageVisibility([{ stageNumber: 1 }, { stageNumber: 2 }], visible);
    assert.equal(out.scoped, true);
    assert.deepEqual(out.stages.map((s) => s.stageNumber), [1]);
    assert.equal(out.hiddenStageCount, 1);
  });

  test('an unrestricted account is unscoped as it always was', async () => {
    await master(1, 'Billing');
    assert.equal(await visibleStagesFor({ role: 'Super Admin' }), null);
  });

  test('`alsoAllowedRoles` and `completedByRole` still attach a role', async () => {
    await master(1, 'Billing', { completedByRole: 'Accounts' });
    await master(2, 'Warehouse User', { alsoAllowedRoles: ['Accounts'] });
    await master(3, 'Import Team');
    assert.deepEqual((await visibleStagesFor({ role: 'Accounts' })).sort(), [1, 2]);
  });
});

describe('Work Queue: who works the whole queue', () => {
  test('is the Work Queue Administration View cell, not a list of role names', async () => {
    /*
     * Was `['Super Admin', 'Admin', 'Management', 'HR']`, compiled in. The
     * authority has a key now (`administer_work_queue`), so a custom role the
     * Super Admin ticks Work Queue Administration -> View for works the whole
     * queue, and one they do not does not, whatever it is called.
     *
     * Deliberately NOT `manage_work_queue`: that key is in WORK_QUEUE_DOER, so
     * every task-doer holds it and keying the predicate off it would promote
     * Billing, Accounts and Warehouse User to managers. The second assertion
     * below is what catches that if anybody tries it again.
     */
    await Role.create({
      name: 'Queue Supervisor',
      grants: [
        { module: 'work_queue', submodule: 'tasks', actions: ['view'] },
        { module: 'work_queue', submodule: 'administration', actions: ['view'] },
      ],
    });
    await Role.create({
      name: 'Queue Doer',
      grants: [
        { module: 'work_queue', submodule: 'tasks', actions: ['view', 'create', 'edit', 'delete', 'approve'] },
      ],
    });
    await loadRoles();

    assert.equal(can({ role: 'Queue Supervisor' }, 'work_queue', 'administration', 'view'), true);
    // A doer holding every action on Tasks - including `manage_work_queue`,
    // which Delete compiles to - is still not a manager.
    assert.ok(resolveRolePermissions('Queue Doer').includes('manage_work_queue'));
    assert.equal(can({ role: 'Queue Doer' }, 'work_queue', 'administration', 'view'), false);
  });

  test('a role named "Management" with the cell unticked is not a manager', async () => {
    await Role.create({
      name: 'Management',
      grants: [{ module: 'work_queue', submodule: 'tasks', actions: ['view'] }],
    });
    await loadRoles();
    assert.equal(can({ role: 'Management' }, 'work_queue', 'administration', 'view'), false);
  });

  test('purging the bin and restoring from it are separate grants', async () => {
    await Role.create({
      name: 'Bin Restorer',
      grants: [{ module: 'work_queue', submodule: 'trash', actions: ['view', 'approve'] }],
    });
    await loadRoles();
    assert.equal(can({ role: 'Bin Restorer' }, 'work_queue', 'trash', 'approve'), true);
    assert.equal(can({ role: 'Bin Restorer' }, 'work_queue', 'trash', 'delete'), false,
      'restoring a task must not also authorise destroying one');
  });
});

describe('Executive Scoreboard edit', () => {
  test('follows the work_queue.scoreboard Edit cell', async () => {
    await Role.create({
      name: 'Scoreboard Editor',
      grants: [{ module: 'work_queue', submodule: 'scoreboard', actions: ['view', 'edit'] }],
    });
    await Role.create({
      name: 'Scoreboard Reader',
      grants: [{ module: 'work_queue', submodule: 'scoreboard', actions: ['view'] }],
    });
    await loadRoles();
    assert.equal(can({ role: 'Scoreboard Editor' }, 'work_queue', 'scoreboard', 'edit'), true);
    assert.equal(can({ role: 'Scoreboard Reader' }, 'work_queue', 'scoreboard', 'edit'), false);
    assert.equal(can({ role: 'Scoreboard Reader' }, 'work_queue', 'scoreboard', 'view'), true);
  });
});
