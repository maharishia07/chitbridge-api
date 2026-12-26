'use strict';
/**
 * lib/books-closed-state.js — a tax period that is closed (its set-off entry or nil close) says what was PAID for it and when (BAS-CLOSED-STATE-1): { closed, paid_minor, paid_on, still_to_pay_minor, still_payg_minor?, still_total_minor? }
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      closedStateOf(deps, handle, entity, shop, query, period) → the object, or null when the period is not closed by its own close (open, locked with its months, closed with its year).
 *           ACC-667: changed_since (the late entries since the newest close, books-period-taxed.changedSinceClose) and close_again (a month is open as an amendment).
 *           ACC-666: earlier_unpaid (what the period before still owes, which this period's still-to-pay holds: the balances are cumulative)
 * CALLED BY lib/books-period.taxReturn (GET /returns: the answer's `closed_state`); the web paints "Paid A$… on …" and no Close button from it
 * FLOW      the period's own close (books-period.closeSpan) ──▶ the payments NAMING it (namedPayments, the close's own reader) = paid_minor, the day of the last = paid_on ──▶ what is still to pay = gstStillOwed (carried for a closed period)
 * CARD      14-accounting/README
 * ⭐ No tax figure is worked out here: paid is the sum of the close's own named payments (per head), still-to-pay is the close's own figure. The boxes are read live and are not touched; the two differ by what was posted late, which is said.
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
  const state = { closed: true, paid_minor: paid, paid_on: named.lastDate || null, still_to_pay_minor: still ? still.still_minor : null };
  return Object.assign(state, stillByPart(pack, form, named, still, currency), await changedState(handle, entity, shop, pack, span), await earlierState(handle, entity, shop, pack, span, state.still_to_pay_minor, currency));
}
/** ACC-667: a closed period that was posted into afterwards says so, from the newest close on; close_again when a month of it is open as an amendment (the second close is books-period-again) */
async function changedState(handle, entity, shop, pack, span) {
  const again = require('./books-period-again'),
    base = 'gstclose:' + span.key,
    at = await again.lastClosedAt(handle, entity, base);
  if (!at) return {};
  const changed = await require('./books-period-taxed').changedSinceClose(handle, entity, pack, span, at),
    pending = await again.pendingAmendment(handle, entity, shop, span, base);
  return Object.assign(changed ? { changed_since: changed } : {}, pending ? { close_again: true } : {});
}
/** ACC-666: the tax still unpaid of the period before (closed by its own close), which is inside this period's figure; never more than this period still owes. Only tax: a withholding is not carried forward */
async function earlierState(handle, entity, shop, pack, span, stillMinor, currency) {
  if (moneyOps.signMinor(stillMinor || 0) !== 1) return {};
  const before = await periodBefore(handle, entity, pack, span.start);
  const carried = before && (await require('./books-still-owed').carriedClosed(handle, entity, shop, pack, before));
  if (!carried || moneyOps.signMinor(carried.still_minor || 0) !== 1) return {};
  const over = moneyOps.signMinor(moneyOps.diffMinor(carried.still_minor, stillMinor, currency)) === 1;
  return { earlier_unpaid: { minor: over ? stillMinor : carried.still_minor, to_label: before.label || before.period, to_date: before.end } };
}
/** the return period that ended just before this one starts, from the pack's table; null when the table does not reach it */
async function periodBefore(handle, entity, pack, start) {
  const cashReturn = require('./books-cashflow-return'),
    table = cashReturn.returnPeriodsAround(pack, start, await cashReturn.heldQuery(handle, entity, pack));
  if (!table.ok) return null;
  return table.periods.filter((item) => item.end < start).sort((first, second) => (first.end < second.end ? 1 : -1))[0] || null;
}
/** basowed-1224: a return that owes more than its tax (a BAS: the withholding beside the GST, the total its form carries) says what is still to pay in all and by part, through the ONE closed-period reader
 *  (books-still-owed closedStillOf); a form with no total, or a close whose figure could not be read, adds nothing */
function stillByPart(pack, form, named, still, currency) {
  const formDue = still ? require('./books-remit-heads').totalDueOfNamed(pack, form, named) : null;
  if (!formDue) return {};
  const owed = require('./books-still-owed').closedStillOf(still.still_minor, formDue, currency);
  return { still_payg_minor: owed.payg_minor, still_total_minor: owed.payable_minor };
}
module.exports = { closedStateOf };
