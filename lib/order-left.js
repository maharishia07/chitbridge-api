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
  const capped = orderLines.map((line) => Object.assign({}, line, { ordered: Math.min(line.moved, line.ordered) })); /* never more than was ordered */
  return linesToBill(capped, bills).map((line, position) => Object.assign(line, { ordered: orderLines[position].ordered, left: line.unbilled }));
}

/** many orders at once (one read of the frozen lines, of the deliveries and of the bills) → Map(chit id → { orderLines, bills, lines: with `left` = delivered less billed }) */
async function linesLeftMany(db, entity_id, ids, known) {
  if (!ids.length) return new Map();
  const frozen = await db.query('SELECT chit_id, line_items FROM chit_detail WHERE entity_id = $1 AND chit_id = ANY($2::uuid[])', [entity_id, ids]);
  const items = new Map(frozen.rows.map((row) => [String(row.chit_id), row.line_items]));
  const progress = known || (await deliverline.progressMany(entity_id, ids, db));
  const bills = await require('./order-billing').billsOfOrders(db, entity_id, ids);
  return new Map(ids.map((id) => {
    const orderLines = openOrders().orderLines(id, items.get(String(id)), progress && progress.get(String(id)));
    const its = bills.get(String(id));
    return [String(id), { orderLines, bills: its, lines: leftOf(orderLines, its) }];
  }));
}

/* THE LISTS ask the same question for many orders at once: one read of the parties, then closedFrom; only a closed one costs more */
const PARTIES_SQL = `SELECT h.chit_id, h.sender_entity_id, p.entity_id, p.current_status, p.updated_at,
  (SELECT s.current_status FROM chit_status s WHERE s.chit_id = h.chit_id AND s.entity_id = $1 AND s.direction = 'received' LIMIT 1) AS my_received
  FROM chit_header h CROSS JOIN LATERAL chit_participants(h.chit_id) p
 WHERE h.entity_id = $1 AND h.chit_id = ANY($2::uuid[]) AND EXISTS (SELECT 1 FROM chit_status s WHERE s.chit_id = h.chit_id AND s.entity_id = $1)`;

/** PARTIES_SQL rows → Map of the chit ids that are closed for me */
function closedFrom(rows, entity_id, opts) {
  const byChit = new Map();
  for (const row of rows || []) {
    if (!byChit.has(String(row.chit_id))) byChit.set(String(row.chit_id), []);
    byChit.get(String(row.chit_id)).push(row);
  }
  const closed = ([, parties]) => railStatus.closedAmong(railStatus.judgedOnReceived(parties, entity_id, parties[0].my_received), parties[0].sender_entity_id, entity_id, opts);
  return new Map([...byChit].map((entry) => [entry[0], closed(entry)]).filter(([, found]) => found)); /* chit id → { by, status, at, name } */
}

/** of these orders, the closed ones → Map(chit id → its lines that are still to bill, each as ordered = delivered and remaining = left). One read of the deliveries says which have anything delivered; only those are read further */
async function closedLeft(db, entity_id, closed) {
  const out = new Map(), ids = [...closed.keys()];
  if (!ids.length) return out;
  const progress = await deliverline.progressMany(entity_id, ids, db);
  const moved = ids.filter((id) => [...((progress && progress.get(String(id))) || new Map()).values()].some((line) => line.delivered > 0));
  for (const [chit_id, { lines }] of await linesLeftMany(db, entity_id, moved, progress)) {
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

module.exports = { closedOf, PARTIES_COLUMN, PARTIES_SQL, closedFrom, closedLeft, leftOf, linesLeftMany };
