'use strict';
/**
 * lib/books-cash-negative.js — THE DAY CASH ON HAND FIRST WENT BELOW ZERO (the To do row cash_below_zero; finding of laneFullShop, 5 Dec 2026).
 * OWNER     cb-finance
 * RISK      money (a read; nothing is posted or changed)
 * OWNS      belowZeroOf(opening_minor, lines) (the pure fold) · read(handle, entity, setting, pack, today) · addCashBelowZero(addRow, found)
 * CALLED BY lib/books-todo.js (readTodoFacts + todo)
 * CARD      16-finance/cash-position
 * TRIPS     2 (balancesAt, as the cash view reads its opening · one grouped SUM by day: ≤ 366 rows a year, never every line)
 * FLOW      the cash-role ledger's balance the day before the fiscal year (balancesAt + channelRows: the cash view's own opening) + that year's lines on the same ledger ──▶ day-end running balance ──▶ first day below zero + lowest
 * ⭐ CASH ON HAND ONLY (role cash): never a bank (an overdraft can be legit; books-cashflow-opening.overdraftWords says so) and never upi/card (settlement groups). Cash in a drawer cannot be negative: a negative day means a cash-in entry is missing.
 * ⭐ THE DAY'S CLOSING balance counts, not the order inside a day (the grain of the cashflow `lowest`). The last day's running balance IS cash-channels' drawer_minor today (the test holds it).
 * ⭐ A SUGGESTION: the row says what to check; nothing is posted. Pack-neutral: the role, not a code.
 */
const Books = require('./books');
const Engines = require('./books-engines');
const StoreSql = require('./books-store-sql');
const Periods = require('./books-period');
const { channelRows } = require('./cash-channels');
const { sumMinor, addMinor, diffMinor, signMinor } = require('./books-money-ops');

/**
 * belowZeroOf(opening_minor, lines, yearStart, currency) → { date, carried, balance_minor (that day's close), lowest_minor, lowest_date, closing_minor (the last day's balance = today's cash drawer) } | null — the FIRST day whose closing running balance is under zero.
 * lines (single currency; yearStart = the opening's day): [{ date 'YYYY-MM-DD', dr_minor, cr_minor }] on the cash ledger, any order (reversal pairs net out on their own).
 */
function belowZeroOf(opening_minor, lines, yearStart, currency) {
  const byDay = new Map();
  (lines || []).forEach((line) => byDay.set(line.date, addMinor(byDay.get(line.date) || 0, diffMinor(line.dr_minor, line.cr_minor, currency), currency)));
  let balance = Number(opening_minor || 0), first = null, lowest = null;
  /* already below zero when the year began: the first day is the year's first day ("since last year") */
  if (signMinor(balance) < 0 && yearStart) { first = { date: yearStart, balance_minor: balance, carried: true }; lowest = { minor: balance, date: yearStart }; }
  Array.from(byDay.keys()).sort().forEach((date) => {
    balance = addMinor(balance, byDay.get(date), currency);
    if (signMinor(balance) < 0 && !first) first = { date, balance_minor: balance };
    if (signMinor(balance) < 0 && (!lowest || signMinor(diffMinor(balance, lowest.minor, currency)) < 0)) lowest = { minor: balance, date };
  });
  return first ? { date: first.date, carried: !!first.carried, balance_minor: first.balance_minor, lowest_minor: lowest.minor, lowest_date: lowest.date, closing_minor: balance } : null;
}
/** the answer for this fiscal year up to `today` → belowZeroOf's object | null (no cash ledger, or never below zero) */
async function read(handle, entity, setting, pack, today) {
  const packsApi = Engines.packs(),
    yearStart = packsApi.fyRange(packsApi.fiscalYearOf(today, pack), pack).start;
  const lines = (await StoreSql.cashDaySums(handle, entity, yearStart, today)).map((row) => ({ date: row.day, dr_minor: Math.max(row.net_minor, 0), cr_minor: Math.max(-row.net_minor, 0) }));
  if (!lines.length) return null; /* no cash moved this year: nothing new to say (and the opening need not be read) */
  const input = await Books.asAtInput(handle, entity, Books.addDays(yearStart, -1)),
    before = Periods.balancesOf(Engines.ledger().balanceAsAt(input), input.pack); /* the cash view's own read (books-cashflow read) */
  const opening = sumMinor(channelRows(before.accounts, pack.currency, pack.chart.kinds).filter((row) => row.role === 'cash'), pack.currency, (row) => row.balance_minor);
  return belowZeroOf(opening, lines, yearStart, pack.currency);
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** the cash_below_zero row: the first day, in words, and the button to the Day book on that day. The figure rides in items (the page draws money in its unit) */
function addCashBelowZero(addRow, found) {
  if (!found) return;
  const dayWords = Number(found.date.slice(8, 10)) + ' ' + MONTHS[Number(found.date.slice(5, 7)) - 1] + ' ' + found.date.slice(0, 4);
  addRow(
    'cash_below_zero',
    1,
    'Cash on hand went below zero on ' + dayWords + ' — a cash-in entry may be missing (takings not recorded, or a top-up). Open the Day book on that day and add what is missing.',
    { label: 'Open the Day book', screen: 'daybook', call: 'GET /api/books/daybook?from=' + found.date + '&to=' + found.date },
    [{ date: found.date, since_last_year: found.carried, closing_minor: found.closing_minor, balance_minor: found.balance_minor, lowest_minor: found.lowest_minor, lowest_date: found.lowest_date }]
  );
}
module.exports = { belowZeroOf, read, addCashBelowZero };
