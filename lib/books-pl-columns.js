/**
 * CARD 14-accounting/statements-tb-pandl-bs-party-statement
 * lib/books-pl-columns.js — P-14 (Journey 08): the P&L of a range split into the pack's own months or quarters, side by side.
 *
 * OWNER     cb-reports
 * OWNS      askOf (the whole GET /pl?by= ask: refusals, the read, the finish) · spansOf (the range cut at the pack's month / quarter ends) · readColumns (one P&L per span, through Books.profitAndLossMonths: ONE context, ONE lines read per year) · annotateLines (each line's columns_minor, aligned to the columns)
 * CALLED BY routes/books.js GET /pl?by=month|quarter
 * FLOW      from, to, by ──▶ spansOf (pack periodRange) ──▶ Books.profitAndLossMonths (the one P&L reader) ──▶ columns [{ from, to, income_minor, expense_minor, profit_minor }] ──▶ columns_minor on each line
 * RISK      money
 * ⭐ NOTHING IS ADDED HERE BUT TOTALS OF THE ENGINE'S OWN LINES: a column is the same Books.profitAndLoss a whole-range read makes; a line's head figure is the sum of its ledgers (moneyOps). tests/books-pl-columns.test.cjs holds that the columns add up to the whole range.
 */
'use strict';
const moneyOps = require('./books-money-ops');
const { addDays, ymd: readDay } = require('./books-engines');

const BY_KINDS = ['month', 'quarter'];
const MONTHS_PER_QUARTER = 3;
const MAX_COLUMNS = 13; /* a financial year of months, and the odd part month a custom range leaves */

/** the asked by: absent = null (no columns, today's answer unchanged). A word not in the list reads false, which means no columns here: the route schema enum answers INVALID_INPUT before it can get here (tests/books-pl-by-schema-1218.test.cjs) */
function byKindOf(asked) {
  if (asked === undefined || asked === '') return null;
  return BY_KINDS.includes(String(asked)) ? String(asked) : false;
}
/** the last day of the month or quarter that holds `day`, by the pack's own calendar (never a calendar assumption) */
function periodEndOf(packs, pack, day, by) {
  const year = packs.fiscalYearOf(day, pack),
    period = Number(packs.periodOf(day, pack));
  const lastPeriod = by === 'quarter' ? Math.ceil(period / MONTHS_PER_QUARTER) * MONTHS_PER_QUARTER : period;
  const end = readDay(packs.periodRange(year, lastPeriod, pack).end);
  return end >= day ? end : readDay(packs.periodRange(year, period, pack).end); /* a pack with fewer periods than the quarter reaches: the month's own end */
}
/** the range cut into [{ from, to }]: a part month at either end stays a part (read from lines by the engine), every other span is a whole month or quarter */
function spansOf(packs, pack, from, to, by) {
  const spans = [];
  let start = from;
  while (start <= to && spans.length < MAX_COLUMNS) {
    const end = periodEndOf(packs, pack, start, by);
    spans.push({ from: start, to: end < to ? end : to });
    start = addDays(end, 1);
  }
  return spans;
}
/** the columns of the range: one P&L per span through the books' one multi-month reader, each as the minor-unit totals the page paints (the whole P&L of a column keeps its lines for annotateLines) */
async function readColumns(Books, packs, handle, entity, { pack, from, to, by }) {
  const spans = spansOf(packs, pack, from, to, by);
  const reads = await Books.profitAndLossMonths(handle, entity, spans);
  return spans.map((span, at) => ({ from: span.from, to: span.to, income_minor: reads[at].total_income_minor, expense_minor: reads[at].total_expenses_minor, profit_minor: reads[at].profit_minor, read: reads[at] }));
}
/** a column's figure by account code, from the engine's own flattened lines (income or expense) */
function figuresByCode(lines) {
  const byCode = new Map();
  (lines || []).forEach((line) => line.code && byCode.set(String(line.code), Number(line.amount_minor || 0)));
  return byCode;
}
/** put columns_minor (one figure per column, 0 where a column holds none) on every ledger of by_line and, summed from them, on its head */
function annotateLines(byLine, columns, side, flat, currency) {
  const figures = columns.map((column) => figuresByCode(flat(side === 'income' ? column.read.income : column.read.expenses)));
  (byLine || []).forEach((head) => {
    (head.accounts || []).forEach((account) => (account.columns_minor = figures.map((byCode) => byCode.get(String(account.code)) || 0)));
    head.columns_minor = columns.map((column, at) => moneyOps.sumMinor(head.accounts || [], currency, (account) => account.columns_minor[at]));
  });
}
/** the answer's columns key: the spans and their totals, without the engine reads */
const columnsAnswerOf = (columns) => columns.map(({ from, to, income_minor, expense_minor, profit_minor }) => ({ from, to, income_minor, expense_minor, profit_minor }));

/**
 * the whole ask of GET /pl?by= in one place (the route holds one line): { refuse: { code, message } } when the word or the range cannot be answered, else
 * { read(handle, entity) → columns or null, finish(answer, columns, flat, currency) → the answer with by + columns + every line's columns_minor }
 */
function askOf(Books, req, { from, to }) {
  const by = byKindOf(req.query.by);
  const packs = require('./books-engines').packs(), pack = Books.packOf(req.books);
  if (by && packs.fiscalYearOf(from, pack) !== packs.fiscalYearOf(to, pack)) return { refuse: { code: 'BY_ONE_YEAR', message: 'Month and quarter columns show one financial year at a time. Pick dates inside one year.' } };
  const read = async (handle, entity) => (by ? readColumns(Books, packs, handle, entity, { pack, from, to, by }) : null);
  const finish = (answer, columns, flat, currency) => {
    if (!columns) return answer;
    annotateLines(answer.by_line.income, columns, 'income', flat, currency);
    annotateLines(answer.by_line.expense, columns, 'expense', flat, currency);
    return Object.assign(answer, { by, columns: columnsAnswerOf(columns) });
  };
  return { read, finish };
}

module.exports = { askOf, byKindOf, spansOf, readColumns, annotateLines, columnsAnswerOf, BY_KINDS, MAX_COLUMNS };
