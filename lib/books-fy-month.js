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
/** a row of another country is not this shop's fact (CS2): its month is ignored */
const sameCountry = (row, country) => !(row && row.country && country && String(row.country).toUpperCase() !== String(country).toUpperCase());
/** the valid month a books setting row holds for this country, else null */
const rowMonth = (row, country) => (row && sameCountry(row, country) ? validMonth(row.fy_start_month) : null);
/** the country the registration answer was given for: the stamp setup_source.fy_country the country-setup save writes (or fy_country on a row already read), else null */
const stampOf = (governance) => String((governance && (governance.fy_country || (governance.setup_source && governance.setup_source.fy_country))) || '').toUpperCase() || null;
/** the registration month, counted only when it was given for THIS country; an unstamped row (saved before the stamp) or another country's falls to the pack, as it always did */
const answeredMonth = (governance, country) => (governance && country && stampOf(governance) === String(country).toUpperCase() ? validMonth(governance.fy_start_month) : null);
/** the month of the first of: the books setting, the registration answer, the pack (fiscalYear.startMonth, else its legacy fy_start_month); null when none says. parts.country, when given, drops a row of another country */
function fyMonthOf(parts) {
  const p = parts || {}, pack = p.pack || {};
  return rowMonth(p.setting, p.country) || answeredMonth(p.governance, p.country) || validMonth(pack.fiscalYear && pack.fiscalYear.startMonth) || validMonth(pack.fy_start_month);
}
/** the month an enable() lays: the caller's, else the books setting already held for THIS country (a re-enable keeps it; another country's month is never kept: CS2), else registration, else the pack */
function enableMonthOf(parts) {
  const held = parts.current && String(parts.current.country || '').toUpperCase() === parts.country ? parts.current : null;
  return fyMonthOf({ country: parts.country, setting: { fy_start_month: parts.asked || (held && held.fy_start_month) }, governance: parts.governance, pack: parts.pack });
}
module.exports = { fyMonthOf, enableMonthOf };
