// @stage tested
// @stage-note [BOOKS · PERIOD · LODGED MARK] what the owner has said about a period being lodged, read in one place: the year-close word, and the day (fiscal_period.lodged_on). Nothing reads it yet.
'use strict';
/**
 * lib/books-lodged-mark.js — THE OWNER'S WORD THAT A PERIOD WAS LODGED, AND THE DAY HE GAVE (b959, lane posted-date-1222; data and reader only, no figure reads it).
 * OWNER     cb-accounting
 * RISK      money (a later rule reads it; this file changes no figure)
 * OWNS      ready() · markOfMonths(months, days) (pure) · markOf(handle, entity, shop, span, rows) → { said, on } for a tax period's months
 * CALLED BY lib/move-in-lodged-facts.js (rule u, lane rule-u-lodged-1222: markOfMonths + daysOf, the stored days read once); the writer (owner screen + route, cb-api signs) is a later slice
 * CARD      14-accounting/README
 * FLOW      a tax period's span ──▶ its month rows (books-period-lock.monthsCovered, the ONE months read) ──▶ each month: the year-close word (books-year-past.lodgedRow) or lodged_on ──▶ one answer for the period
 * ⭐ RULE. A period is SAID lodged only when EVERY month it covers is said; `on` is the one day when every said month carries the same lodged_on, else null. A tax close is "Prepared, not lodged" and is NEVER read as said;
 *   nothing is inferred from locked_at. Reopening a month must clear its lodged_on (the writer slice does it). The other readers of "lodged" (books-pack-pin lodgedCheck, books-cashflow-return endedUnlodged,
 *   cap-period peYearLodged) ask different questions (a pack version, a due-date list, a screen tick): they are listed in the PR and rewired by their owners, not here.
 */
const ready = async () => require('./schema').hasColumn('fiscal_period', 'lodged_on');

/** the months ([{ fiscal_year, period, row }]) and the stored days (Map 'fy/period' → 'YYYY-MM-DD') → { said, on } — pure */
function markOfMonths(months, days) {
  const past = require('./books-year-past');
  const keyOf = (month) => month.fiscal_year + '/' + month.period;
  const dayOf = (month) => days.get(keyOf(month)) || null;
  const said = months.length > 0 && months.every((month) => !!month.row && (past.lodgedRow(month.row) || !!dayOf(month)));
  const shared = new Set(months.map(dayOf));
  return { said, on: said && shared.size === 1 ? Array.from(shared)[0] : null }; /* one day on every month; a month said only by the year word has none, so no shared day */
}

/** the days stored on a shop's month rows → Map 'fy/period' → 'YYYY-MM-DD' (empty before b959) */
async function daysOf(handle, entity) {
  if (!(await ready())) return new Map();
  const found = await handle.query(`SELECT fiscal_year, period, to_char(lodged_on, 'YYYY-MM-DD') AS day FROM fiscal_period WHERE entity_id = $1 AND lodged_on IS NOT NULL`, [entity]);
  return new Map(found.rows.map((row) => [row.fiscal_year + '/' + row.period, row.day]));
}

/** a tax period (span) → { said, on }: said only when every covered month is; `on` the one shared day, else null */
async function markOf(handle, entity, shop, span, rows) {
  const months = await require('./books-period-lock').monthsCovered(handle, entity, shop, span, rows);
  return markOfMonths(months, await daysOf(handle, entity));
}

module.exports = { ready, markOfMonths, markOf, daysOf };
