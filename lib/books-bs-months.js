'use strict';
/**
 * @stage built
 * lib/books-bs-months.js — ACC-475: the balance sheet at every month end of a range, in ONE read of the books
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      sheetWith(handle, scope) → GET /bs's figures, with by_month when asked · monthsAsked(from, to) → the months, or the refusal's words · readByMonth(handle, scope) → { months, first, balanced, totals, rows, groups }
 * CALLED BY routes/books.js (GET /bs?by=month&from=YYYY-MM&to=YYYY-MM)
 * FLOW      one ledger context + one lines read (books-tb-series.seriesRead) → each month end through the SAME sheet as GET /bs (books-bs-read.sheetOf · figuresOf), so every month equals that day's read
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 * A month that is before the books, still to come, or could not be read has null figures, never 0.
 */
const BooksLib = require('./books');
const BsRead = require('./books-bs-read');
const tbSeries = require('./books-tb-series');
const moneyOps = require('./books-money-ops');
const logger = require('./logger');
const { addDays } = require('./books-engines');

const MOST_MONTHS = 13;
const SIDES = ['assets', 'liabilities', 'equity'];
const TOTALS = ['total_assets', 'total_liabilities', 'total_equity', 'total_liab_equity', 'net_assets'];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** the month after 'YYYY-MM' */
function nextMonth(month) {
  const year = Number(month.slice(0, 4)),
    number = Number(month.slice(5, 7));
  return number === 12 ? year + 1 + '-01' : year + '-' + String(number + 1).padStart(2, '0');
}

/** → { months } oldest first, or { wrong } in words */
function monthsAsked(from, to) {
  if (!MONTH.test(String(from)) || !MONTH.test(String(to))) return { wrong: 'Say the first and the last month, each as YYYY-MM.' };
  if (from > to) return { wrong: 'The first month is after the last one.' };
  const months = [String(from)];
  while (months[months.length - 1] < to && months.length <= MOST_MONTHS) months.push(nextMonth(months[months.length - 1]));
  return months.length > MOST_MONTHS ? { wrong: 'Ask for ' + MOST_MONTHS + ' months or fewer.' } : { months };
}

/** each month with the day its figures are read at: the month end, the shop's today for the running month; a month still to come or before the books is not read */
function planOf(months, shopDay, startLib, begin) {
  return months.map((month) => {
    const end = addDays(nextMonth(month) + '-01', -1),
      future = month + '-01' > shopDay,
      running = !future && end > shopDay;
    return { month, as_at: running ? shopDay : end, to_date: running, before_books: startLib.isBefore(end, begin), future };
  });
}

/** one day's sheet → the figures GET /bs answers for that day */
function monthFigures(scope, chart, balanceSheet) {
  const sheet = BsRead.sheetOf(scope, chart, balanceSheet);
  const figures = BsRead.figuresOf(scope, sheet, { earlier: {} }, chart);
  const totals = {
    total_assets: sheet.bs.total_assets_minor,
    total_liabilities: sheet.total_liabilities_minor,
    total_equity: sheet.total_equity_minor,
    total_liab_equity: sheet.bs.total_liabilities_minor,
    net_assets: figures.net_assets_minor
  };
  const balanced = sheet.bs.balanced && figures.groups_ok && BsRead.sameAs(figures.net_assets_minor, totals.total_equity, scope.currency);
  return { totals, balanced, sides: { assets: figures.assets, liabilities: figures.liabilities, equity: figures.equity } };
}

/** the change of the last month against the first month that has figures, and against the month before it; null when either end is not read */
function changesOf(minor, first, currency) {
  const last = minor[minor.length - 1];
  const against = (earlier) => (last === null || earlier === null || earlier === undefined ? null : moneyOps.diffMinor(last, earlier, currency));
  return { change_first_minor: against(first < 0 ? null : minor[first]), change_prev_minor: against(minor.length > 1 ? minor[minor.length - 2] : null) };
}

