// @stage tested
// @stage-note ORD-107: a cancelled order stayed on the Bill it list and in the Home count
'use strict';
/**
 * lib/order-left.js - WHICH ORDERS OF A LIST ARE CLOSED, AND WHAT OF A CLOSED ONE WAS DELIVERED AND IS NOT BILLED.
 *
 * OWNER      cb-rail
 * CARD       01-rail-core-the-chit/status-the-one-status-writer
 * RISK       money
 * OWNS       the rail's closed question asked for many orders at once (PARTIES_SQL, closedFrom) and the delivered, unbilled lines of a closed one (closedLeft)
 * CALLED BY  lib/open-orders (the Bill it list and the Home count leave a closed order out) · lib/work-unbilled (the owner's unbilled figure keeps the delivered rest)
 * FLOW       my heads ──> one read of the parties ──> rail-status closedAmong ──> closed ids ──> orderLines + lib/order-billing linesToBill over the delivered quantities
 */
const railStatus = require('./rail-status');
const deliverline = require('./deliverline');
const openOrders = () => require('./open-orders'); /* lazy: open-orders asks this file too */

/*
 * THE CALCULATION IS lib/order-billing linesToBill (one for the whole house: line id, then product, then name and unit; a bill credited in full counts nothing).
 * A closed order is asked about what was DELIVERED, so its lines go in with "ordered" = delivered; "unbilled" is then what may still be billed.
 */
function leftOf(orderLines, bills) {
  const { linesToBill } = require('./order-billing'); /* lazy: it loads the lists, which ask this file */
  const capped = orderLines.map((line) => Object.assign({}, line, { ordered: line.moved }));
  return linesToBill(capped, bills).map((line, position) => Object.assign(line, { ordered: orderLines[position].ordered, left: line.unbilled }));
}

/** the order's lines with `left` = delivered (my own claim) less what my earlier bills took, and those bills */
async function linesLeft(db, entity_id, order_id) {
  const frozen = await db.query('SELECT line_items FROM chit_detail WHERE chit_id = $1 AND entity_id = $2', [order_id, entity_id]);
  const progress = await deliverline.progressMany(entity_id, [order_id], db);
  const orderLines = openOrders().orderLines(order_id, frozen.rows[0] && frozen.rows[0].line_items, progress && progress.get(String(order_id)));
  const bills = await require('./order-billing').billsOfOrder(db, entity_id, order_id);
  return { orderLines, bills, lines: leftOf(orderLines, bills) };
}

/* THE LISTS ask the same question for many orders at once: one read of the parties, then closedFrom; only a closed one costs more */
const PARTIES_SQL = `SELECT h.chit_id, h.sender_entity_id, p.entity_id, p.current_status, p.updated_at,
  (SELECT s.current_status FROM chit_status s WHERE s.chit_id = h.chit_id AND s.entity_id = $1 AND s.direction = 'received' LIMIT 1) AS my_received
  FROM chit_header h CROSS JOIN LATERAL chit_participants(h.chit_id) p
 WHERE h.entity_id = $1 AND h.chit_id = ANY($2::uuid[]) AND EXISTS (SELECT 1 FROM chit_status s WHERE s.chit_id = h.chit_id AND s.entity_id = $1)`;

/** PARTIES_SQL rows → the set of chit ids that are closed for me */
function closedFrom(rows, entity_id, opts) {
  const byChit = new Map();
  for (const row of rows || []) {
    if (!byChit.has(String(row.chit_id))) byChit.set(String(row.chit_id), []);
    byChit.get(String(row.chit_id)).push(row);
  }
  const closed = ([, parties]) => railStatus.closedAmong(railStatus.judgedOnReceived(parties, entity_id, parties[0].my_received), parties[0].sender_entity_id, entity_id, opts);
  return new Set([...byChit].filter(closed).map(([chit_id]) => chit_id));
}

/** of these orders, the closed ones → Map(chit id → its lines that are still to bill, each as ordered = delivered and remaining = left) */
async function closedLeft(db, entity_id, closed) {
  const out = new Map();
  for (const chit_id of closed) {
    const { lines } = await linesLeft(db, entity_id, chit_id);
    out.set(chit_id, lines.filter((line) => line.left > 0).map(({ left, ...line }) => Object.assign(line, { ordered: line.moved, remaining: left })));
  }
  return out;
}

/* the same parties as PARTIES_SQL, as one column of a read that already goes over my heads (alias h, $1 = me): the till's list then costs no extra statement */
const PARTIES_COLUMN = `(SELECT json_agg(json_build_object('chit_id', h.chit_id, 'sender_entity_id', h.sender_entity_id, 'entity_id', p.entity_id, 'current_status', p.current_status, 'updated_at', p.updated_at,
  'my_received', (SELECT s.current_status FROM chit_status s WHERE s.chit_id = h.chit_id AND s.entity_id = $1 AND s.direction = 'received' LIMIT 1)))
  FROM chit_participants(h.chit_id) p WHERE EXISTS (SELECT 1 FROM chit_status s WHERE s.chit_id = h.chit_id AND s.entity_id = $1)) AS parties`;

/** rows carrying PARTIES_COLUMN → which of them are closed for me; a row whose parties were not read is not closed */
function closedOf(rows, entity_id, kind) {
  return closedFrom((rows || []).flatMap((row) => row.parties || []), entity_id, { deliveries: kind === 'receive' });
}

module.exports = { closedOf, PARTIES_COLUMN, PARTIES_SQL, closedFrom, closedLeft, linesLeft };
