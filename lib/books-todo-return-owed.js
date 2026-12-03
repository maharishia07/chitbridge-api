/**
 * lib/books-todo-return-owed.js — the To do row "GST/VAT for <month> is still to pay" (kind gst_due), split out of books-todo.js (its size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      returnOwedLine(handle, entity, shop, pack, last, dayText) · addReturnOwed(addRow, owed)
 * CALLED BY lib/books-todo.js (readTodoFacts · todo)
 * FLOW      the last ended month → books-period gstStillOwed (the close's own balance) → the due day from books-cashflow-return.returnDueFor (the PACK's calendar) → one row in the pack's tax word
 * CARD      16-finance/books-todo
 * CW3-02 (walk 4 Dec): the row was India-only (a literal country test). It now runs for every shop that is not stated unregistered and whose pack has no BAS rows of its own
 * (AU's overdue / due-next rows, return-overdue.asksReturns, already say it): AE reads "VAT for November … due 28 Dec". The kind keeps its wire name gst_due.
 */
'use strict';
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthWord = (iso) => MONTH_NAMES[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(0, 4);
const dayWord = (iso) => Number(iso.slice(8, 10)) + ' ' + MONTH_NAMES[Number(iso.slice(5, 7)) - 1].slice(0, 3);

/** what the period still owes: the close's own figure, else the old read (the whole balance less the payments posted since the month ended) */
async function stillOwed(handle, entity, shop, pack, last, dayText) {
  const periods = require('./books-period');
  /* ACC-336: a closed month from the figures its entry carried less the payments named for it since; an open one from the close's calculation over the payments the period NAMES. No date rule here. */
  let still = null;
  try {
    still = await periods.gstStillOwed(handle, entity, shop, periods.closeSpan(shop, { fy: last.fy, period: last.period }, pack));
  } catch (err) {
    require('./logger').fellBack('books todo: the period the close names could not be read for the return line — the plain balance stands', err, 'debug');
  }
  if (still) return still.still_minor;
  /* the ONE net reader (gstPayableAt: output less input credit, the pack's set-off) — never output alone (review money-02 M10) */
  const stood = (await periods.gstPayableAt(handle, entity, shop, last.end, null)).payable_minor;
  const Books = require('./books'),
    moneyOps = require('./books-money-moneyOps'),
    currency = Books.curOf(shop),
    posted = (await require('./books-store').entries(handle, entity, Books.addDays(last.end, 1), dayText)).filter((x) => x.event_type === 'gst_payment'),
    paid = moneyOps.sumMinor(posted, currency, (x) => Number(x.total_minor || 0));
  return moneyOps.diffMinor(stood, paid, currency);
}

/** may this shop be asked? a month ended, the shop states a country, it did not say unregistered, and its pack's return has no rows of its own (BAS: the overdue and due-next rows) */
async function mayBeAsked(handle, entity, shop, pack, last) {
  if (!last || !shop || !shop.country) return false;
  if (require('./return-overdue').asksReturns(pack)) return false;
  return (await require('./books-period-state').registrationHeld(handle, entity)) !== 'unregistered';
}
/** the pack's own due day for the month (null when the pack cannot say yet: an AE shop with no stagger held) */
async function dueDayOf(handle, entity, pack, last) {
  const cashReturn = require('./books-cashflow-return');
  return cashReturn.returnDueFor(pack, last.end, await cashReturn.heldQuery(handle, entity, pack)).due_date || null;
}
/** what the books still owe on the last month that ended: null when nothing is owed or the shop may not be asked */
async function returnOwedLine(handle, entity, shop, pack, last, dayText) {
  if (!(await mayBeAsked(handle, entity, shop, pack, last))) return null;
  const owed = await stillOwed(handle, entity, shop, pack, last, dayText);
  if (!(owed > 0)) return null;
  const due = await dueDayOf(handle, entity, pack, last);
  const line = { fy: last.fy, period: last.period, month: last.end.slice(0, 7), due, overdue: !!due && due < dayText, owed_minor: owed };
  return Object.defineProperty(line, 'country', { value: shop.country, enumerable: false }); /* the row's words need the country; the wire item does not carry it (the contract lists its keys) */
}

/** what the books still owe in tax on the last ended month: one row, in the pack's tax word, with the due date when the pack knows it */
function addReturnOwed(addRow, owed) {
  if (!owed) return;
  const taxWord = require('./tax-shelf').taxWordOf(owed.country);
  addRow(
    'gst_due',
    1,
    taxWord + ' for ' + monthWord(owed.month + '-01') + ' is still to pay' + (owed.due ? ', due by ' + dayWord(owed.due) + (owed.overdue ? ' — that day has passed' : '') : '') + '. Close the month, then pay it.',
    { label: 'Close ' + taxWord, screen: 'gst', call: 'POST /api/books/gst/close' },
    [owed]
  );
}
module.exports = { returnOwedLine, addReturnOwed, monthWord, dayWord };
