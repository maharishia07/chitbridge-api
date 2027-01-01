'use strict';
/**
 * lib/books-closed-state.js — a tax period that is closed (its set-off entry or nil close) says what was PAID for it and when (BAS-CLOSED-STATE-1): { closed, paid_minor, paid_on, still_to_pay_minor, still_payg_minor?, still_total_minor?, still_all_periods_minor? }
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      closedStateOf(deps, handle, entity, shop, query, period) → the object, or null when the period is not closed by its own close (open, locked with its months, closed with its year).
 *           ACC-667: changed_since (the late entries since the newest close, books-period-taxed.changedSinceClose) and close_again (a month is open as an amendment).
 * CALLED BY lib/books-period.taxReturn (GET /returns: the answer's `closed_state`); the web paints "Paid A$… on …" and no Close button from it
 * FLOW      the period's own close (books-period.closeSpan) ──▶ the payments NAMING it (namedPayments, the close's own reader) = paid_minor, the day of the last = paid_on ──▶ what is still to pay = this period's row of the ONE list (books-still-owed unpaidToday), the whole list's total beside it when other periods owe
 * CARD      14-accounting/README
 * ⭐ No figure is worked out here: paid is the sum of the close's own named payments (per head), still-to-pay is the period's row of the list every screen reads (ACC-626). The boxes are read live and are not touched; what was posted late is said (ACC-667).
 */
const moneyOps = require('./books-money-ops');
const books = require('./books');
/** a caller that reads a return for its figures alone puts this on its query: no closed card is built, so building a card (which reads every period's figure) never starts itself again */
const FIGURE_ONLY = Symbol('the return figures only, no closed card');
/** the period's closed state: { closed, paid_minor, paid_on, still_to_pay_minor } for a period closed by its own close, else null (see the header) */
async function closedStateOf(deps, handle, entity, shop, query, period, form) {
  if (!period || period.state !== 'set_off' || (query && query[FIGURE_ONLY])) return null;
  const pack = books.packOf(shop, period.start),
    currency = books.curOf(shop);
  const span = deps.closeSpan(shop, Object.assign({}, query || {}, { period: period.period }), pack);
  const named = await deps.namedPayments(handle, entity, shop, pack, span, { legacy: false });
  if (!named || !named.ok) return { closed: true, paid_minor: null, paid_on: null, still_to_pay_minor: null };
  const paid = moneyOps.addMinor(moneyOps.sumByKey(named.output, currency), moneyOps.sumByKey(named.rcm, currency), currency);
  const owedNow = await owedFor(deps, { handle, entity, shop, pack, span, period, form, named, currency });
  return Object.assign({ closed: true, paid_minor: paid, paid_on: named.lastDate || null }, owedNow, await changedState(handle, entity, shop, pack, span));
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
/** the total, over the keys asked, of what the maps hold under each (the books' one currency): payments named per head, or the rows of one list */
const totalOfKeys = (keys, maps, currency) => moneyOps.sumMinor(keys.flatMap((key) => maps.map((map) => (map || {})[key] || 0)), currency, (value) => value);
/**
 * ACC-626: what is still to pay FOR THIS PERIOD, from the ONE list the To do and the Cash line read (books-still-owed unpaidToday); when other periods are owed too, `still_all_periods_minor` is that list's total.
 * A period the list does not look at (not finished, or older than the pack's table) keeps its own return less the payments naming it; a pack with no period table keeps the close's figure.
 */
async function owedFor(deps, read) {
  const { handle, entity, shop, pack, period, form, named, currency } = read,
    cashReturn = require('./books-cashflow-return'),
    shopDay = deps.today(shop),
    table = cashReturn.returnPeriodsAround(pack, shopDay, await cashReturn.heldQuery(handle, entity, pack));
  if (!table.ok) {
    const carried = await deps.gstStillOwed(handle, entity, shop, read.span);
    return { still_to_pay_minor: carried ? carried.still_minor : null };
  }
  const ownDue = require('./books-remit-heads').dueOfNamed(pack, form, named),
    listed = table.periods.some((item) => item.period === period.period && item.end < shopDay),
    rows = listed ? await (deps.unpaidToday || require('./books-still-owed').unpaidToday)(handle, entity, shop, pack, shopDay) : [],
    row = rows.find((item) => item.period === period.period);
  let total = ownDue.still_total_minor;
  if (listed) total = row ? row.payable_minor : 0;
  const owing = Object.fromEntries(rows.map((item) => [item.period, item.payable_minor])),
    all = totalOfKeys(Object.keys(owing), [owing], currency),
    others = moneyOps.signMinor(moneyOps.diffMinor(all, total, currency)) === 1 ? { still_all_periods_minor: all } : {};
  return Object.assign(require('./books-remit-heads').stillParts(form, ownDue.still_payg_minor, total, currency), others);
}
/** the tax still to pay for the period a payment names, as its card says it; null when the books cannot say (the close's figure then stands alone) */
async function periodTaxStill(deps, handle, entity, shop, span) {
  try {
    const pack = books.packOf(shop, span.start),
      form = await deps.taxReturn(entity, shop, { on: span.start, [FIGURE_ONLY]: true }, handle);
    if (!form || !form.period || form.period.start !== span.start) return null; /* the shop files another length of period than the one paid */
    const named = await deps.namedPayments(handle, entity, shop, pack, span, { legacy: false });
    if (!named || !named.ok) return null;
    const booksFrom = (await require('./books-start').owedFromOf(handle, entity, shop)).day;
    if (!booksFrom || span.start <= booksFrom) return null; /* tax owed from before the books (an opening balance) is paid under the first period: the close figure stands there */
    return (await owedFor(deps, { handle, entity, shop, pack, span, period: { period: form.period.period }, form, named, currency: books.curOf(shop) })).still_to_pay_minor;
  } catch (error) {
    require('./logger').fellBack('pay check: the period has no figure of its own, the close figure stands alone', error);
    return null;
  }
}
/**
 * ACC-626: the pay-over check's owed figure, never more than the period itself still owes. The close's figure RUNS (a later period carries an older one's unpaid tax), so alone it let a paid period be paid again.
 * → { owed, refuse }: one tax head is capped (a pack with several heads keeps the close's figures), and a refusal that the cap caused says which period to name.
 */
async function capToPeriod(deps, read, owed, refuse) {
  const heads = Object.keys(owed.heads || {}),
    still = heads.length === 1 ? await periodTaxStill(deps, read.handle, read.entity, read.shop, read.span) : null;
  if (still === null || still === undefined || still >= owed.heads[heads[0]]) return { owed, refuse };
  const older = ' That is what this period still owes. Tax of an earlier period is paid under that period.';
  return { owed: Object.assign({}, owed, { heads: { [heads[0]]: still } }), refuse: (words, code) => refuse(words + older, code) };
}
module.exports = { closedStateOf, capToPeriod, totalOfKeys, FIGURE_ONLY };
