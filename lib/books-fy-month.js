'use strict';
/**
 * lib/books-fy-month.js — THE MONTH A SHOP'S FINANCIAL YEAR STARTS (ACC-468, DECISIONS 2026-12-06): the ONE resolver.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      fyMonthOf({ setting, governance, pack }) → 1..12 or null · enableMonthOf(parts) → the month an enable() lays
 * CALLED BY lib/books.js (packOf · enablePackOf; re-exported as Books.fyMonthOf) · lib/till-summary.js shopYearOf · lib/country-setup.js (heldSetup · yearStartOf) · lib/books-practice.js (the firm list's year on year)
 * CARD      14-accounting/README
 * FLOW      books setting + registration answer + country pack ──▶ fyMonthOf ──▶ the month (or null, fail-closed: the caller refuses in words) ──▶ accounts-packs fyRange gives the days
 * RULE      the books setting is the truth (every ledger, TB and P&L reader uses it), else the shop's registration answer (entity_governance), else the country pack's statutory month. Never a default: nobody says → null, and the caller refuses in words.
 */
const validMonth = (value) => {
  const month = Number(value);
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : null;
};
/** the month of the first of: the books setting, the registration answer, the pack (fiscalYear.startMonth, else its legacy fy_start_month); null when none says */
function fyMonthOf(parts) {
  const p = parts || {}, pack = p.pack || {};
  return validMonth(p.setting && p.setting.fy_start_month) || validMonth(p.governance && p.governance.fy_start_month) || validMonth(pack.fiscalYear && pack.fiscalYear.startMonth) || validMonth(pack.fy_start_month);
}
/** the month an enable() lays: the caller's, else the books setting already held for THIS country (a re-enable keeps it; another country's month is never kept: CS2), else registration, else the pack */
function enableMonthOf(parts) {
  const held = parts.current && String(parts.current.country || '').toUpperCase() === parts.country ? parts.current : null;
  return fyMonthOf({ setting: { fy_start_month: parts.asked || (held && held.fy_start_month) }, governance: parts.governance, pack: parts.pack });
}
module.exports = { fyMonthOf, enableMonthOf };
