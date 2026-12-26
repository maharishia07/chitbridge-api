// @stage tested
// @stage-note ORD-107: a cancelled order went on being billed - the supplier's bill posted at once in its books
'use strict';
/**
 * lib/order-bill-gate.js - A CANCELLED ORDER IS BILLED ONLY FOR WHAT WAS DELIVERED BEFORE IT CLOSED.
 *
 * OWNER      cb-rail
 * CARD       01-rail-core-the-chit/status-the-one-status-writer
 * RISK       money
 * OWNS       what of a closed order may still be billed (per line: my delivery claim less what my earlier bills took) and the refusal 409 ORDER_WITHDRAWN, thrown as data, nothing written
 * CALLED BY  routes/chits.js SEND_STEPS sendStep (before anything is written) and sendWrite (again, under the order's lock) · lib/open-orders (the Bill it list shows the same figure)
 * FLOW       a bill naming an order (business_json.order.from) ──> rail-status.closedFor ──> open: go on · closed: orderLines + my earlier bills ──> within what is left: go on · else refuse in words
 * WHY        deliveries are refused on a closed order (lib/delivery-closed), so what is delivered was delivered before it closed
 */
const lock = require('./xact-lock');
const railStatus = require('./rail-status');
const deliverline = require('./deliverline');
const units = require('./units');
const { UUID_RE } = require('./trace');
const { NOT_WITHDRAWN_SQL } = require('./counter-bill');

const CODE = 'ORDER_WITHDRAWN';
const openOrders = () => require('./open-orders'); /* lazy: open-orders asks this file too */
const nameOf = (line) => String(line.particulars || line.name || '');
const round = (quantity) => Math.round(quantity * 1000) / 1000;

/**
 * the order this send bills, or null: an app or connector bill (purpose invoice, or a bill number) naming it as order.from - never a draft, a note or a despatch.
 * NOT a counter bill (it carries `till`): the counter would send a refused one again for ever; its rule comes with the counter's own step (ORD-107 step 3).
 */
function orderBilledBy(sendState) {
  const business = sendState && sendState.business_json;
  if (!sendState || sendState.is_draft || !business || typeof business !== 'object') return null;
  if (/^(credit_note|debit_note)$/.test(String(sendState.purpose)) || business.doc === 'despatch' || business.till) return null;
  const named = business.order && business.order.from;
  if (!named || !(sendState.purpose === 'invoice' || business.bill_no)) return null;
  return UUID_RE.test(String(named)) ? String(named) : null;
}

/** the lines of my earlier bills of this order (bills the books reversed do not count) */
async function billedLines(db, entity_id, order_id) {
  const found = await db.query(
    `SELECT d.line_items FROM chit_header h JOIN chit_detail d ON d.chit_id = h.chit_id AND d.entity_id = h.entity_id
      WHERE h.entity_id = $1 AND ${openOrders().billNames('$2')} ${NOT_WITHDRAWN_SQL}`,
    [entity_id, String(order_id)]
  );
  return found.rows.flatMap((bill) => bill.line_items || []);
}

/**
 * take one bill line out of the order lines' `left`, first line first → the quantity no order line had room for.
 * A bill line that carries the order's line id is matched by it; else by the exact name (the join lib/till-match makes) AND the same unit. The rate is not compared.
 */
function takeFrom(lines, billLine) {
  const byId = billLine.line_id ? lines.filter((line) => String(line.line_id) === String(billLine.line_id)) : [];
  const candidates = byId.length ? byId : lines.filter((line) => line.name === nameOf(billLine) && units.sameUnit(line.unit || 'piece', billLine.unit || line.unit || 'piece'));
  let wanted = Number(billLine.quantity) || 0;
  for (const line of candidates) {
    const used = Math.min(line.left, wanted);
    line.left = round(line.left - used);
    wanted = round(wanted - used);
  }
  return wanted;
}

/** the order's lines with `left` = delivered (my own claim) less what my earlier bills took */
async function linesLeft(db, entity_id, order_id) {
  const frozen = await db.query('SELECT line_items FROM chit_detail WHERE chit_id = $1 AND entity_id = $2', [order_id, entity_id]);
  const progress = await deliverline.progressMany(entity_id, [order_id], db);
  const lines = openOrders().orderLines(order_id, frozen.rows[0] && frozen.rows[0].line_items, progress && progress.get(String(order_id)));
  const out = lines.map((line) => Object.assign({}, line, { left: round(line.moved) }));
  for (const billLine of await billedLines(db, entity_id, order_id)) takeFrom(out, billLine);
  return out;
}

