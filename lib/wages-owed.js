// OWNER     cb-people
// RISK      money
// OWNS      what the shop still owes for pay: wages, super and PAYG withheld, picked by ROLE from the balance sheet's liabilities (wagesOwedOf), and which roles and advance group a country's pack uses — selectors, no SQL, no sum
'use strict';
/**
 * lib/wages-owed.js — PPL-54 part 1 (people, MONEY, books rules not tax rules): "what is still owed to staff, the fund and the tax office".
 *
 * NOT a reader of its own. The balance sheet (lib/books-bs-read.js, GET /api/books/bs) already carries every liability ledger with its balance, and a pay run, a move-in
 * opening balance (reg-au-movein WAGEPAYABLES → wages_payable) and an accrual (reg-au accrualPayableFor → wages_payable) all post to the SAME roles, so selecting by role
 * is the whole job; no second reader of wages_payable may exist (cb-critic 21 Dec). Amounts are the sheet's own minor units, credit-normal liabilities shown positive;
 * a debit balance (overpaid) stays NEGATIVE: never clamped, never flipped. A role the shop's chart does not have is null ("not applicable"), never 0; no payroll roles at all → null.
 * FIGURE    payroll.wages_owed (docs/truth-figures.json) · the keys are in docs/FIELDS.md (GET /api/books/bs `wages_owed`)
 * FLOW      chart (accounts with `role`) + liabilities (items { code, amount_minor }) → wagesOwedOf → { wages_payable_minor, super_payable_minor, payg_payable_minor } | null
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * CALLED BY lib/books-bs-read.js answerOf
 */
const ROLES = { wages_payable_minor: 'wages_payable', super_payable_minor: 'super_payable', payg_payable_minor: 'payg_withholding_payable' };

/** the roles THIS pack pays staff through: its own payable for an employee-benefit accrual (India salary_payable, the others wages_payable) */
function rolesOf(pack) {
  const own = pack && pack.accrualPayableFor && pack.accrualPayableFor({ line: 'employee_benefits', sch3: 'employee_benefits' });
  return own ? Object.assign({}, ROLES, { wages_payable_minor: own }) : ROLES;
}

/** the group a staff advance ledger sits in: where this pack files advances (India Loans and advances; AU, AE, NZ Advances and prepayments) */
function staffAdvanceGroup(pack) {
  const advance = ((pack && pack.ledgers) || []).find((ledger) => ledger.role === 'supplier_advance');
  return advance ? advance.group : 'loans_advances_asset';
}

/** the balance of one role: null when the chart has no such ledger, else the ledger's amount on the sheet (0 when it has no balance line) */
function owedOf(role, accounts, liabilities) {
  const account = accounts.find((item) => item.role === role);
  if (!account) return null;
  const line = liabilities.find((item) => String(item.code) === String(account.code));
  return line ? line.amount_minor : 0;
}

/** { wages_payable_minor, super_payable_minor, payg_payable_minor } read by role, or null when the chart has none of the three */
function wagesOwedOf(accounts, liabilities, pack) {
  if (!Array.isArray(accounts) || !Array.isArray(liabilities)) return null; /* fail closed: a sheet we could not read is "not known", never 0 owed */
  const owed = {};
  const roles = rolesOf(pack);
  Object.keys(roles).forEach((key) => (owed[key] = owedOf(roles[key], accounts, liabilities)));
  return Object.values(owed).every((value) => value === null) ? null : owed;
}

/** the answer's own key: { wages_owed } or {} (a chart with no payroll ledger leaves the key out: not applicable, never 0) */
const wagesOwedKey = (accounts, liabilities, pack) => {
  const owed = wagesOwedOf(accounts, liabilities, pack);
  return owed ? { wages_owed: owed } : {};
};

module.exports = { wagesOwedOf, wagesOwedKey, rolesOf, staffAdvanceGroup, ROLES };
