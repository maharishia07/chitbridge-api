'use strict';
/**
 * lib/books-closed-state.js — a tax period that is closed (its set-off entry or nil close) says what was PAID for it and when (BAS-CLOSED-STATE-1): { closed, paid_minor, paid_on, still_to_pay_minor, still_payg_minor?, still_total_minor? }
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      closedStateOf(deps, handle, entity, shop, query, period) → the object, or null when the period is not closed by its own close (open, locked with its months, closed with its year)
 * CALLED BY lib/books-period.taxReturn (GET /returns: the answer's `closed_state`); the web paints "Paid A$… on …" and no Close button from it
 * FLOW      the period's own close (books-period.closeSpan) ──▶ the payments NAMING it (namedPayments, the close's own reader) = paid_minor, the day of the last = paid_on ──▶ what is still to pay = gstStillOwed (carried for a closed period)
 * CARD      14-accounting/README
 * ⭐ No figure is worked out here: paid is the sum of the close's own named payments (per head), still-to-pay is the close's own figure. The return's boxes are not touched: a closed period reads the figures it was closed with.
 */
const moneyOps = require('./books-money-ops');
const books = require('./books');
/** the period's closed state: { closed, paid_minor, paid_on, still_to_pay_minor } for a period closed by its own close, else null (see the header) */
async function closedStateOf(deps, handle, entity, shop, query, period, form) {
  if (!period || period.state !== 'set_off') return null;
  const pack = books.packOf(shop, period.start), currency = books.curOf(shop);
  const span = deps.closeSpan(shop, Object.assign({}, query || {}, { period: period.period }), pack);
  const named = await deps.namedPayments(handle, entity, shop, pack, span, { legacy: false });
  if (!named || !named.ok) return { closed: true, paid_minor: null, paid_on: null, still_to_pay_minor: null };
  const total = (map) => moneyOps.sumMinor(Object.keys(map), currency, (head) => map[head]);
  const paid = moneyOps.addMinor(total(named.output), total(named.rcm), currency);
  const still = await deps.gstStillOwed(handle, entity, shop, span);
  return Object.assign({ closed: true, paid_minor: paid, paid_on: named.lastDate || null, still_to_pay_minor: still ? still.still_minor : null }, stillByPart(pack, form, named, still, currency));
}
/** basowed-1224: a return that owes more than its tax (a BAS: the withholding beside the GST, its form's total_payable_minor) says what is still to pay in all and by part, through the ONE closed-period reader
 *  (books-still-owed closedStillOf); a form with no total, or a close whose figure could not be read, adds nothing */
function stillByPart(pack, form, named, still, currency) {
  if (!still || !form || typeof form.total_payable_minor !== 'number') return {};
  const owed = require('./books-still-owed').closedStillOf(still.still_minor, require('./books-remit-heads').dueOfNamed(pack, form, named), currency);
  return { still_payg_minor: owed.payg_minor, still_total_minor: owed.payable_minor };
}
module.exports = { closedStateOf };
