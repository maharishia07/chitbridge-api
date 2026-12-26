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
const { isCounterHolder } = require('./holder');
const { UUID_RE } = require('./trace');

const CODE = 'ORDER_WITHDRAWN';
const CLOCK_HEADER = 'x-counter-now';
const NEAR_MS = 2 * 60 * 1000; /* this close to the cancel nobody can say which came first */

/** not a bill: a draft, a note, a despatch, or neither an invoice nor numbered */
function notABill(sendState, business) {
  if (sendState.is_draft || /^(credit_note|debit_note)$/.test(String(sendState.purpose)) || business.doc === 'despatch') return true;
  return !(sendState.purpose === 'invoice' || business.bill_no);
}
/** the order this send bills, or null: a bill (purpose invoice, or a bill number) naming it as order.from - never a draft, a note or a despatch */
function orderBilledBy(sendState) {
  const business = sendState && sendState.business_json;
  if (!business || typeof business !== 'object' || notABill(sendState, business)) return null;
  const named = business.order && business.order.from;
  return named && UUID_RE.test(String(named)) ? String(named) : null;
}
const isCounterBill = (sendState) => !!(sendState.fromCounter && sendState.business_json.till && sendState.business_json.bill_no);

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
  return refusal(words);
}
const refusal = (words) => Object.assign(new Error(words), { status: 409, refused: true, code: CODE, title: 'Order closed' });

/**
 * judge(db, sendState, { locked }) → null (go on) or { why, code } for a counter bill that must be marked; throws the refusal for an app bill.
 * `locked` takes the order's lock first (the write transaction: two app bills at once wait here); a counter bill is judged once, before anything is written.
 */
async function judge(db, sendState, options = {}) {
  const order_id = orderBilledBy(sendState);
  if (!order_id) return null;
  const counter = isCounterBill(sendState);
  if (counter && options.locked) return null;
  const sender = sendState.sender_id;
  if (options.locked) await lock.lockKeys(db, sender, ['order-bill|' + order_id]);
  const closed = await railStatus.closedFor(db, sender, order_id);
  if (!closed) return null;
  if (counter && !madeAfter(closed.at, madeAt(sendState.business_json.billed_at, options.counterNow, options.arrival))) return null;
  const read = await require('./order-left').linesLeftMany(db, sender, [order_id]);
  const delivered = read.get(order_id);
  if (countedWithin(sendState, delivered)) return null;
  return overDelivered(counter, closed, delivered.lines, sendState);
}
/** within to_bill AND numbered: only a numbered bill is counted against the order afterwards (lib/open-orders billNames), so one without a number could be billed again and again */
const countedWithin = (sendState, its) => !!sendState.business_json.bill_no && within(its.orderLines, its.bills, sendState.line_items || []);
/** a bill for more than was delivered: an app bill is refused; a counter's bill, already printed, is kept and marked */
function overDelivered(counter, closed, lines, sendState) {
  const clock = sendState.clock;
  if (!sendState.business_json.bill_no) throw refusal(closedWords(closed, clock) + ' Give the bill a number, so that what it bills is counted against the order.');
  if (!counter) throw refusalOf(closed, lines, clock);
  return { code: CODE, why: closedWords(closed, clock) + ' This bill was made after that, for more than was delivered, so it stays in your books and the buyer has no copy.' };
}

/* ── a despatch note's rows go by the NOTE, as a bill's go by the bill ─────────────────────────────────────── */
/** a despatch note naming an order: its order, else null */
const orderNotedBy = (business) => (business && business.doc === 'despatch' && business.against && UUID_RE.test(String(business.against.chit_id)) ? String(business.against.chit_id) : null);
const NOTE_REF = /^(.+)\/moved:\d+$/;

/** a note made (certainly) after its order closed is marked as it is sent: it moves nothing on the order */
async function noteMark(db, sendState, options) {
  const order_id = orderNotedBy(sendState.business_json);
  if (!order_id || sendState.is_draft) return null;
  const closed = await railStatus.closedFor(db, sendState.sender_id, order_id);
  if (!closed || (sendState.fromCounter && !madeAfter(closed.at, madeAt(sendState.business_json.doc_at, options.counterNow, options.arrival)))) return null; /* a note that is no counter's is written as it arrives: after the close (an app cannot date it back) */
  return { code: CODE, why: closedWords(closed, sendState.clock) + ' This note was made after that, so nothing is marked delivered for it.' };
}

