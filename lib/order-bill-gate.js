// @stage tested
// @stage-note ORD-107: a cancelled order went on being billed - the supplier's bill posted at once in its books
'use strict';
/**
 * lib/order-bill-gate.js - A BILL NAMING A CLOSED ORDER. An app or connector bill above what may be billed is refused; a counter bill is never refused (the goods are gone):
 * FIRST THE TIME, THEN THE QUANTITY. Made before the cancel (or the time not certain) or within to_bill: it goes as usual. Made after and above: it stays in the shop's books, no copy, marked.
 *
 * OWNER      cb-rail
 * CARD       01-rail-core-the-chit/status-the-one-status-writer
 * RISK       money
 * OWNS       the verdict on a bill of a closed order, the refusal 409 ORDER_WITHDRAWN (thrown as data, nothing written) and the mark kept on a marked bill (business_json.order_closed)
 * CALLED BY  routes/chits.js SEND_STEPS sendStep (after sendSeller) · sendWrite (judge again, under the order's lock) · answerReplay (keptMark) · lib/order-billing owedRows reads the mark itself
 * FLOW       a bill naming an order (business_json.order.from) ──> rail-status closedFor ──> closed: order-left leftOf over my bills ──> within: go on · above: refuse (app) | no copy + mark (counter)
 */
const lock = require('./xact-lock');
const railStatus = require('./rail-status');
const { UUID_RE } = require('./trace');

const CODE = 'ORDER_WITHDRAWN';
const CLOCK_HEADER = 'x-counter-now';
const NEAR_MS = 2 * 60 * 1000; /* this close to the cancel nobody can say which came first */

/** the order this send bills, or null: a bill (purpose invoice, or a bill number) naming it as order.from - never a draft, a note or a despatch */
function orderBilledBy(sendState) {
  const business = sendState && sendState.business_json;
  if (!sendState || sendState.is_draft || !business || typeof business !== 'object') return null;
  if (/^(credit_note|debit_note)$/.test(String(sendState.purpose)) || business.doc === 'despatch') return null;
  const named = business.order && business.order.from;
  if (!named || !(sendState.purpose === 'invoice' || business.bill_no)) return null;
  return UUID_RE.test(String(named)) ? String(named) : null;
}
const isCounterBill = (business) => !!(business.till && business.bill_no);

/** when the counter's bill was made on the SERVER's clock: billed_at + (arrival − the counter's "now"), or null when that cannot be said */
function madeAt(billedAt, counterNow, arrival) {
  const billed = Date.parse(billedAt), now = Date.parse(counterNow);
  if (!Number.isFinite(billed) || !Number.isFinite(now)) return null;
  const made = billed + (arrival - now);
  return made > arrival ? null : made;
}
/** was the bill made after the order closed, with certainty? */
function madeAfter(closedAt, made) {
  const shut = new Date(closedAt).getTime();
  return made !== null && Number.isFinite(shut) && made - shut > NEAR_MS;
}

/** every unit of the new bill lands on a delivered, unbilled quantity: none left over (another article, another unit, a charge alone) and no line beyond what was delivered */
function within(orderLines, bills, billLines) {
  const { leftOf } = require('./order-left'); /* lazy: it loads the lists */
  const before = leftOf(orderLines, bills);
  const after = leftOf(orderLines, bills.concat([{ lines: billLines }]));
  let wanted = 0;
  for (const line of billLines) wanted += Number(line.quantity) || 0;
  let placed = 0;
  for (let position = 0; position < after.length; position++) {
    if (after[position].billed > Math.max(before[position].billed, after[position].moved) + 1e-9) return false;
    placed += after[position].billed - before[position].billed;
  }
  return wanted > 0 && Math.abs(placed - wanted) < 1e-6;
}

