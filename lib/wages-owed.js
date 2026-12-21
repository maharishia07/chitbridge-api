// OWNER     cb-people
// RISK      money
// OWNS      what the shop still owes for pay: wages, super and PAYG withheld, picked by ROLE from the balance sheet's liabilities (wagesOwedOf) — a selector, no SQL, no sum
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

/** the balance of one role: null when the chart has no such ledger, else the ledger's amount on the sheet (0 when it has no balance line) */
function owedOf(role, accounts, liabilities) {
  const account = accounts.find((item) => item.role === role);
  if (!account) return null;
  const line = liabilities.find((item) => String(item.code) === String(account.code));
  return line ? line.amount_minor : 0;
}

/** { wages_payable_minor, super_payable_minor, payg_payable_minor } read by role, or null when the chart has none of the three */
function wagesOwedOf(accounts, liabilities) {
  if (!Array.isArray(accounts) || !Array.isArray(liabilities)) return null; /* fail closed: a sheet we could not read is "not known", never 0 owed */
  const owed = {};
  Object.keys(ROLES).forEach((key) => (owed[key] = owedOf(ROLES[key], accounts, liabilities)));
  return Object.values(owed).every((value) => value === null) ? null : owed;
}

/** the answer's own key: { wages_owed } or {} (a chart with no payroll ledger leaves the key out: not applicable, never 0) */
const wagesOwedKey = (accounts, liabilities) => {
  const owed = wagesOwedOf(accounts, liabilities);
  return owed ? { wages_owed: owed } : {};
};

module.exports = { wagesOwedOf, wagesOwedKey, ROLES };
