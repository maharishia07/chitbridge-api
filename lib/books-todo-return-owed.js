/**
 * lib/books-todo-return-owed.js — the To do row "GST/VAT for <month> is still to pay" (kind gst_due), split out of books-todo.js (its size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      returnOwedLine(handle, entity, shop, pack, last, dayText) · addReturnOwed(addRow, owed) · closedUnpaidLine (a BAS-type pack: the periods closed and not paid)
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

/** what the period still owes: the ONE still-to-pay number (books-still-owed gstStillToPay: the close's own figure, else the balance less payments since); this row adds no arithmetic of its own */
async function stillOwed(handle, entity, shop, pack, last, dayText) {
  /* ACC-336: a closed month from the figures its entry carried less the payments named for it since; an open one from the close's calculation over the payments the period NAMES. No date rule here. */
  return require('./books-still-owed').gstStillToPay(handle, entity, shop, pack, last, dayText);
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
  if (shop && shop.country && require('./return-overdue').asksReturns(pack)) return closedUnpaidLine(handle, entity, shop, pack, dayText);
  if (!(await mayBeAsked(handle, entity, shop, pack, last))) return null;
  const owed = await stillOwed(handle, entity, shop, pack, last, dayText);
  if (owed !== null && !(owed > 0)) return null; /* HC-6: null is UNKNOWN (the tax rules refused) and stays a row; only a read 0 or less is nothing owed */
  const due = await dueDayOf(handle, entity, pack, last);
  const line = { fy: last.fy, period: last.period, month: last.end.slice(0, 7), due, overdue: !!due && due < dayText, owed_minor: owed };
  return Object.defineProperty(line, 'country', { value: shop.country, enumerable: false }); /* the row's words need the country; the wire item does not carry it (the contract lists its keys) */
}

/**
 * basowed-1224: a pack whose return is a read of the books (return-overdue.asksReturns, the same pack test that gives it the overdue and due-next rows) has no month row; its periods CLOSED and not yet paid
 * are named instead, from the ONE list (books-still-owed closedUnpaidToday over returnsStillToPay). A close is not a payment: the overdue row stops at the close, this row stays until the payment is recorded. null = none.
 */
async function closedUnpaidLine(handle, entity, shop, pack, dayText) {
  const returns = await require('./books-still-owed').closedUnpaidToday(handle, entity, shop, pack, dayText);
  return returns.length ? { returns, short: (pack.returns || {}).short || 'Return', currency: require('./books').curOf(shop) } : null;
}
/** the row of the periods closed and not paid: one is named with its due day, several are counted with the oldest due day (the copy budget: one short sentence, the button carries the action); the amounts ride the items (a cost-blind seat gets them null), never the sentence */
function addClosedUnpaid(addRow, owed) {
  const first = owed.returns[0],
    several = owed.returns.length > 1,
    dueWords = first.due_date ? ', ' + (several ? 'the oldest ' : '') + 'due by ' + dayWord(first.due_date) + (first.overdue ? ' — that day has passed' : '') : '';
  addRow(
    'gst_due',
    owed.returns.length,
    (several ? owed.returns.length + ' ' + owed.short + ' periods are' : owed.short + ' ' + first.label + ' is') + ' closed but not paid' + dueWords + '.',
    { label: 'Record payment', screen: 'gst', call: 'POST /api/books/gst/pay' },
    owed.returns.map((item) => ({ period: item.period, name: item.label, due: item.due_date, overdue: item.overdue, owed_minor: item.payable_minor, currency: owed.currency }))
  );
}

/** what the books still owe in tax on the last ended month: one row, in the pack's tax word, with the due date when the pack knows it */
function addReturnOwed(addRow, owed) {
  if (!owed) return;
  if (owed.returns) return addClosedUnpaid(addRow, owed);
  const taxWord = require('./tax-shelf').taxWordOf(owed.country);
  if (owed.owed_minor === null) return addRow('gst_due', 1, taxWord + ' for ' + monthWord(owed.month + '-01') + ' could not be worked out, so the amount to pay is not shown. Open the ' + taxWord + ' page to check it.', null, [owed]); /* HC-6: unknown is said, never 0 */
  addRow(
    'gst_due',
    1,
    taxWord + ' for ' + monthWord(owed.month + '-01') + ' is still to pay' + (owed.due ? ', due by ' + dayWord(owed.due) + (owed.overdue ? ' — that day has passed' : '') : '') + '. Close the month, then pay it.',
    { label: 'Close ' + taxWord, screen: 'gst', call: 'POST /api/books/gst/close' },
    [owed]
  );
}
module.exports = { returnOwedLine, addReturnOwed, monthWord, dayWord };
