/**
 * Employee accounts only, for every picker that offers people.
 *
 * ---------------------------------------------------------------------------
 * THE SERVER IS THE FENCE; THIS IS THE AFFORDANCE
 * ---------------------------------------------------------------------------
 * `backend/utils/employeeDirectory.js` decides who is an employee, from the
 * live role catalogue, and the task endpoints refuse a customer id whatever
 * reaches them. This is the second line: it keeps a stale cached list from
 * rendering a customer into a dropdown, and it is the one copy of the rule the
 * screens share rather than the three slightly different inline filters that
 * were here before.
 *
 * It cannot see the `portalOnly` flag on a role a Super Admin invented - the
 * browser has no role catalogue - so it is deliberately NOT the authority. If
 * the two ever disagree, the server wins and the user gets a clear refusal.
 */

const CUSTOMER_ROLES = new Set(["customer", "msil"]);

/** Is this account one of the business's own staff? */
export const isEmployeeAccount = (account) => {
  if (!account) return false;
  const role = String(account.role || "").trim().toLowerCase();
  if (!role || CUSTOMER_ROLES.has(role)) return false;
  // Fields only a customer record carries. A staff account never has them.
  if (account.customerName || account.customerCategory) return false;
  if (account.status && account.status !== "Active") return false;
  return true;
};

/** The subset of `users` a picker may offer. */
export const employeeAccountsOnly = (users = []) => (users || []).filter(isEmployeeAccount);

export default { isEmployeeAccount, employeeAccountsOnly };
