/**
 * Per-user permissions and HRMS (Employee Portal only).
 *
 * The employee record gives staff `hrms_employee` in User.roles[]. For an
 * account on the per-user model the User Permissions table is the whole
 * answer: unticking HRMS must remove HRMS, from the guard and the sidebar.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { effectiveHrmsRoleKeys } from '../utils/hrmsAccessBridge.js';
import { currentUserAccessBasis } from '../utils/userPermissions.js';
import { hrmsRoleGrants, matrixRules } from '../utils/portalGrants.js';

describe('HRMS roles under per-user permissions', () => {
  test('an account on its role keeps the HRMS roles stored on it (unchanged)', () => {
    const keys = effectiveHrmsRoleKeys({ role: 'Warehouse User', roles: ['hrms_employee'], extraGrants: [] });
    assert.ok(keys.includes('hrms_employee'));
  });

  test('a per-user account with HRMS unticked has no HRMS, whatever User.roles holds', () => {
    const keys = effectiveHrmsRoleKeys({ role: 'Warehouse User', roles: ['hrms_employee', 'hrms_manager'], accessMode: 'user', userGrants: [], userPermissions: [] });
    assert.deepEqual(keys, []);
  });

  test('a per-user account with the HRMS box ticked gets that role', () => {
    const keys = effectiveHrmsRoleKeys({ role: 'Warehouse User', roles: [], accessMode: 'user', userGrants: [{ module: 'hrms', submodule: 'access', actions: ['view'] }], userPermissions: [] });
    assert.ok(keys.includes('hrms_employee'));
  });

  test('the first save starts from the stored HRMS roles, as their cells', () => {
    assert.deepEqual(hrmsRoleGrants(['hrms_employee', 'sales_x', 'hrms_auditor']), [
      { module: 'hrms', submodule: 'access', actions: ['view'] },
      { module: 'hrms', submodule: 'audit', actions: ['view'] },
    ]);
    const basis = currentUserAccessBasis({ role: 'Warehouse User', roles: ['hrms_employee'], extraGrants: [] });
    assert.ok(basis.storedGrants.some((g) => g.module === 'hrms' && g.submodule === 'access'));
    assert.equal(matrixRules().hrmsRoleCells.hrms_employee, 'hrms.access');
  });
});
