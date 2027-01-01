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
/** the country the registration answer was given for: the stamp setup_source.fy_country the country-setup save writes (or fy_country on a row already read), else null (a row saved before the stamp) */
const stampOf = (governance) => String((governance && (governance.fy_country || (governance.setup_source && governance.setup_source.fy_country))) || '').toUpperCase() || null;
const isCountry = (stamp, country) => !stamp || !country || stamp === String(country).toUpperCase();
/** the registration month, counted unless it was stamped for ANOTHER country (a stale month after a country change); an unstamped row counts, as it always did */
const answeredMonth = (governance, country) => (governance && isCountry(stampOf(governance), country) ? validMonth(governance.fy_start_month) : null);
/** the registration month only when it is STAMPED for this country (what an enable() lays: before the stamp the pack's year stood, CS2); null otherwise */
const stampedMonthOf = (governance, country) => (stampOf(governance) && country && stampOf(governance) === String(country).toUpperCase() ? validMonth(governance.fy_start_month) : null);
/** the words of a save with the stamp setup_source.fy_country added when the month is NOT the country pack's own (a chosen year); a month equal to the pack's reads the same with or without it */
function stampedSource(source, country, month) {
  const pack = country ? require('./regulation').packFor(String(country).toUpperCase()) : null;
  const own = pack && pack.fiscalYear ? pack.fiscalYear.startMonth : null;
  return Number(month) === own ? Object.assign({}, source) : Object.assign({}, source, { fy_country: country });
}
/** the month of the first of: the books setting, the registration answer, the pack (fiscalYear.startMonth, else its legacy fy_start_month); null when none says. parts.country, when given, drops a row of another country */
function fyMonthOf(parts) {
  const p = parts || {}, pack = p.pack || {};
  return rowMonth(p.setting, p.country) || answeredMonth(p.governance, p.country) || validMonth(pack.fiscalYear && pack.fiscalYear.startMonth) || validMonth(pack.fy_start_month);
}
/** the year-start member of a books setting as enable() is about to lay it, from the pack enablePackOf answered (it already carries the enabling month) */
const settingMonthOf = (pack) => ({ fy_start_month: fyMonthOf({ setting: pack }) });
/** the month an enable() lays: the caller's, else the books setting already held for THIS country (a re-enable keeps it; another country's month is never kept: CS2), else registration, else the pack */
function enableMonthOf(parts) {
  const held = parts.current && String(parts.current.country || '').toUpperCase() === parts.country ? parts.current : null;
  return fyMonthOf({ country: parts.country, setting: { fy_start_month: parts.asked || (held && held.fy_start_month) }, governance: parts.governance, pack: parts.pack });
}
/**
 * W6-25 (Athi 10 Dec: "year start per registration"): the books setting's year start follows the registration answer while the shop holds no chit and no books entry, so every screen
 * (Ledgers, TB, P&L, BS: fyMonthOf reads the setting first) starts from the REGISTERED year. Only a setting of THIS country (CS2); only when the month differs. Once a chit or an
 * entry exists the year stays as it is (country-setup fyLockRefusal_ refused a different month; a change after entries is Athi's separate row).
 */
async function settingFollowsRegistration(handle, entity, setup) {
  const schema = require('./schema');
  if (!setup.fy_start_month || !setup.country || !(await schema.hasTable('books_setting'))) return; /* a stand-in db or a pre-books shop has no such table */
  const ledger = (await schema.hasTable('journal_entry')) ? ' AND NOT EXISTS (SELECT 1 FROM journal_entry WHERE entity_id = $1)' : '';
  await handle.query(
    `UPDATE books_setting SET fy_start_month = $2, updated_at = now()
      WHERE entity_id = $1 AND upper(country) = upper($3) AND fy_start_month <> $2 AND NOT EXISTS (SELECT 1 FROM chit_header WHERE entity_id = $1)${ledger}`,
    [entity, setup.fy_start_month, setup.country]
  );
}
module.exports = { settingFollowsRegistration, fyMonthOf, enableMonthOf, settingMonthOf, stampedMonthOf, stampedSource };
