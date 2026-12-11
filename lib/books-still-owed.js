/**
 * lib/books-still-owed.js — FIG-GST-STILL-OWED: the ONE number a screen shows for "still to pay" of a tax month
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      gstStillToPay(handle, entity, shop, pack, month, dayText): the close's own figure (books-period gstStillOwed), else the whole tax balance as at the month's end (gstPayableAt, output less input credit after the pack's set-off) less the gst_payment entries posted since → minor units of the shop's currency
 * CALLED BY lib/books-todo-return-owed.js (the To do row "tax for <month> is still to pay")
 * FLOW      month → books-period gstStillOwed (closeSpan inside the try) → else gstPayableAt less the payments since → one number
 * CARD      16-finance/books-todo
 * SPEC      docs/specs/SPEC-FIGURES.md, FIG-GST-STILL-OWED (the To do row held its own copy of the fallback arithmetic; it moved here without a changed number)
 */
'use strict';
const Books = require('./books');
const Store = require('./books-store');
const moneyOps = require('./books-money-ops');

/** the still-to-pay of a month: the close's figure, else — when it cannot be read or throws — the balance at the month's end less the gst_payment entries posted since */
async function gstStillToPay(handle, entity, shop, pack, month, dayText) {
  const periods = require('./books-period');
  let still = null;
  try {
    still = await periods.gstStillOwed(handle, entity, shop, periods.closeSpan(shop, { fy: month.fy, period: month.period }, pack)); /* inside the try: a pack with no close of its own refuses here and the plain balance stands */
  } catch (err) {
    require('./logger').fellBack('books todo: the period the close names could not be read for the return line — the plain balance stands', err, 'debug');
  }
  if (still) return still.still_minor;
  const at = await periods.gstPayableAt(handle, entity, shop, month.end, null); /* the ONE reader of the balance: it takes the cash basis's unattributed GST off through books-return-tax-basis.pendingFor, the same door as the close (ACC-515) */
  if (at.why) require('./logger').fellBack('books todo: no still-to-pay figure for the month, the tax rules could not read it (shown as 0, never the plain balance): ' + at.why, null, 'warn'); /* ACC-515: a refusal is named in the log, never silent */
  const stood = at.payable_minor,
    currency = Books.curOf(shop),
    posted = (await Store.entries(handle, entity, Books.addDays(month.end, 1), dayText)).filter((entry) => entry.event_type === 'gst_payment');
  return moneyOps.diffMinor(stood, moneyOps.sumMinor(posted, currency, (entry) => Number(entry.total_minor || 0)), currency);
}
module.exports = { gstStillToPay };