/**
 * noteRows(db, entity_id, order_id, list) — the rows "<note no>/moved:<n>" on a closed order: the note not there yet → 409, the counter waits and sends again;
 * marked → no rows and a warning; else it was made before the cancel and its rows are written on the closed copy too. Any other list comes back as it is.
 */
async function noteRows(db, entity_id, order_id, list) {
  const numbers = list.map((row) => (NOTE_REF.exec(String(row.client_ref || '')) || [])[1]);
  if (!list.length || numbers.some((no) => !no || no !== numbers[0])) return list;
  if (!(await railStatus.closedFor(db, entity_id, order_id, { deliveries: true }))) return list;
  const note = await db.query("SELECT business_json -> 'order_closed' AS mark FROM chit_header WHERE entity_id = $1 AND sender_entity_id = $1 AND COALESCE(role, '') <> 'Draft' AND business_json ->> 'doc' = 'despatch' AND business_json ->> 'doc_no' = $2 AND business_json -> 'against' ->> 'chit_id' = $3 LIMIT 1", [entity_id, numbers[0], order_id]); /* this order's note: an older one with the same number answers for nothing */
  if (!note.rows.length) throw Object.assign(new Error('Note ' + numbers[0] + ' has not arrived yet. It will be marked when it has.'), { status: 409, refused: true, body: { error: 'Note not recorded', code: 'BILL_NOT_RECORDED', message: 'Note ' + numbers[0] + ' has not arrived yet. It will be marked when it has.' } });
  if (note.rows[0].mark) return Object.assign([], { warnings: [{ code: 'DELIVERY_ORDER_CANCELLED', detail: 'The order was closed before note ' + numbers[0] + ' was made, so nothing is marked delivered for it.', field: 'rows' }] });
  return Object.assign(list, { madeBefore: true });
}

/** the mark of this paper, read in the sender's own books (null: none, or a counter bill whose check could not be read) */
async function markFor(sendState, req, noted) {
  const { withEntity } = require('../db'); /* lazy: the rule's own test needs no database */
  const options = { counterNow: req && req.get && req.get(CLOCK_HEADER), arrival: Date.now() };
  try {
    return await withEntity(sendState.sender_id, (db) => (noted ? noteMark(db, sendState, options) : judge(db, sendState, options)));
  } catch (failure) {
    /* the check's own read failed: a counter's goods have left, so it goes as it always did; an app bill (and a refusal) is answered to the person */
    if (failure.refused || !sendState.fromCounter) throw failure;
    require('./logger').warn('order-bill-gate.unread', { order: sendState.business_json.order, err: failure.message, then: 'the counter bill goes as before' });
    return null;
  }
}

/** the send step (routes/chits.js SEND_STEPS, after sendSeller): before anything is written. A marked counter bill loses the buyer's copy here; the shop's own copy stays. */
async function sendStep(sendState, req) {
  const noted = !!orderNotedBy(sendState.business_json);
  if (!noted && !orderBilledBy(sendState)) return;
  sendState.fromCounter = isCounterHolder(req && req.till); /* the server's own sign of a counter; sendWrite judges again with it */
  const mark = await markFor(sendState, req, noted);
  if (!mark) return;
  if (noted) return void (sendState.business_json.order_closed = mark);
  sendState.receiverDetails.splice(0, sendState.receiverDetails.length, ...sendState.receiverDetails.filter((item) => String(item.entity_id) === String(sendState.sender_id)));
  sendState.business_json.order_closed = mark;
  sendState.oneSided = mark;
}

/** the mark kept on a bill of mine (null when it has none); by chit id or by bill number */
async function keptMark(entity_id, chit_id) {
  const { withEntity } = require('../db');
  try {
    const found = await withEntity(entity_id, (db) => db.query("SELECT business_json -> 'order_closed' AS mark FROM chit_header WHERE entity_id = $1 AND chit_id = $2 LIMIT 1", [entity_id, chit_id]));
    const mark = found.rows[0] && found.rows[0].mark;
    return mark ? { one_sided: mark } : {};
  } catch (failure) {
    /* the repeat is still answered: the bill is recorded, only its mark is not read this time */
    require('./logger').warn('order-bill-gate.mark-unread', { chit_id, err: failure.message });
    return {};
  }
}

module.exports = { judge, sendStep, noteRows, keptMark, orderBilledBy, madeAt, madeAfter, within, refusalOf, closedWords, CODE, CLOCK_HEADER };