/** one row per side and ledger over all the months: nil in a month that was read and does not hold it, null in a month not read */
function rowsOf(read, first, currency) {
  const rows = new Map();
  read.forEach((month, at) => {
    if (!month) return;
    SIDES.forEach((side) =>
      month.sides[side].forEach((item) => {
        const key = side + '|' + (item.code || item.role);
        if (!rows.has(key)) rows.set(key, { side, code: item.code || null, name: item.name, role: item.role || null, group: item.group || null, net_of: item.net_of || null, minor: read.map((one) => (one ? 0 : null)) });
        rows.get(key).minor[at] = item.amount_minor;
      })
    );
  });
  return [...rows.values()].map((row) => Object.assign(row, changesOf(row.minor, first, currency)));
}

/** a head's figure in one month: its rows, all in the books' currency */
function headTotal(rows, at, currency) {
  const [bucket] = moneyOps.totalsByCurrency(rows, (row) => row.minor[at], () => currency).by_currency;
  return bucket ? bucket.minor : 0;
}

/** one side's heads over the months, each the sum of its rows */
function headsOf(rows, read, currency) {
  const heads = new Map();
  rows.forEach((row) => {
    const key = row.group ? row.group.code : '_';
    if (!heads.has(key)) heads.set(key, { code: row.group ? row.group.code : null, name: row.group ? row.group.name : null, members: [] });
    heads.get(key).members.push(row);
  });
  return [...heads.values()].map((head) => ({ code: head.code, name: head.name, minor: read.map((month, at) => (month ? headTotal(head.members, at, currency) : null)) }));
}

/** the months read → the answer: what was asked, the totals, the rows and the heads */
function answerOf(plan, read, currency) {
  const first = read.findIndex((month) => !!month);
  const rows = rowsOf(read, first, currency);
  const totals = {};
  TOTALS.forEach((name) => {
    const minor = read.map((month) => (month ? month.totals[name] : null));
    totals[name] = Object.assign({ minor }, changesOf(minor, first, currency));
  });
  const groups = {};
  SIDES.forEach((side) => (groups[side] = headsOf(rows.filter((row) => row.side === side), read, currency)));
  return {
    months: plan.map(({ month, as_at, to_date, before_books }) => ({ month, as_at, to_date, before_books })),
    first: first < 0 ? null : plan[first].month,
    balanced: read.map((month) => (month ? month.balanced : null)),
    totals,
    rows,
    groups
  };
}

/** the whole range: one context and one lines read for every month that has figures to read; a month that cannot be read is left null, and logged */
async function readByMonth(handle, scope) {
  const { req, entity, months, shopDay } = scope;
  const chart = await BsRead.chartOf(handle, scope),
    startLib = require('./books-start'),
    begin = await startLib.startOf(handle, entity, req.books),
    plan = planOf(months, shopDay, startLib, begin),
    days = plan.filter((month) => !month.before_books && !month.future).map((month) => month.as_at);
  const shared = await BooksLib.ledgerCtx(handle, entity),
    basis = BooksLib.entityBasisOf(req.books);
  const oneDay = (day, lines) =>
    BooksLib.balanceSheet(handle, entity, day, basis, shared, lines)
      .then((balanceSheet) => monthFigures(scope, chart, balanceSheet))
      .catch(logger.orElse('Balance sheet by month: a month could not be read — it shows no figures', null));
  const sheets = days.length ? await tbSeries.seriesRead(BooksLib, handle, entity, days, shared, oneDay) : [];
  const byDay = new Map(days.map((day, at) => [day, sheets[at]]));
  return answerOf(plan, plan.map((month) => (month.before_books || month.future ? null : byDay.get(month.as_at) || null)), scope.currency);
}

/** GET /bs: the sheet at its day as ever and, only when ?by=month is asked, one more key by_month; a range that cannot be read is refused in words before anything is read */
async function sheetWith(handle, scope) {
  const query = scope.req.query,
    asked = query.by === 'month' ? monthsAsked(query.from, query.to) : null;
  if (asked && asked.wrong) throw Object.assign(new Error(asked.wrong), { code: 'BOOKS_BAD_REQUEST', refused: true }); /* 400 in these words (lib/books-contract) */
  const sheet = await BsRead.readBalanceSheet(handle, scope);
  return asked ? Object.assign(sheet, { by_month: await readByMonth(handle, Object.assign({ months: asked.months }, scope)) }) : sheet;
}

module.exports = { sheetWith, MOST_MONTHS, monthsAsked, planOf, answerOf, readByMonth };
