'use strict';
/**
 * lib/books-chart-rows.js — the pack's chart rows as a shop's chart is laid from them: the parent of each row, the ledger_account row it becomes, the periods of a re-laid year (split out of books.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      groupCodeByKey(rows) (the ONE key → code map of parents: GROUP rows only) · chartRowsWithParentCode(pack) · accountOfChartRow(row, parentId, country, options) · relabelRowsOf(pack, fiscalYear) · relayYear(handle, entity, pack, fiscalYear)
 * CALLED BY lib/books.js (seedChart · reseedUnposted) · lib/books-store-pack.js (addChartAdditions)
 * FLOW      books-engines.chartRows(pack) ──▶ groupCodeByKey ──▶ each row's parent group ──▶ the seeded account
 * CARD      14-accounting/README
 * ⭐ A parent key always names a group, but a pack may use the same key for a group AND a ledger (AU 'sales': group G4000 and the Sales ledger 4000; 'purchases', 'suspense'; IN 'capital', 'bank_od'). A map over ALL rows let the ledger win:
 * Sales 4000 got no parent and 4010 hung under the ledger 4000, so the Sales group could not be found (walk 16 Dec, BIZ-new-1; tests/chart-parent-keys.test.cjs walks every pack).
 */
const Engines = require('./books-engines');

/** the key → code map of a chart's parents: GROUP rows only */
const groupCodeByKey = (rows) => new Map(rows.filter((item) => item.is_group).map((item) => [item.key, item.code]));
/** the pack's chart rows, each with `parent_code`: the code of its GROUP (the chart a country correction lays over the shop's) */
function chartRowsWithParentCode(pack) {
  const rows = Engines.chartRows(pack), codeByKey = groupCodeByKey(rows);
  return rows.map((item) => Object.assign({}, item, { parent_code: item.parent ? codeByKey.get(item.parent) || null : null }));
}
/** the ledger_account row a seeded chart row becomes: the pack row, its parent's id, the country and version it came from, who seeded it */
const accountOfChartRow = (row, parentId, country, options) => ({ code: row.code, name: row.name, parent_id: parentId || null, is_group: row.is_group, nature: row.nature, role: row.role, pack_code: country, pack_version: options.pack_version || null, tally_group: row.tally_group, sch3_line: row.sch3_line, saft_grouping: row.saft_grouping, by: options.by });
/** the period rows (0 = the opening, 1..12) a year is re-labelled to when its dates are not the new pack's */
function relabelRowsOf(pack, fiscalYear) {
  const packs = Engines.packs(), yearRange = packs.fyRange(fiscalYear, pack), rows = [{ period: 0, fiscal_year: fiscalYear, start_date: yearRange.start, end_date: yearRange.start }];
  for (let count = 1; count <= 12; count++) {
    const monthRange = packs.periodRange(fiscalYear, count, pack);
    rows.push({ period: count, fiscal_year: fiscalYear, start_date: monthRange.start, end_date: monthRange.end });
  }
  return rows;
}
/**
 * FX-AU1: a year is re-laid when its DATES are not the new pack's, not only when its label differs. India and Australia both call Oct 2026 "2026-27" (April vs July), so the label test kept India's April–March under an Australian ledger and the To-do
 * counted April … September as over and open. The year already carrying the new label is re-laid in place; else the old one is re-labelled; none held → nothing to do.
 */
async function relayYear(handle, entity, pack, fiscalYear) {
  const S = require('./books-store'), have = await S.periods(handle, entity), packs = Engines.packs(), firstMonth = packs.periodRange(fiscalYear, 1, pack);
  const same = have.filter((item) => item.fiscal_year === fiscalYear), laidRight = same.some((item) => Number(item.period) === 1 && Engines.ymd(item.start_date) === firstMonth.start);
  const oldFy = same.length ? (laidRight ? null : fiscalYear) : [...new Set(have.map((item) => item.fiscal_year))].filter((year) => year !== fiscalYear)[0] || null;
  if (oldFy) await S.relabelPeriods(handle, entity, oldFy, relabelRowsOf(pack, fiscalYear));
}
module.exports = { groupCodeByKey, chartRowsWithParentCode, accountOfChartRow, relabelRowsOf, relayYear };
