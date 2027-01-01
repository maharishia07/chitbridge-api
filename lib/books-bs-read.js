'use strict';
/**
 * @stage tested
 * lib/books-bs-read.js — GET /api/books/bs in steps: the chart's natures and notes, the sheet at a day, the earlier months and years beside it, the heads, the totals
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      readBalanceSheet(handle, scope) → the balance sheet figures for the as-at day, with the prior month and year beside them · each step as one small function
 * CALLED BY routes/books.js (GET /bs)
 * FLOW      chartOf → sheetAt (now) → earlierSheets (month, year) → bsTagged per side → scope.groupsOf → totals → { assets, liabilities, equity, groups, compare, schedule_iii }
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * Lifted out of routes/books.js verbatim (the statements, their order and their text are unchanged); the route keeps the gates, the as-at day and the answer's keys. `scope` = { req, entity, currency, asOf, groupsOf }.
 */
const BooksLib = require('./books');
const Store = require('./books-store');
const statementNotes = require('./books-statement-notes');
const moneyOps = require('./books-money-ops');
const logger = require('./logger');
const reportPeriod = require('./books-report-period');
const { flat, bsTagged, movedOf, sched3 } = require('./books-bs-shape');
const { wagesOwedKey, wagesOwedOf } = require('./wages-owed'); /* PPL-54: what is still owed for pay, picked by role from these liabilities */

/** the chart's natures (equity from liabilities), the pack's netting notes and the heading a ledger sits under */
async function chartOf(handle, scope) {
  const { req, entity } = scope;
  const chart = await Store.accounts(handle, entity),
    nature = new Map(chart.map((item) => [String(item.code), item.nature])),
    byCode = new Map(chart.map((item) => [String(item.code), item])),
    notes = statementNotes.netOfByRole((BooksLib.packOf(req.books).presentation || {}).taxNetting, chart);
  /* the heading a ledger sits under: the pack's own top group of the chart (never a word of ours) */
  const headOf = (code) => {
    let item = byCode.get(String(code));
    while (item && item.parent_code && byCode.get(String(item.parent_code))) item = byCode.get(String(item.parent_code));
    return item && item.code ? { code: String(item.code), name: item.name } : null;
  };
  return { nature, notes, headOf, accounts: chart };
}

/** the balance sheet read at one day */
async function sheetAt(handle, scope, chart, day0) {
  const { req, entity } = scope;
  const bs = await BooksLib.balanceSheet(handle, entity, day0, BooksLib.entityBasisOf(req.books)); /* undefined until the entity-type decision is taken → Schedule III */
  return sheetOf(scope, chart, bs);
}

/** the engine's sheet → its liabilities split from equity by the chart's nature, the netting notes laid on, the totals */
function sheetOf(scope, chart, bs) {
  const { nature, notes } = chart;
    const left = flat(bs.liabilities),
      liabilities = statementNotes.withNetOf(left.filter((item) => item.code && nature.get(String(item.code)) !== 'equity'), notes),
      equity = left.filter((item) => !item.code || nature.get(String(item.code)) === 'equity');
    return { bs, assets: statementNotes.withNetOf(flat(bs.assets), notes), liabilities, equity, total_liabilities_minor: statementNotes.totalOf(liabilities, scope.currency), total_equity_minor: statementNotes.totalOf(equity, scope.currency) };
}

/** the sheets of the prior month and the prior year (null before the books began; left out, said, when one cannot be read) */
async function earlierSheets(handle, scope, chart) {
  const { req, entity, asOf } = scope;
  const earlier = {};
  const startLib = require('./books-start'),
    begin = await startLib.startOf(handle, entity, req.books),
    days = { month: reportPeriod.monthsBefore(asOf, 1), year: reportPeriod.yearBefore(asOf) };
  for (const [key, day1] of Object.entries(days)) earlier[key] = startLib.isBefore(day1, begin) ? null : await sheetAt(handle, scope, chart, day1).then((x) => Object.assign(x, { as_at: day1 })).catch(logger.orElse('Balance sheet: an earlier shopDay could not be read — its column is left out', null));
  return { earlier, days, begin, startLib };
}

/** the compare block's side: the earlier sheet's totals, or `before_books` for a day before the books began */
function sidesOf(scope, earlierSet) {
  const { req } = scope;
  const { startLib, begin } = earlierSet;
  const sides = (x, day) => (!x && startLib.isBefore(day, begin) ? { as_at: day, before_books: true } : x ? { as_at: x.as_at, total_assets_minor: x.bs.total_assets_minor, total_liabilities_minor: x.total_liabilities_minor, total_equity_minor: x.total_equity_minor, total_liab_equity_minor: x.bs.total_liabilities_minor, net_assets_minor: moneyOps.diffMinor(x.bs.total_assets_minor, x.total_liabilities_minor, scope.currency) } : null);
  return sides;
}

