'use strict';
/**
 * lib/books-close-order.js — close the tax periods oldest first (BAS-CLOSE-SWEEP-1), when the PACK says so (returns.closeInOrder)
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      inOrder(pack) · earlierOpen(deps, handle, entity, shop, pack, body, span) → the finished, still-open periods before this one, oldest first (the To do's own list: books-cashflow-return.endedOwed) ·
 *           closeInOrder(deps, entity, shop, body, by, span) → the answer of POST /gst/close for a pack that closes in order:
 *             nothing earlier open → that one close, as ever · earlier open and not confirmed → a 409 BOOKS_CLOSE_ORDER refusal (thrown: code, message = the words, periods: [{ period, label, amount_minor, carried_minor }]; books-contract answers it), NOTHING posted ·
 *             confirmed { sweep: true, through: <this period>, previewed: [{ period, amount_minor }] } → the figures are worked out again inside the transaction; if any differs from `previewed` (or none was sent): a 409 BOOKS_CLOSE_CHANGED refusal with the new list as periods, and NOTHING is written; else every period oldest first in ONE transaction, one close each (the ONE close, books-period.closeOne), { closed: [...] }
 * CALLED BY lib/books-period.gstClose
 * FLOW      earlierOpen → the sequence of closes run INSIDE a transaction; the preview rolls it back (so each amount is what the close really posts, with every earlier close's set-off and carry already in), the confirm commits it
 * CARD      14-accounting/README
 * ⭐ No second calculation: the amounts are the changes in what the ledgers owe (the ledgers' owed figure from the one owner, handed in as deps.ledgerOwedOn, before, then each close's own owed_before_payments_total_minor); the confirm recomputes the list on the server and never trusts a list the screen held. A retry finds the periods closed (the close's own source_ref) and posts nothing more.
 */