/** is every quantity of the new bill within what is left? a bill with no line bills nothing that was delivered */
function within(lines, billLines) {
  const free = lines.map((line) => Object.assign({}, line));
  return billLines.length > 0 && billLines.every((line) => takeFrom(free, line) === 0);
}

/** what may still be done, said with the figures */
function restWords(lines) {
  const open = lines.filter((line) => line.left > 0);
  if (!lines.some((line) => line.moved > 0)) return 'Nothing was delivered, so there is nothing to bill.';
  if (!open.length) return 'What was delivered is already billed, so there is nothing more to bill.';
  if (lines.length === 1) return lines[0].moved + ' of ' + lines[0].ordered + ' were delivered, so you can bill ' + lines[0].left + '.';
  return 'Delivered and not yet billed, so you can bill: ' + open.map((line) => line.name + ' ' + line.left).join(', ') + '.';
}

/** the refusal thrown as data: 409, the registered code, the day it closed and what may still be billed */
function refusalOf(closed, lines, clock) {
  const day = require('./country-setup').datePhrase(closed.at, clock);
  const turnedDown = closed.status === 'rejected';
  const what = closed.by === 'own'
    ? 'This order was ' + (turnedDown ? 'turned down' : 'cancelled') + ' on ' + day + '.'
    : 'The buyer ' + (turnedDown ? 'turned this order down' : 'cancelled this order') + ' on ' + day + '.';
  return Object.assign(new Error(what + ' ' + restWords(lines)), { status: 409, refused: true, code: CODE, title: 'Order cancelled' });
}

/**
 * judge(db, sendState, { locked }) - throws the refusal when the order is closed and the bill asks for more than was delivered and not yet billed.
 * `locked` takes the order's lock first (the write transaction: two bills at once wait here, and the second reads the first one's committed lines).
 */
async function judge(db, sendState, options) {
  const order_id = orderBilledBy(sendState);
  if (!order_id) return;
  const sender = sendState.sender_id;
  if (options && options.locked) await lock.lockKeys(db, sender, ['order-bill|' + order_id]);
  const closed = await railStatus.closedFor(db, sender, order_id);
  if (!closed) return;
  const lines = await linesLeft(db, sender, order_id);
  if (!within(lines, sendState.line_items || [])) throw refusalOf(closed, lines, sendState.clock);
}

/* THE LISTS ask the same question for many orders at once: one read of the parties, then closedFrom; only a closed one costs more */
const PARTIES_SQL = `SELECT h.chit_id, h.sender_entity_id, p.entity_id, p.current_status, p.updated_at
  FROM chit_header h CROSS JOIN LATERAL chit_participants(h.chit_id) p
 WHERE h.entity_id = $1 AND h.chit_id = ANY($2::uuid[]) AND EXISTS (SELECT 1 FROM chit_status s WHERE s.chit_id = h.chit_id AND s.entity_id = $1)`;

/** PARTIES_SQL rows → the set of chit ids that are closed for me */
function closedFrom(rows, entity_id) {
  const byChit = new Map();
  for (const row of rows || []) {
    if (!byChit.has(String(row.chit_id))) byChit.set(String(row.chit_id), []);
    byChit.get(String(row.chit_id)).push(row);
  }
  return new Set([...byChit].filter(([, parties]) => railStatus.closedAmong(parties, parties[0].sender_entity_id, entity_id)).map(([chit_id]) => chit_id));
}

/** of these orders, the closed ones → Map(chit id → its lines that are still to bill, each as ordered = delivered and remaining = left) */
async function closedLeft(db, entity_id, closed) {
  const out = new Map();
  for (const chit_id of closed) {
    const lines = await linesLeft(db, entity_id, chit_id);
    out.set(chit_id, lines.filter((line) => line.left > 0).map(({ left, ...line }) => Object.assign(line, { ordered: line.moved, remaining: left })));
  }
  return out;
}

/** the send step (routes/chits.js SEND_STEPS, after sendSeller): the early look, before anything is written */
async function sendStep(sendState) {
  if (!orderBilledBy(sendState)) return;
  const { withEntity } = require('../db'); /* lazy: the rule's own test needs no database */
  await withEntity(sendState.sender_id, (db) => judge(db, sendState, { locked: false }));
}

module.exports = { judge, sendStep, orderBilledBy, linesLeft, refusalOf, within,PARTIES_SQL, closedFrom, closedLeft, CODE };
