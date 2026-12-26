'use strict';
/**
 * lib/books-bs-shape.js — THE SHAPES OF THE P&L AND BALANCE SHEET ANSWERS (moved out of routes/books.js, read1129routes)
 * OWNER     cb-accounting
 * RISK      money-adjacent: regroups the engine's own lines and sums them through books-money-ops; no figure is made up here
 * FLOW      the engine's Schedule III lines -> flat rows · sideOf one side's heads with totals · sched3 both sides and whether they balance · bsTagged each ledger with its earlier days
 * OWNS      flat · taggedFlat · sideOf · sched3 · bsTagged · movedOf
 * CALLED BY routes/books.js (GET /pl, GET /bs) · tests/route-modules-1129.test.cjs
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 */
const moneyOps = require('./books-money-ops');

/** Schedule III lines → the flat ledger rows a screen lists ({ code, name, amount_minor, line }) */
function flat(lines) {
  const out = [];
  (lines || []).forEach((item) =>
    (item.accounts || []).forEach((account) => out.push({ code: account.code, name: account.name, amount_minor: account.amount_minor, line: item.label, role: account.role }))
  );
  return out;
}
/**
 * ⭐ THE ONE TAGGING of the P&L's rows for the gross profit (BIZ-new-4, 16 Dec): flat rows + `sales` / `cost` flags read from the shop's Sales and cost-of-sales ledger codes (books-store-sql.ledgerClassCodes, the SQL readers' own two predicates).
 * The engine's rows carry a code and no group, and a moved-in ledger has no role, so grossOf (books-report-period) needs the flags: GET /pl and the Overview (books-mis.plBlock) both read the P&L gross profit through this.
 */
function taggedFlat(lines, classCodes) {
  const codes = classCodes || { sales: new Set(), cost: new Set() };
  return flat(lines).map((row) => Object.assign(row, { sales: codes.sales.has(String(row.code)), cost: codes.cost.has(String(row.code)) }));
}
/**
 * The engine's Schedule III lines → one side as the statement prints it: heads in the pack's order, each with its ledgers and a head total.
 * ⭐ Only a regrouping of what CBLedger.balanceSheet returned — no figure is computed here beyond adding up the engine's own lines.
 * The year's profit so far (the engine's code-less 'profit_to_date' line) is named "Net profit" / "Net loss", sign kept.
 */
function sideOf(lines, order, currency) {
  const rank = (slot) => {
    const position = order.indexOf(slot);
    return position < 0 ? order.length : position;
  };
  const heads = (lines || [])
    .map((item, index) => ({ entry: item, at: index }))
    .sort((first, second) => rank(first.entry.line) - rank(second.entry.line) || first.at - second.at)
    .map(({ entry: ledgerLine }) => ({
      line: ledgerLine.line,
      label: ledgerLine.label,
      total_minor: ledgerLine.amount_minor,
      ledgers: (ledgerLine.accounts || []).map((item) =>
        item.role === 'profit_to_date'
          ? { code: null, name: item.amount_minor < 0 ? 'Net loss' : 'Net profit', amount_minor: item.amount_minor, role: 'profit_to_date' }
          : { code: item.code, name: item.name, amount_minor: item.amount_minor }
      )
    }));
  return { heads, total_minor: moneyOps.sumMinor(heads, currency, (item) => item.total_minor) };
}
function sched3(balanceSheet, order, currency) {
  const equity = sideOf(balanceSheet.liabilities, order, currency),
    assets = sideOf(balanceSheet.assets, order, currency),
    diff = moneyOps.diffMinor(assets.total_minor, equity.total_minor, currency);
  return { equity_and_liabilities: equity, assets: assets, balanced: diff === 0, difference_minor: diff };
}
/** how a figure moved from an earlier day: the change, the percent and the highlight. No percent where the two figures stand on opposite sides of nil (changeOf already gives none from nil) */
function movedOf(now, was, currency) {
  const reportPeriod = require('../lib/books-report-period');
  const crossed = Math.sign(now) * Math.sign(was) < 0;
  return { change_minor: moneyOps.diffMinor(now, was, currency), change_bp: crossed ? null : reportPeriod.changeOf(now, was, currency), change_over: reportPeriod.overThreshold(now, was, currency) };
}
const keyOf = (row) => row.code || row.role;
/** the ledgers that stood on this side on an earlier day and are not on it today, listed with nil: every earlier column then holds what that day's sheet held (nil today, or gone to the other side) */
function goneFrom(list, earlier, side) {
  const seen = new Set(list.map(keyOf)),
    gone = [];
  for (const sheet of [earlier.month, earlier.year])
    for (const row of (sheet && sheet[side]) || []) {
      /* blank zero: a row with no figure holds nothing that day, so it is not listed (as before) */
      if (seen.has(keyOf(row)) || moneyOps.isZeroMinor(row.amount_minor, { blank: 'zero' })) continue;
      seen.add(keyOf(row));
      gone.push(Object.assign({}, row, { amount_minor: 0 }));
    }
  return gone;
}
const SIDES = ['assets', 'liabilities', 'equity'];
/** does the ledger stand on another side too, today or on that day? then neither of its two rows has a percent: the balance moved across, nothing was paid off */
const onOtherSide = (sheets, side, key) => SIDES.some((other) => other !== side && sheets.some((sheet) => (sheet[other] || []).some((row) => keyOf(row) === key)));
/** GET /bs: each ledger of one side (assets · liabilities · equity) of today's sheet `now` with its figure ON THAT SIDE at each earlier day, by code (not there that day reads 0, a day that could not be read says null), and its heading */
function bsTagged(now, earlier, headOf, currency, side) {
  /* leader-compare #2: a change only against a day that held figures: a year before the books began draws no Last year column, never a column of nils */
  const held = (sheet) => !!sheet && !!(sheet.bs.total_assets_minor || sheet.total_liabilities_minor || sheet.total_equity_minor);
  const against = (item, key, figure) => {
    const moved = movedOf(item.amount_minor, figure, currency);
    return onOtherSide([now, earlier[key]], side, keyOf(item)) ? Object.assign(moved, { change_bp: null }) : moved;
  };
  return now[side].concat(goneFrom(now[side], earlier, side)).map((item) => {
    const heldThen = (key) => {
      const sheet = earlier[key];
      if (!sheet) return null;
      const hit = (sheet[side] || []).find((row) => keyOf(row) === keyOf(item));
      return hit ? hit.amount_minor : 0;
    };
    const year = held(earlier.year) ? against(item, 'year', heldThen('year')) : {};
    const month = held(earlier.month) ? against(item, 'month', heldThen('month')) : null;
    const monthKeys = month ? { month_change_minor: month.change_minor, month_change_bp: month.change_bp, month_change_over: month.change_over } : {};
    return Object.assign({}, item, { prior_month_minor: heldThen('month'), prior_year_minor: heldThen('year'), group: item.code ? headOf(item.code) : null }, year, monthKeys);
  });
}

module.exports = { flat, taggedFlat, sideOf, sched3, bsTagged, movedOf };
