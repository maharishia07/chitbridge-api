/**
 * CARD 14-accounting/statements-tb-pandl-bs-party-statement
 * lib/books-pl-columns.js — P-14 (Journey 08): the P&L of a range split into the pack's own months or quarters, side by side.
 *
 * OWNER     cb-reports
 * OWNS      askOf (the whole GET /pl?by= ask: refusals, the read, the finish) · spansOf (the range cut at the pack's month / quarter ends) · readColumns (one P&L per span, through Books.profitAndLossMonths: ONE context, ONE lines read per year) · annotateLines (each line's columns_minor, aligned to the columns)
 *           lastSpans (requirements 14-16, 27 Dec: the last N whole months, quarters, half years or years, over as many financial years as they need; the change between them is lib/books-pl-compare's)
 * CALLED BY routes/books.js GET /pl?by=month|quarter|half|year [&count=&last=]
 * FLOW      from, to, by ──▶ spansOf (pack periodRange) ──▶ Books.profitAndLossMonths (the one P&L reader) ──▶ columns [{ from, to, income_minor, expense_minor, profit_minor }] ──▶ columns_minor on each line
 * RISK      money
 * ⭐ NOTHING IS ADDED HERE BUT TOTALS OF THE ENGINE'S OWN LINES: a column is the same Books.profitAndLoss a whole-range read makes; a line's head figure is the sum of its ledgers (moneyOps). tests/books-pl-columns.test.cjs holds that the columns add up to the whole range.
 */
'use strict';
const moneyOps = require('./books-money-ops');
const { yearBefore, stillRunning } = require('./books-report-period');
const { addDays, ymd: readDay } = require('./books-engines');

const PERIODS_IN = { month: 1, quarter: 3, half: 6, year: 12 }; /* how many of the pack's own periods one column holds */
const BY_KINDS = Object.keys(PERIODS_IN);
const MAX_COLUMNS = 13; /* a financial year of months, and the odd part month a custom range leaves */

/** the asked by: absent = null (no columns, today's answer unchanged). A word not in the list reads false, which means no columns here: the route schema enum answers INVALID_INPUT before it can get here (tests/books-pl-by-schema-1218.test.cjs) */
function byKindOf(asked) {
  if (asked === undefined || asked === '') return null;
  return BY_KINDS.includes(String(asked)) ? String(asked) : false;
}
/** the whole month, quarter, half or year that holds `day`, by the pack's own calendar (never a calendar assumption) */
function periodOfDay(packs, pack, day, by) {
  const year = packs.fiscalYearOf(day, pack),
    period = Number(packs.periodOf(day, pack));
  const width = PERIODS_IN[by],
    lastPeriod = Math.ceil(period / width) * width;
  const whole = readDay(packs.periodRange(year, lastPeriod, pack).end);
  const to = whole >= day ? whole : readDay(packs.periodRange(year, period, pack).end); /* a pack with fewer periods than asked: the month's own end */
  return { from: readDay(packs.periodRange(year, lastPeriod - width + 1, pack).start), to };
}
/** the last `count` periods ending with the one that holds `last`, oldest first; the one still running stops at `last` and says so (partial). every = 'year': that same period in each of the last `count` years (year on year) */
function lastSpans(packs, pack, { by, count, last, every, today }) {
  const spans = [];
  let within = last;
  for (let at = 0; at < count; at++) {
    const period = periodOfDay(packs, pack, within, by);
    const running = at === 0 && (period.to > last || stillRunning(period.to, today)); /* cut at the day asked, or on its own last day */
    spans.unshift(running ? { from: period.from, to: period.to > last ? last : period.to, partial: true } : period);
    within = every === 'year' ? yearBefore(period.from) : addDays(period.from, -1);
  }
  return spans;
}
/** the range cut into [{ from, to }]: a part month at either end stays a part (read from lines by the engine), every other span is a whole month or quarter */
function spansOf(packs, pack, from, to, by) {
  const spans = [];
  let start = from;
  while (start <= to && spans.length < MAX_COLUMNS) {
    const end = periodOfDay(packs, pack, start, by).to;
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
function askOf(Books, req, { from, to }, many) {
  const by = byKindOf(req.query.by);
  const packs = require('./books-engines').packs(), pack = Books.packOf(req.books);
  if (by && packs.fiscalYearOf(from, pack) !== packs.fiscalYearOf(to, pack)) return { refuse: { code: 'BY_ONE_YEAR', message: 'Month and quarter columns show one financial year at a time. Pick dates inside one year.' } };
  if (many) return many.refuse ? many : askLast(Books, req, many, by);
  const read = async (handle, entity) => (by ? readColumns(Books, packs, handle, entity, { pack, from, to, by }) : null);
  const finish = (answer, columns, flat, currency) => {
    if (!columns) return answer;
    annotateLines(answer.by_line.income, columns, 'income', flat, currency);
    annotateLines(answer.by_line.expense, columns, 'expense', flat, currency);
    return Object.assign(answer, { by, columns: columnsAnswerOf(columns) });
  };
  return { read, finish };
}

/** the same two steps for the last N periods (lib/books-pl-compare), which may cross financial years: each column stays inside one */
function askLast(Books, req, many, by) {
  const compare = require('./books-pl-compare');
  let booksFrom = null; /* the day the books begin, so a page can say it in place of empty columns */
  const read = async (handle, entity) => compare.readLast(Books, handle, entity, many.spans, (booksFrom = await require('./books-start').startOf(handle, entity, req.books)));
  const finish = (answer, columns, flat, currency) => {
    const totals = compare.finishLast(answer, columns, { annotateLines, flat, currency });
    return Object.assign(answer, { by, count: many.spans.length, books_from: booksFrom, columns: totals });
  };
  return { read, finish };
}

module.exports = { askOf, lastSpans, byKindOf, spansOf, readColumns, annotateLines, columnsAnswerOf, BY_KINDS, MAX_COLUMNS };