const moneyOps = require('./books-money-ops');
const books = require('./books');
/** does this pack close its tax periods oldest first for the period starting on `day`? its returns.closeInOrder dated row (lib/books-overpay rowOn, the ONE reader of a dated row); an absent list, or no row for the day, is false */
const inOrder = (pack, day) => { const row = require('./books-overpay').rowOn(pack && pack.returns && pack.returns.closeInOrder, day); return !!row && row.value === true; };
/** the pack's period table (this year and the one before) for the days around the span, as the close names them */
function tableOf(deps, pack, body, span) {
  const table = deps.returnPeriods(pack, body || {}, span.end);
  return table && Array.isArray(table.periods) ? table.periods : [];
}
/** the finished, still-open periods before `span`, oldest first; a closed, hard-locked or year-closed period and one wholly before the books start are never listed */
async function earlierOpen(deps, handle, entity, shop, pack, body, span) {
  const closed = await deps.closedReturns(handle);
  if (!closed) return [];
  const booksStart = (await require('./books-start').owedFromOf(handle, entity, shop)).day, table = tableOf(deps, pack, body, span);
  const closedHere = new Set([...closed, ...(await coveredClosed(handle, entity, shop, table))]);
  return require('./books-cashflow-return').endedOwed(table, span.start, closedHere, booksStart);
}
/** A0-7: the shop's held return period (monthly) and the one asked (a quarter) name different periods, so a closed month never matched the quarter that holds it. A period of the ASKED table is closed when every month it covers is - locked by a tax close, or closed with its year (the ONE months reading: books-period-lock.closedBefore, books-year-past.howYearClosed) */
async function coveredClosed(handle, entity, shop, table) {
  const rows = await require('./books-store').periods(handle, entity, null), lock = require('./books-period-lock'), past = require('./books-year-past'), out = [];
  for (const item of table) if ((await lock.closedBefore(handle, entity, shop, item, rows)) || (await past.howYearClosed(handle, entity, shop, item, rows))) out.push(item.period);
  return out;
}
/** thrown inside the transaction to roll the preview back and carry its list out */
class Preview extends Error {
  constructor(list) { super('preview'); this.preview = list; }
}
/** thrown inside the confirm's transaction when the figures it would close at are not the ones the person saw: nothing is written, the new list is carried out */
class Changed extends Error {
  constructor(list) { super('changed'); this.changed = list; }
}
/** the refusal that carries a list to confirm: the code, the words as its message and the periods (books-contract answers it 409 with periods beside the words) */
const askAgain = (code, words, periods) => Object.assign(new Error(words), { code, periods });
/** the figures the person saw (body.previewed: [{ period, amount_minor }]) against the ones this transaction just worked out: the same periods, oldest first, each with the same amount; none sent counts as different */
function sameAsSeen(seen, list, currency) {
  if (!Array.isArray(seen) || seen.length !== list.length) return false;
  return list.every((line, index) => seen[index] && String(seen[index].period) === String(line.period) && moneyOps.isZeroMinor(moneyOps.diffMinor(seen[index].amount_minor, line.amount_minor, currency)));
}
/** the closes of `spans` oldest first on one handle: [{ span, answer }] (a refused close throws and the whole sweep rolls back); `notes` collects each unread-payments note */
async function runCloses(deps, handle, entity, shop, spans, by, notes) {
  const out = [];
  for (const one of spans) out.push({ span: one, answer: await deps.closeOne(handle, entity, shop, one, by, notes) });
  return out;
}
/** each period's line for the list / the answer: the change in what the ledgers owe (before the first, then after each close) and what it carries */
async function lines(deps, handle, entity, shop, done, from) {
  const currency = books.curOf(shop);
  let before = (await deps.ledgerOwedOn(handle, entity, shop, books.addDays(from.start, -1), null)).payable_minor;
  return done.map(({ span, answer }) => {
    const after = answer.owed_before_payments_total_minor != null ? answer.owed_before_payments_total_minor : before;
    const line = { period: span.period.period, label: span.label, amount_minor: moneyOps.diffMinor(after, before, currency), carried_minor: answer.carried_minor || null, still_to_pay_total_minor: answer.still_to_pay_total_minor == null ? null : answer.still_to_pay_total_minor };
    before = after;
    return line;
  });
}
const wordsOf = (list, shop) => 'Earlier periods are still open: ' + list.map((item) => item.label + ' ' + require('./money-words').moneyWords(item.amount_minor, books.curOf(shop))).join(', ') + '. They close first, oldest first, each with its own figure. Confirm to close them all.';
/** POST /gst/close for a pack that closes in order (see the header) */
async function closeInOrder(deps, entity, shop, body, by, span) {
  const confirmed = !!body && body.sweep === true && body.through === span.period.period;
  const notes = {};
  const sequence = async (handle) => {
    const pack = books.packOf(shop, span.start), earlier = await (deps.earlier || earlierOpen)(deps, handle, entity, shop, pack, body, span); /* deps.earlier: a test hands in the open periods */
    const spans = earlier.map((item) => deps.closeSpan(shop, Object.assign({}, body, { period: item.period }), pack)).concat([span]);
    return { earlier, spans };
  };
  let plan = null;
  const asked = async (handle) => {
    plan = await sequence(handle);
    if (!plan.earlier.length) return { single: await deps.closeOne(handle, entity, shop, span, by, notes) };
    const done = await runCloses(deps, handle, entity, shop, plan.spans, by, notes);
    const list = await lines(deps, handle, entity, shop, done, plan.spans[0]);
    if (!confirmed) throw new Preview(list);
    if (!sameAsSeen(body.previewed, list, books.curOf(shop))) throw new Changed(list); /* a money close never closes at figures the owner did not see */
    return { closed: done, list };
  };
  let result;
  try { result = await deps.withEntity(entity, asked); } catch (error) {
    if (error instanceof Changed) throw askAgain('BOOKS_CLOSE_CHANGED', 'The figures changed since you looked, so nothing was closed. ' + wordsOf(error.changed, shop), error.changed);
    if (!(error instanceof Preview)) throw error;
    throw askAgain('BOOKS_CLOSE_ORDER', wordsOf(error.preview, shop), error.preview);
  }
  if (result.single) {
    if (notes.unread && result.single.ok !== false) await deps.raiseUnreadClose(entity, span, notes.unread);
    return result.single;
  }
  if (notes.unread) await deps.raiseUnreadClose(entity, span, notes.unread);
  const last = result.closed[result.closed.length - 1].answer;
  return Object.assign({}, last, { closed: result.list.map((line, index) => Object.assign({}, line, { entry_no: result.closed[index].answer.entry_no || null })) });
}
module.exports = { inOrder, earlierOpen, closeInOrder };