/** two figures equal, the difference taken through the books' money door in the book's currency (the sum of the groups against a carried total) */
const sameAs = (first, second, currency) => moneyOps.isZeroMinor(moneyOps.diffMinor(first, second, currency));
/** the three sides tagged with the earlier figures and the heads' groups, and the totals that must agree (groups_ok, net assets) */
function figuresOf(scope, now, earlierSet, chart) {
  const { req } = scope;
  const { earlier } = earlierSet;
  const headOf = chart.headOf;
  const [liabilities, equity, assets] = ['liabilities', 'equity', 'assets'].map((side) => bsTagged(now, earlier, headOf, scope.currency, side));
  const groups = { assets: scope.groupsOf(assets), liabilities: scope.groupsOf(liabilities), equity: scope.groupsOf(equity) };
  const sumOf = (list) => moneyOps.sumMinor(list, scope.currency, (item) => item.amount_minor);
  const groups_ok = sameAs(sumOf(groups.assets), now.bs.total_assets_minor, scope.currency) && sameAs(sumOf(groups.liabilities), now.total_liabilities_minor, scope.currency) && sameAs(sumOf(groups.equity), now.total_equity_minor, scope.currency);
  const net_assets_minor = moneyOps.diffMinor(now.bs.total_assets_minor, now.total_liabilities_minor, scope.currency);
  return { liabilities, equity, assets, groups, groups_ok, net_assets_minor };
}

/** an earlier side with how each total moved since (total_assets_change_minor · _bp …, net_assets_change_…); a day before the books, or one not read, is left as it is */
function movedTotals(now, side, currency) {
  if (!side || side.before_books) return side;
  const today = {
    total_assets: now.bs.total_assets_minor,
    total_liabilities: now.total_liabilities_minor,
    total_equity: now.total_equity_minor,
    total_liab_equity: now.bs.total_liabilities_minor,
    net_assets: moneyOps.diffMinor(now.bs.total_assets_minor, now.total_liabilities_minor, currency)
  };
  const moved = {};
  for (const [name, figure] of Object.entries(today)) {
    const change = movedOf(figure, side[name + '_minor'], currency);
    Object.assign(moved, { [name + '_change_minor']: change.change_minor, [name + '_change_bp']: change.change_bp });
  }
  return Object.assign({}, side, moved);
}

/** the answer's figures: the sides, their totals, the compare block, the over-rule and the Schedule III shape */
function answerOf(scope, now, earlierSet, figures, chart) {
  const { req } = scope;
  const { earlier, days } = earlierSet;
  const { liabilities, equity, assets, groups, groups_ok, net_assets_minor } = figures;
  const sides = sidesOf(scope, earlierSet);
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
    net_assets_ok: sameAs(net_assets_minor, now.total_equity_minor, scope.currency) /* two carried totals, compared: what the business owns less what it owes is what the owners hold */,
    compare: { month: movedTotals(now, sides(earlier.month, days.month), scope.currency), year: movedTotals(now, sides(earlier.year, days.year), scope.currency) },
    over_rule: reportPeriod.overRule(scope.currency) /* ASA 520: the one threshold a change is highlighted at */,
    balanced: now.bs.balanced,
    by_line: { assets: now.bs.assets, liabilities: now.bs.liabilities },
    ...wagesOwedKey(chart.accounts, liabilities, BooksLib.packOf(scope.req.books)) /* PPL-54: wages, super and PAYG still owed, by role; the key is left out when the chart has no payroll ledger */,
    schedule_iii: sched3(now.bs, Object.keys(BooksLib.packOf(req.books).sch3 || {}), scope.currency)
  };
}

/** the balance sheet as at the asked day, in one transaction: the chart, the sheet now, the earlier sheets, the figures */
async function readBalanceSheet(handle, scope) {
  const chart = await chartOf(handle, scope);
  const now = await sheetAt(handle, scope, chart, scope.asOf);
  const earlierSet = await earlierSheets(handle, scope, chart);
  const answer = answerOf(scope, now, earlierSet, figuresOf(scope, now, earlierSet, chart), chart);
  const waiting = await require('./books-credit-waits').waitingWordsAt(handle, scope.entity, scope.req.books, BooksLib.packOf(scope.req.books), scope.asOf, scope.currency); /* why the sheet's tax line and the return differ, in the return page's own words */
  return Object.assign(answer, waiting ? { tax_waiting: waiting } : {}, await superDueKey(handle, scope, answer.wages_owed));
}

/** B36: the date the super still owed must reach the fund, beside `wages_owed` (the engine's due date, dated over the pay runs; no key when nothing is owed or the shop's pack holds no pay rows) */
function superDueKey(handle, scope, owed) {
  const ctx = { payroll: BooksLib.packOf(scope.req.books).payroll, owedMinor: owed ? owed.super_payable_minor : 0, asOf: scope.asOf, currency: scope.currency };
  return require('./super-due').superDueOf(handle, scope.entity, ctx);
}

/** PPL-54 part 2: what is owed for pay AT ONE DAY (a bank line dated last week is judged at its own date): the SAME chartOf, sheetAt and wagesOwedOf that GET /bs answers with, so the figure paid against and the figure shown are one; null when the chart has no payroll ledger */
async function owedAt(handle, entity, settings, currency, day) {
  const scope = { req: { books: settings }, entity, currency };
  const chart = await chartOf(handle, scope);
  const sheet = await sheetAt(handle, scope, chart, day);
  return wagesOwedOf(chart.accounts, sheet.liabilities, BooksLib.packOf(settings));
}

module.exports = { owedAt, readBalanceSheet, chartOf, sheetOf, figuresOf, sameAs };
