/**
 * Restrict task assignment to the PC — the DATA half of the change.
 *
 *   node scripts/revoke-task-assignment.js            # report only (default)
 *   node scripts/revoke-task-assignment.js --apply    # write
 *
 * ---------------------------------------------------------------------------
 * WHY THE CODE CHANGE IS NOT ENOUGH ON ITS OWN
 * ---------------------------------------------------------------------------
 * `assign_work_queue_task` was removed from `WORK_QUEUE_DOER` in
 * config/permissions.js, so a role with NO row in the `roles` collection no
 * longer holds it. But `resolveRolePermissions` says, in as many words: "the
 * row exists, so the row decides" — nothing from the compiled baseline is
 * mixed in once a role has been written to the database. Every built-in role
 * in this deployment HAS a row (that is what `seed-role-baselines` is for), and
 * those rows were written while the key was still in the doer bundle.
 *
 * So Billing, Accounts, Sales, Warehouse User, Billing Head and Management all
 * still carry `work_queue.assignment: ['edit']` in their stored grants, and
 * would keep assigning tasks after the deploy. `seed-role-baselines --apply`
 * does not help: it says itself that it NEVER REMOVES A GRANT, by design.
 *
 * This script is the one that removes it.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT TOUCHES, AND WHAT IT DELIBERATELY DOES NOT
 * ---------------------------------------------------------------------------
 *   roles          the `work_queue.assignment` cell and the flat
 *                  `assign_work_queue_task` key are removed from every role
 *                  EXCEPT `PC` and any role marked `isSuperAdmin`
 *
 *   users          per-account overrides are REPORTED, NEVER WRITTEN.
 *                  `extraGrants`, `userGrants` and `userPermissions` can each
 *                  carry the key for one person, and those are deliberate
 *                  exceptions somebody made by hand. A migration that silently
 *                  revoked them would undo a decision without telling anybody,
 *                  so they are listed for a human to settle. These are exactly
 *                  the "existing permission overrides that could unintentionally
 *                  allow unauthorized users to assign tasks".
 *
 *   assignments    none. No task changes hands, no doer is rewritten. This
 *                  changes who may assign in future, not who holds what today.
 *
 * Idempotent: running it twice reports nothing to do the second time.
 *
 * SAFETY: it goes through `connectDatabase`, which refuses a non-local
 * MONGODB_URI unless DB_ALLOW_REMOTE=true is set deliberately.
 */

import 'dotenv/config';
import mongoose from 'mongoose';

import { connectDatabase } from '../config/database.js';
import Role from '../models/Role.js';
import User from '../models/User.js';
import { PERMISSIONS } from '../config/permissions.js';

const APPLY = process.argv.includes('--apply');

const KEY = PERMISSIONS.ASSIGN_WORK_QUEUE_TASK;
const CELL = { module: 'work_queue', submodule: 'assignment' };

/** The roles that are MEANT to keep it. */
const keeps = (role) => role.name === 'PC' || role.isSuperAdmin === true;

const isAssignmentCell = (g) => g?.module === CELL.module && g?.submodule === CELL.submodule;

const run = async () => {
  await connectDatabase();
  console.log(`\n[revoke-task-assignment] mode: ${APPLY ? 'APPLY' : 'REPORT ONLY'}\n`);

  // ── roles ────────────────────────────────────────────────────────────────
  const roles = await Role.find({}).lean();
  let changed = 0;

  for (const role of roles) {
    if (keeps(role)) {
      console.log(`  = ${role.name}: keeps assignment (${role.isSuperAdmin ? 'super admin' : 'PC'})`);
      continue;
    }

    const hasCell = (role.grants ?? []).some(isAssignmentCell);
    const hasKey = (role.permissions ?? []).includes(KEY);
    if (!hasCell && !hasKey) continue;

    console.log(`  - ${role.name}: removing assignment${hasCell ? ' [cell]' : ''}${hasKey ? ' [flat key]' : ''}`);
    changed += 1;

    if (APPLY) {
      await Role.updateOne(
        { _id: role._id },
        {
          $set: {
            grants: (role.grants ?? []).filter((g) => !isAssignmentCell(g)),
            permissions: (role.permissions ?? []).filter((k) => k !== KEY),
          },
        },
      );
    }
  }

  // ── per-account overrides: reported only ─────────────────────────────────
  const overrides = await User.find({
    $or: [
      { 'extraGrants.module': CELL.module, 'extraGrants.submodule': CELL.submodule },
      { 'userGrants.module': CELL.module, 'userGrants.submodule': CELL.submodule },
      { userPermissions: KEY },
    ],
  }).select('user email role accessMode').lean();

  console.log(`\n  ${changed} role row(s) ${APPLY ? 'updated' : 'would be updated'}.`);

  if (overrides.length === 0) {
    console.log('  No per-account overrides grant task assignment.\n');
  } else {
    console.log(`\n  ⚠ ${overrides.length} ACCOUNT-LEVEL OVERRIDE(S) — not touched, decide by hand:`);
    for (const u of overrides) {
      console.log(`      ${u.user || u.email} (${u.role}, accessMode: ${u.accessMode ?? 'role'})`);
    }
    console.log('    Clear these on the User Permissions screen if they should not assign tasks.\n');
  }

  if (!APPLY) console.log('  Nothing was written. Re-run with --apply.\n');

  await mongoose.disconnect();
};

run().catch(async (error) => {
  console.error(`[revoke-task-assignment] ${error.message}`);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
