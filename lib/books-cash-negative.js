'use strict';
/**
 * lib/books-cash-negative.js — THE DAY CASH ON HAND FIRST WENT BELOW ZERO (the To do row cash_below_zero; finding of laneFullShop, 5 Dec 2026).
 * OWNER     cb-finance
 * RISK      money (a read; nothing is posted or changed)
 * OWNS      belowZeroOf(opening_minor, lines) (the pure fold) · read(handle, entity, setting, pack, today) · addRow(addRow, found, currency)
 * CALLED BY lib/books-todo.js (readTodoFacts + todo)
 * CARD      16-finance/cash-position
 * FLOW      the cash-role ledger's balance the day before the fiscal year (balancesAt + channelRows: the cash view's own opening) + that year's lines on the same ledger ──▶ day-end running balance ──▶ first day below zero + lowest
 * ⭐ CASH ON HAND ONLY (role cash): never a bank (an overdraft can be legit; books-cashflow-opening.overdraftWords says so) and never upi/card (settlement groups). Cash in a drawer cannot be negative: a negative day means a cash-in entry is missing.
 * ⭐ THE DAY'S CLOSING balance counts, not the order inside a day (the grain of the cashflow `lowest`). The last day's running balance IS cash-channels' drawer_minor today (the test holds it).
 * ⭐ A SUGGESTION: the row says what to check; nothing is posted. Pack-neutral: the role, not a code.
 */
const Books = require('./books');
const Engines = require('./books-engines');
const Store = require('./books-store');
const Periods = require('./books-period');
const { channelRows } = require('./cash-channels');

/**
 * belowZeroOf(opening_minor, lines) → { date, carried, balance_minor (that day's close), lowest_minor, lowest_date, closing_minor (the last day's balance = today's cash drawer) } | null — the FIRST day whose closing running balance is under zero.
 * lines (single currency; yearStart = the opening's day): [{ date 'YYYY-MM-DD', dr_minor, cr_minor }] on the cash ledger, any order (reversal pairs net out on their own).
 */
function belowZeroOf(opening_minor, lines, yearStart) {
  const byDay = new Map();
  (lines || []).forEach((line) => byDay.set(line.date, (byDay.get(line.date) || 0) + Number(line.dr_minor || 0) - Number(line.cr_minor || 0)));
  let balance = Number(opening_minor || 0), first = null, lowest = null;
  /* already below zero when the year began: the first day is the year's first day ("since last year") */
  if (balance < 0 && yearStart) { first = { date: yearStart, balance_minor: balance, carried: true }; lowest = { minor: balance, date: yearStart }; }
  Array.from(byDay.keys()).sort().forEach((date) => {
    balance += byDay.get(date);
    if (balance < 0 && !first) first = { date, balance_minor: balance };
    if (balance < 0 && (!lowest || balance < lowest.minor)) lowest = { minor: balance, date };
  });
  return first ? { date: first.date, carried: !!first.carried, balance_minor: first.balance_minor, lowest_minor: lowest.minor, lowest_date: lowest.date, closing_minor: balance } : null;
}
/** the cash-role ledger's codes in this shop's chart (one role, perhaps several accounts) */
async function cashCodes(handle, entity) {
  return (await Store.accounts(handle, entity)).filter((account) => account.role === 'cash').map((account) => account.code);
}
/** the answer for this fiscal year up to `today` → belowZeroOf's object | null (no cash ledger, or never below zero) */
async function read(handle, entity, setting, pack, today) {
  const codes = await cashCodes(handle, entity);
  if (!codes.length) return null;
  const packsApi = Engines.packs(),
    yearStart = packsApi.fyRange(packsApi.fiscalYearOf(today, pack), pack).start;
  const before = await Periods.balancesAt(handle, entity, Books.addDays(yearStart, -1));
  const opening = channelRows(before.accounts, pack.currency).filter((row) => row.role === 'cash').reduce((sum, row) => sum + Number(row.balance_minor), 0);
  const lines = (await Store.ledgerLines(handle, entity, yearStart, today)).filter((line) => codes.indexOf(line.code) >= 0).map((line) => ({ date: Engines.ymd(line.posting_date), dr_minor: line.dr_minor, cr_minor: line.cr_minor }));
  return belowZeroOf(opening, lines, yearStart);
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** the cash_below_zero row: the first day, in words, and the button to the Day book on that day. The figure rides in items (the page draws money in its unit) */
function addRow(addTodoRow, found) {
  if (!found) return;
  const dayWords = Number(found.date.slice(8, 10)) + ' ' + MONTHS[Number(found.date.slice(5, 7)) - 1] + ' ' + found.date.slice(0, 4);
  addTodoRow(
    'cash_below_zero',
    1,
    'Cash on hand went below zero on ' + dayWords + ' — a cash-in entry may be missing (takings not recorded, or a top-up). Open the Day book on that day and add what is missing.',
    { label: 'Open the Day book', screen: 'daybook', call: 'GET /api/books/daybook?from=' + found.date + '&to=' + found.date },
    [{ date: found.date, since_last_year: found.carried, closing_minor: found.closing_minor, balance_minor: found.balance_minor, lowest_minor: found.lowest_minor, lowest_date: found.lowest_date }]
  );
}
module.exports = { belowZeroOf, read, addRow };