/** who closed it and when, in the words both the refusal and the mark use */
function closedWords(closed, clock) {
  const day = closed.at ? ' on ' + require('./country-setup').datePhrase(closed.at, clock) : '';
  const turnedDown = closed.status === 'rejected';
  if (closed.by === 'own') return turnedDown ? 'You turned down this order' + day + '. Reopen it to bill it.' : 'This order was cancelled' + day + '.';
  return 'The buyer ' + (turnedDown ? 'turned this order down' : 'cancelled this order') + day + '.';
}
/** what may still be billed, said with the figures */
function restWords(lines) {
  const open = lines.filter((line) => line.left > 0);
  if (!lines.some((line) => line.moved > 0)) return 'Nothing was delivered, so there is nothing to bill.';
  if (!open.length) return 'What was delivered is already billed, so there is nothing more to bill.';
  if (lines.length === 1) return lines[0].moved + ' of ' + lines[0].ordered + ' were delivered, so you can bill ' + lines[0].left + '.';
  return 'Delivered and not yet billed, so you can bill: ' + open.map((line) => line.name + ' ' + line.left).join(', ') + '.';
}
function refusalOf(closed, lines, clock) {
  const words = closedWords(closed, clock) + (closed.by === 'own' && closed.status === 'rejected' ? '' : ' ' + restWords(lines));
  return Object.assign(new Error(words), { status: 409, refused: true, code: CODE, title: 'Order cancelled' });
}

/**
 * judge(db, sendState, { locked }) → null (go on) or { why, code } for a counter bill that must be marked; throws the refusal for an app bill.
 * `locked` takes the order's lock first (the write transaction: two app bills at once wait here); a counter bill is judged once, before anything is written.
 */
async function judge(db, sendState, options = {}) {
  const order_id = orderBilledBy(sendState);
  if (!order_id) return null;
  const counter = isCounterBill(sendState.business_json);
  if (counter && options.locked) return null;
  const sender = sendState.sender_id;
  if (options.locked) await lock.lockKeys(db, sender, ['order-bill|' + order_id]);
  const closed = await railStatus.closedFor(db, sender, order_id);
  if (!closed) return null;
  if (counter && !madeAfter(closed.at, madeAt(sendState.business_json.billed_at, options.counterNow, options.arrival))) return null;
  const read = await require('./order-left').linesLeftMany(db, sender, [order_id]);
  const { orderLines, bills, lines } = read.get(order_id);
  if (within(orderLines, bills, sendState.line_items || [])) return null;
  if (!counter) throw refusalOf(closed, lines, sendState.clock);
  return { code: CODE, why: closedWords(closed, sendState.clock) + ' This bill was made after that, for more than was delivered, so it stays in your books and the buyer has no copy.' };
}

/** the send step (routes/chits.js SEND_STEPS, after sendSeller): before anything is written. A marked counter bill loses the buyer's copy here; the shop's own copy stays. */
async function sendStep(sendState, req) {
  if (!orderBilledBy(sendState)) return;
  const { withEntity } = require('../db'); /* lazy: the rule's own test needs no database */
  const options = { counterNow: req && req.get && req.get(CLOCK_HEADER), arrival: Date.now() };
  const mark = await withEntity(sendState.sender_id, (db) => judge(db, sendState, options));
  if (!mark) return;
  sendState.receiverDetails.splice(0, sendState.receiverDetails.length, ...sendState.receiverDetails.filter((item) => String(item.entity_id) === String(sendState.sender_id)));
  sendState.business_json.order_closed = mark;
  sendState.oneSided = mark;
}

/** the mark kept on a bill of mine (null when it has none); by chit id or by bill number */
async function keptMark(entity_id, chit_id) {
  const { withEntity } = require('../db');
  const found = await withEntity(entity_id, (db) => db.query("SELECT business_json -> 'order_closed' AS mark FROM chit_header WHERE entity_id = $1 AND chit_id = $2 LIMIT 1", [entity_id, chit_id]));
  const mark = found.rows[0] && found.rows[0].mark;
  return mark ? { one_sided: mark } : {};
}

module.exports = { judge, sendStep, keptMark, orderBilledBy, madeAt, madeAfter, within, refusalOf, closedWords, CODE, CLOCK_HEADER };
