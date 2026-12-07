/**
 * WHO IS AN EMPLOYEE — one answer, for every picker that offers people.
 *
 * ---------------------------------------------------------------------------
 * THE BUG THIS EXISTS TO CLOSE
 * ---------------------------------------------------------------------------
 * `GET /checklist/users` returned `User.find({ status: 'Active' })`. Every
 * customer account in the business is an active user, so every customer
 * appeared in the Buddy System pickers on the Checklist screens — offered as a
 * primary assignee for internal work.
 *
 * `GET /delegation/meta/users` had the same shape with a plaster on it: a
 * literal blacklist, `role: { $nin: ['Customer', 'MSIL', ...] }`. That is the
 * wrong rule twice over. It misses any portal-only role a Super Admin invents
 * (a "Dealer" login is as much a customer as a `Customer` is — see
 * `utils/hrmsRoleGuard.js` for the same argument), and 'MSIL' is not a role at
 * all, it is a customer CATEGORY, so the name in that list never matched
 * anything.
 *
 * The real question is the one `isInternalRoleName` already answers for the
 * brand-access fences: is this role one of the business's OWN staff? It is
 * fail-closed — a blank, unknown or portal-only role is not internal — so a
 * cold role cache cannot widen a picker.
 *
 * ---------------------------------------------------------------------------
 * WHY THE FILTER IS BUILT IN TWO HALVES
 * ---------------------------------------------------------------------------
 * `isInternalRoleName` needs the role CACHE, which a Mongo query cannot call.
 * So `employeeAccountFilter()` resolves the cache to a concrete list of role
 * names and hands the database `role: { $in: [...] }` — scoped in the QUERY,
 * never filtered after the fact, for the same reason `getUsers` in the user
 * controller scopes there: a payload that contains accounts the screen then
 * hides has still disclosed them.
 */

import User from '../models/User.js';
import Employee from '../models/hrms/Employee.js';
import { isInternalRoleName } from './roleResolver.js';

/**
 * Employee statuses that can still be given work.
 *
 * The same three `buddy.service.js` has always used. Somebody on leave TODAY is
 * emphatically still eligible — that is what a buddy chain is for.
 */
export const WORKING_EMPLOYEE_STATUSES = ['active', 'probation', 'notice'];

/** Is this account one of the business's own staff? */
export const isEmployeeAccount = (account) =>
  Boolean(account) && isInternalRoleName(account.role);

/**
 * The Mongo filter for "an active employee account".
 *
 * Built from the live role catalogue, so a staff role invented this morning is
 * offered this morning and a role flagged `portalOnly` disappears from every
 * picker at once.
 */
export async function employeeAccountFilter({ activeOnly = true } = {}) {
  const roles = (await User.distinct('role')).filter((name) => isInternalRoleName(name));
  const filter = { role: { $in: roles } };
  if (activeOnly) filter.status = 'Active';
  return filter;
}

/**
 * Every account a picker may offer, newest rule applied: active, internal, and
 * not an employee who has left.
 *
 * Exited staff are dropped by the HRMS half. An account with no Employee record
 * is KEPT — plenty of legitimate internal logins predate the HRMS sync, and
 * refusing them would empty the pickers on a deployment that has not run it.
 *
 * @param {object} [options]
 * @param {string} [options.select]  projection, defaults to what a picker needs
 * @returns {Promise<Array>} lean user rows, sorted by name
 */
export async function listEmployeeAccounts({ select = 'user email role' } = {}) {
  const users = await User.find(await employeeAccountFilter())
    .select(select)
    .sort({ user: 1 })
    .lean();
  if (users.length === 0) return [];

  const exited = await Employee.find({
    userId: { $in: users.map((u) => u._id) },
    deletedAt: null,
    status: { $nin: WORKING_EMPLOYEE_STATUSES },
  }).select('userId').lean();

  if (exited.length === 0) return users;
  const out = new Set(exited.map((e) => String(e.userId)));
  return users.filter((u) => !out.has(String(u._id)));
}

export default { isEmployeeAccount, employeeAccountFilter, listEmployeeAccounts, WORKING_EMPLOYEE_STATUSES };
