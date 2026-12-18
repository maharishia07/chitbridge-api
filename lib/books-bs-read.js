'use strict';
/**
 * @stage tested
 * lib/books-bs-read.js — GET /api/books/bs in steps: the chart's natures and notes, the sheet at a day, the earlier months and years beside it, the heads, the totals
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      readBalanceSheet(handle, ask) → the balance sheet figures for the as-at day, with the prior month and year beside them · each step as one small function
 * CALLED BY routes/books.js (GET /bs)
 * FLOW      chartOf → sheetAt (now) → earlierSheets (month, year) → bsTagged per side → ask.groupsOf → totals → { assets, liabilities, equity, groups, compare, schedule_iii }
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * Lifted out of routes/books.js verbatim (the statements, their order and their text are unchanged); the route keeps the gates, the as-at day and the answer's keys. `ask` = { req, entity, currency, asOf, groupsOf }.
 */
const B = require('./books');
const S = require('./books-store');
const statementNotes = require('./books-statement-notes');
const moneyOps = require('./books-money-ops');
const logger = require('./logger');
const reportPeriod = require('./books-report-period');
const { flat, bsTagged, sched3 } = require('./books-bs-shape');

/** the chart's natures (equity from liabilities), the pack's netting notes and the heading a ledger sits under */
async function chartOf(handle, ask) {
  const { req, entity } = ask;
  const chart = await S.accounts(handle, entity),
    nature = new Map(chart.map((item) => [String(item.code), item.nature])),
    byCode = new Map(chart.map((item) => [String(item.code), item])),
    notes = statementNotes.netOfByRole((B.packOf(req.books).presentation || {}).taxNetting, chart);
  /* the heading a ledger sits under: the pack's own top group of the chart (never a word of ours) */
  const headOf = (code) => {
    let item = byCode.get(String(code));
    while (item && item.parent_code && byCode.get(String(item.parent_code))) item = byCode.get(String(item.parent_code));
    return item && item.code ? { code: String(item.code), name: item.name } : null;
  };
  return { nature, notes, headOf };
}

/** the balance sheet read at one day: its liabilities split from equity by the chart's nature, the netting notes laid on, the totals */
async function sheetAt(handle, ask, chart, day0) {
  const { req, entity } = ask;
  const { nature, notes } = chart;
    const bs = await B.balanceSheet(handle, entity, day0, B.entityBasisOf(req.books)); /* undefined until the entity-type decision is taken → Schedule III */
    const left = flat(bs.liabilities),
      liabilities = statementNotes.withNetOf(left.filter((item) => item.code && nature.get(String(item.code)) !== 'equity'), notes),
      equity = left.filter((item) => !item.code || nature.get(String(item.code)) === 'equity');
    return { bs, assets: statementNotes.withNetOf(flat(bs.assets), notes), liabilities, equity, total_liabilities_minor: statementNotes.totalOf(liabilities, ask.currency), total_equity_minor: statementNotes.totalOf(equity, ask.currency) };
}

/** the sheets of the prior month and the prior year (null before the books began; left out, said, when one cannot be read) */
async function earlierSheets(handle, ask, chart) {
  const { req, entity, asOf } = ask;
  const earlier = {};
  const startLib = require('./books-start'),
    begin = await startLib.startOf(handle, entity, req.books),
    days = { month: reportPeriod.monthsBefore(asOf, 1), year: reportPeriod.yearBefore(asOf) };
  for (const [key, day1] of Object.entries(days)) earlier[key] = startLib.isBefore(day1, begin) ? null : await sheetAt(handle, ask, chart, day1).then((x) => Object.assign(x, { as_at: day1 })).catch(logger.orElse('Balance sheet: an earlier shopDay could not be read — its column is left out', null));
  return { earlier, days, begin, startLib };
}

/** the compare block's side: the earlier sheet's totals, or `before_books` for a day before the books began */
function sidesOf(ask, earlierSet) {
  const { req } = ask;
  const { startLib, begin } = earlierSet;
  const sides = (x, day) => (!x && startLib.isBefore(day, begin) ? { as_at: day, before_books: true } : x ? { as_at: x.as_at, total_assets_minor: x.bs.total_assets_minor, total_liabilities_minor: x.total_liabilities_minor, total_equity_minor: x.total_equity_minor, total_liab_equity_minor: x.bs.total_liabilities_minor, net_assets_minor: moneyOps.diffMinor(x.bs.total_assets_minor, x.total_liabilities_minor, ask.currency) } : null);
  return sides;
}

/** the three sides tagged with the earlier figures and the heads' groups, and the totals that must agree (groups_ok, net assets) */
function figuresOf(ask, now, earlierSet, chart) {
  const { req } = ask;
  const { earlier } = earlierSet;
  const headOf = chart.headOf;
  const liabilities = bsTagged(now.liabilities, earlier, headOf, ask.currency),
    equity = bsTagged(now.equity, earlier, headOf, ask.currency),
    assets = bsTagged(now.assets, earlier, headOf, ask.currency);
  const groups = { assets: ask.groupsOf(assets), liabilities: ask.groupsOf(liabilities), equity: ask.groupsOf(equity) };
  const sumOf = (list) => moneyOps.sumMinor(list, ask.currency, (item) => item.amount_minor);
  const groups_ok = sumOf(groups.assets) === now.bs.total_assets_minor && sumOf(groups.liabilities) === now.total_liabilities_minor && sumOf(groups.equity) === now.total_equity_minor;
  const net_assets_minor = moneyOps.diffMinor(now.bs.total_assets_minor, now.total_liabilities_minor, ask.currency);
  return { liabilities, equity, assets, groups, groups_ok, net_assets_minor };
}

/** the answer's figures: the sides, their totals, the compare block, the over-rule and the Schedule III shape */
function answerOf(ask, now, earlierSet, figures) {
  const { req } = ask;
  const { earlier, days } = earlierSet;
  const { liabilities, equity, assets, groups, groups_ok, net_assets_minor } = figures;
  const sides = sidesOf(ask, earlierSet);
  return {
    assets,
    liabilities,
    equity,
    total_liabilities_minor: now.total_liabilities_minor,
    total_equity_minor: now.total_equity_minor,
    total_assets_minor: now.bs.total_assets_minor,
    total_liab_equity_minor: now.bs.total_liabilities_minor,
    profit_to_date_minor: now.bs.profit_to_date_minor,
    net_assets_minor,
    groups,
    groups_ok,
    net_assets_ok: net_assets_minor === now.total_equity_minor /* two carried totals, compared: what the business owns less what it owes is what the owners hold */,
    compare: { month: sides(earlier.month, days.month), year: sides(earlier.year, days.year) },
    over_rule: reportPeriod.overRule(ask.currency) /* ASA 520: the one threshold a change is highlighted at */,
    balanced: now.bs.balanced,
    by_line: { assets: now.bs.assets, liabilities: now.bs.liabilities },
    schedule_iii: sched3(now.bs, Object.keys(B.packOf(req.books).sch3 || {}), ask.currency)
  };
}

/** the balance sheet as at the asked day, in one transaction: the chart, the sheet now, the earlier sheets, the figures */
async function readBalanceSheet(handle, ask) {
  const chart = await chartOf(handle, ask);
  const now = await sheetAt(handle, ask, chart, ask.asOf);
  const earlierSet = await earlierSheets(handle, ask, chart);
  return answerOf(ask, now, earlierSet, figuresOf(ask, now, earlierSet, chart));
}

module.exports = { readBalanceSheet };
