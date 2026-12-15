'use strict';
/**
 * lib/books-closed-state.js — a tax period that is closed (its set-off entry or nil close) says what was PAID for it and when (BAS-CLOSED-STATE-1): { closed, paid_minor, paid_on, still_to_pay_minor }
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
async function closedStateOf(deps, handle, entity, shop, query, period) {
  if (!period || period.state !== 'set_off') return null;
  const pack = books.packOf(shop, period.start), currency = books.curOf(shop);
  const span = deps.closeSpan(shop, Object.assign({}, query || {}, { period: period.period }), pack);
  const named = await deps.namedPayments(handle, entity, shop, pack, span, { legacy: false });
  if (!named || !named.ok) return { closed: true, paid_minor: null, paid_on: null, still_to_pay_minor: null };
  const maps = [named.output, named.rcm];
  const paid = maps.reduce((sum, map) => moneyOps.addMinor(sum, moneyOps.sumMinor(Object.keys(map), currency, (head) => map[head]), currency), 0);
  const still = await deps.gstStillOwed(handle, entity, shop, span);
  return { closed: true, paid_minor: paid, paid_on: named.lastDate || null, still_to_pay_minor: still ? still.still_minor : null };
}
module.exports = { closedStateOf };
