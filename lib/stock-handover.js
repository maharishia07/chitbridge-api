'use strict';
/**
 * lib/stock-handover.js — ONE HANDOVER TAKES STOCK OUT ONCE, however many papers name it (OPS-142).
 *
 * OWNER     cb-operations
 * RISK      money
 * OWNS      the end state per order and product: stock out = the larger of (billed by live bills) and (sent by live notes, and with them the delivery rows written for bills up to what the order, as it
 *           reads now, ordered: a row is not proof of a second handover, the counter writes one again for goods a note already sent). A paper posts that less what the
 *           family has already posted, never below 0 and never more than the paper itself says. Returns are their own "+" movements and never enter it.
 * FAMILY    the order, my bills naming it, my notes naming it or naming one of those bills. "Posted" counts every paper's movements, withdrawn ones too; the target counts live papers only.
 * CALLED BY lib/stock-from-chit.js postMovements (every post) · lib/stock-oversell.js (the pre-send question) · lib/deliverline.js record (rows written for a bill)
 * UNTIL b978 has run (no order_from / against_chit columns) nothing is netted: every paper is posted as before this file, and the double hand-over is NOT cured.
 * FLOW      sale movements that name an order ──▶ lock shop + order ──▶ read the family ──▶ netted movements (a line with nothing left is skipped by name)
 * CARD      13-inventory-stock-and-traceability/on-hand-and-movements
 */
const logger = require('./logger');
const { UUID_RE } = require('./trace');

/** the columns are not known to be there: before b978, or the look failed (said in the log) */
async function notLinked() {
  try {
    return !(await ready());
  } catch (error) {
    logger.fellBack('stock-handover: whether b978 has run could not be read — the older check is asked as well', error);
    return true;
  }
}

/** the older check, asked only while the columns are not known to be there; once b978 has run the whole family is netted instead */
const beforeLinks = async (wanted, ask) => (wanted.some((move) => move && move.against) && (await notLinked()) ? ask() : null); /* only a paper against another has anything to ask: no other post looks at the columns for it */

/** quantities round as the delivery rows do: the one helper */
const round3 = (quantity) => require('./deliverline').round3(quantity);
const unitOf = (value) => String(value || 'piece').trim().toLowerCase();
const addTo = (totals, key, quantity) => totals.set(key, round3((totals.get(key) || 0) + quantity));
const BILL_ROW = /^billed:(.+)$|^(.+)\/order:\d+$/;
/** the bill number a delivery row was written for, or null (a note's or a hand-typed row) */
const billOfRow = (row) => {
  const found = BILL_ROW.exec(String(row.client_ref || '').trim());
  return found ? found[1] || found[2] : null;
};
/** the ref of the movement a delivery row posts */
const goRef = (row) => 'GO:' + row.delivery_id;
const named = (move) => move.reason === 'sale' && !move.skip && !!move.family;

/** has b978 run here? kept by lib/schema (a yes for good, a no for a minute). A failed look THROWS: it is no answer, so it is never taken for a no */
async function ready() {
  const there = await require('./schema').hasColumns('chit_header', ['order_from', 'against_chit'], true);
  return Boolean(there.order_from && there.against_chit);
}

/* the reads of a family take the orders as a list: a post asks for one, the sweep's count asks once for all of a page */
const ROOT_SQL = `SELECT chit_id::text AS chit_id, COALESCE(NULLIF(business_json -> 'order' ->> 'from', ''), chit_id::text) AS root FROM chit_header WHERE entity_id = $1 AND chit_id = ANY($2::uuid[])`;
/* the family by keyed arms, so no read walks the shop's chits (b978: order_from, against_chit). One row per chit: a paper of my own can stand twice, sent and received */
const papersSql = () => `WITH billed AS MATERIALIZED (SELECT chit_id::text AS chit_id FROM chit_header WHERE entity_id = $1 AND order_from = ANY($2::text[])),
 ids AS MATERIALIZED (SELECT unnest($2::text[])::uuid AS chit_id
   UNION SELECT chit_id FROM chit_header WHERE entity_id = $1 AND sender_entity_id = $1 AND order_from = ANY($2::text[])
   UNION SELECT chit_id FROM chit_header WHERE entity_id = $1 AND sender_entity_id = $1 AND against_chit = ANY(ARRAY(SELECT unnest($2::text[]) UNION ALL SELECT chit_id FROM billed)))
 SELECT DISTINCT ON (h.chit_id) h.chit_id::text AS chit_id, h.purpose, h.business_json, d.line_items, (TRUE ${require('./counter-bill').NOT_WITHDRAWN_SQL}) AS live
   FROM ids JOIN chit_header h ON h.entity_id = $1 AND h.chit_id = ids.chit_id LEFT JOIN chit_detail d ON d.chit_id = h.chit_id AND d.entity_id = h.entity_id
  WHERE COALESCE(h.role, '') <> 'Draft' AND (h.chit_id = ANY(($2::text[])::uuid[]) OR h.sender_entity_id = $1)
  ORDER BY h.chit_id, (d.line_items IS NULL), (h.direction <> 'sent'), (d.direction IS DISTINCT FROM h.direction)`; /* a chit held both ways: my sent copy, the same one every run */
const ROWS_SQL = `SELECT chit_id::text AS chit_id, delivery_id::text AS delivery_id, line_id::text AS line_id, quantity, unit, client_ref, delivered_at FROM chit_line_delivery
   WHERE entity_id = $1 AND chit_id = ANY($2::uuid[]) AND recorded_by_entity_id = $1 AND kind = 'deliver' ORDER BY created_at`;
const POSTED_SQL = `SELECT ref, item_id::text AS item_id, unit, -sum(qty) AS qty FROM stock_movement WHERE entity_id = $1 AND reason = 'sale' AND ref = ANY($2::text[]) GROUP BY ref, item_id, unit`;

/** the delivery rows written for a live bill, each with MY product of the order line it stands on (a row on a line with no product is left out) */
function rowsForBills(rows, order, bills) {
  const { itemIdOf } = require('./stock-from-chit');
  const itemOfLine = new Map(((order && order.line_items) || []).map((line) => [String(line.line_id), { item_id: itemIdOf(line), unit: line.unit }]));
  return rows
    .filter((row) => bills.has(billOfRow(row)) && (itemOfLine.get(row.line_id) || {}).item_id)
    .map((row) => Object.assign({}, row, { item_id: itemOfLine.get(row.line_id).item_id, unit: row.unit || itemOfLine.get(row.line_id).unit }));
}

const isNote = (paper) => paper.purpose === 'delivery_note' || (paper.business_json || {}).doc === 'despatch';
const billNoOf = (paper) => String((paper.business_json || {}).bill_no || '');

/** what the live papers of the family say left: billed and sent, per product, and the units they counted it in. `ownPaper` (the one being posted) is left out here: its movements stand for it */
function said(papers, ownPaper) {
  const { movementsFor } = require('./stock-from-chit');
  const state = { billed: new Map(), sent: new Map(), units: new Map(), bills: new Set() };
  for (const paper of papers.filter((one) => one.live !== false)) {
    const note = isNote(paper);
    if (!note && billNoOf(paper)) state.bills.add(billNoOf(paper));
    if (paper.chit_id === ownPaper) continue;
    for (const move of movementsFor(paper)) {
      if (move.skip || move.reason !== 'sale') continue;
      addTo(note ? state.sent : state.billed, move.item_id, move.qty);
      noteUnit(state.units, move.item_id, move.unit);
    }
  }
  return state;
}
const noteUnit = (units, item_id, unit) => units.set(item_id, (units.get(item_id) || new Set()).add(unitOf(unit)));

/** the order each named chit belongs to (a note against a bill stands in that bill's order) → Map name → order id */
async function rootsOf(db, entity_id, families) {
  const rows = (await db.query(ROOT_SQL, [entity_id, families])).rows;
  return new Map(families.map((family) => {
    const root = (rows.find((row) => row.chit_id === family.toLowerCase()) || {}).root;
    return [family, root && UUID_RE.test(root) ? root : family];
  }));
}

/** what the order, as it reads now, ordered of each product (a line changed or withdrawn counts as it stands); null when the root is no order */
function orderedOf(order, amendments) {
  if (!order || billNoOf(order)) return null;
  const { itemIdOf } = require('./stock-from-chit');
  const ordered = new Map();
  for (const entry of require('./amend').liveSet(order.line_items || [], amendments || []).filter((one) => !one.removed && one.live)) {
    const item = itemIdOf(entry.live) || itemIdOf(entry.original);
    if (item) addTo(ordered, item, Number(entry.live.quantity) || 0);
  }
  return ordered;
}

/** everything the families of these orders say and have posted, on the caller's transaction: four reads, however many orders */
async function readFamilies(db, entity_id, roots) {
  const { refOf } = require('./stock-from-chit');
  const papers = (await db.query(papersSql(), [entity_id, roots])).rows;
  const rows = (await db.query(ROWS_SQL, [entity_id, roots])).rows;
  const amendments = await require('./amend').listFor(entity_id, roots, db);
  const refs = papers.map((paper) => refOf(paper)).concat(rows.map(goRef));
  const posted = (await db.query(POSTED_SQL, [entity_id, [...new Set(refs.filter(Boolean))]])).rows;
  return { papers, rows, amendments, posted };
}

const orderFrom = (paper) => String(((paper.business_json || {}).order || {}).from || '');
const againstOf = (paper) => String(((paper.business_json || {}).against || {}).chit_id || '');
/** one order's own papers and delivery rows, out of what was read for several */
function familyIn(read, root) {
  const bills = new Set(read.papers.filter((paper) => orderFrom(paper) === root).map((paper) => paper.chit_id));
  const papers = read.papers.filter((paper) => paper.chit_id === root || orderFrom(paper) === root || againstOf(paper) === root || bills.has(againstOf(paper)));
  return { papers, rows: read.rows.filter((row) => row.chit_id === root) };
}

/** one family as read → { billed, sent, rows, ordered, posted, units, moved: the refs that already have a movement } */
function stateOf(read, root, ownPaper) {
  const { refOf } = require('./stock-from-chit');
  const { papers, rows } = familyIn(read, root);
  const state = said(papers, ownPaper);
  const order = papers.find((paper) => paper.chit_id === root);
  state.ordered = orderedOf(order, read.amendments.get(root));
  state.rows = new Map();
  for (const row of rowsForBills(rows, order, state.bills)) {
    addTo(state.rows, row.item_id, Number(row.quantity));
    noteUnit(state.units, row.item_id, row.unit);
  }
  const refs = new Set(papers.map((paper) => refOf(paper)).concat(rows.map(goRef)));
  const posted = read.posted.filter((move) => refs.has(move.ref));
  state.posted = new Map();
  state.moved = new Set(posted.map((move) => move.ref));
  for (const move of posted) {
    addTo(state.posted, move.item_id, Number(move.qty));
    noteUnit(state.units, move.item_id, move.unit);
  }
  return state;
}

/** PURE: the movements netted against what the family says and has posted. A movement of a row (paper 'row') is already inside `sent`; a bill's or note's own quantity is added here */
function netted(wanted, state) {
  /* every call offers all the order's bill rows again: one that has its movement is done, and must not take what is owed from a new one */
  const open = wanted.filter((move) => !(move.paper === 'row' && state.moved.has(move.ref)));
  const owed = owedPerProduct(open, state);
  return open.map((move) => (named(move) ? withinOwed(move, owed, state.units.get(move.item_id)) : move));
}

/** what has been sent of one product: the notes, and the bill rows beside them only up to what was ordered */
function sentOf(item, noted, state) {
  const both = round3(noted + (state.rows.get(item) || 0));
  return state.ordered ? Math.max(noted, Math.min(state.ordered.get(item) || 0, both)) : both;
}

/** what the order's end state still owes of each product these movements name */
function owedPerProduct(wanted, state) {
  const totals = { billed: new Map(state.billed), sent: new Map(state.sent) };
  wanted.filter((move) => named(move) && move.paper !== 'row').forEach((move) => addTo(totals[move.paper === 'note' ? 'sent' : 'billed'], move.item_id, move.qty));
  const endState = (item) => Math.max(totals.billed.get(item) || 0, sentOf(item, totals.sent.get(item) || 0, state));
  return new Map(wanted.filter(named).map((move) => [move.item_id, Math.max(0, round3(endState(move.item_id) - (state.posted.get(move.item_id) || 0)))]));
}

/** one movement, taken out of what is still owed (`owed` is drawn down) */
function withinOwed(move, owed, units) {
  if (units && !units.has(unitOf(move.unit))) return skipped(move, 'other_unit', 'the other papers of this order count this product in another unit, so it was not added up');
  const taken = Math.min(move.qty, owed.get(move.item_id));
  owed.set(move.item_id, round3(owed.get(move.item_id) - taken));
  if (!taken) return skipped(move, 'already_left', 'these goods already left on another paper of this order');
  return taken === move.qty ? move : Object.assign({}, move, { qty: taken });
}
const skipped = (move, code, why) => ({ skip: true, item_id: move.item_id, line_ref: move.line_ref, code, why });

/**
 * netMoves(db, entity_id, wanted) → the movements to post, on the caller's transaction, under the shop + order lock (lib/order-billing's key). Nothing named: `wanted` as it came, no read.
 * A family that cannot be read is unreadFamily's answer, below.
 */
async function netMoves(db, entity_id, wanted) {
  const first = wanted.find(named);
  if (!first || !UUID_RE.test(first.family)) return wanted; /* what a paper names that is no id of a chit is no order */
  try {
    if (!(await ready())) return wanted;
  } catch (error) {
    return unreadFamily(first, wanted, error);
  }
  await db.query('SAVEPOINT handover');
  try {
    const root = (await rootsOf(db, entity_id, [first.family])).get(first.family);
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [entity_id + ':' + root]); /* one lock for every paper of the order */
    const out = netted(wanted, stateOf(await readFamilies(db, entity_id, [root]), root, first.paper_id));
    await db.query('RELEASE SAVEPOINT handover');
    return out;
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT handover');
    return unreadFamily(first, wanted, error);
  }
}

/**
 * THE ONE RULE for a family that cannot be read. A bill the sweep will find again (lib/stock-sweep) throws: nothing is posted and it stays counted open until a pass reads it. A bill's delivery rows
 * post nothing. A despatch note and a bill without a number post as they came: nothing looks for them again. The last two are logged by name, so nothing is lost silently.
 */
function unreadFamily(first, wanted, error) {
  if (first.swept) throw error;
  const rows = first.paper === 'row';
  const what = rows ? 'the delivery rows (' + wanted.map((move) => move.ref).join(', ') + ') post nothing' : 'the ' + first.paper + ' ' + first.ref + ' is posted as it came';
  logger.fellBack('stock-handover: the papers of order ' + first.family + ' could not be read — ' + what, error);
  return rows ? [] : wanted;
}

/** every stock line of the netted paper had already left (a line in another unit is not accounted for) */
const allLeft = (lines) => lines.every((move) => move.skip && move.code !== 'other_unit') && lines.some((move) => move.code === 'already_left');

/**
 * for the sweep's count: which of these papers had every stock line leave already on another paper of its order → Set of chit ids. The post's own netting answers. ONE read for all their orders,
 * no lock, nothing written
 */
async function leftElsewhere(entity_id, chits, withEntity) {
  const { movementsFor } = require('./stock-from-chit');
  const asked = chits.map((chit) => {
    const wanted = movementsFor(chit);
    return { chit, wanted, family: String((wanted.find(named) || {}).family) };
  }).filter((one) => UUID_RE.test(one.family));
  if (!asked.length || !(await ready())) return new Set();
  return withEntity(entity_id, async (db) => {
    const roots = await rootsOf(db, entity_id, [...new Set(asked.map((one) => one.family))]);
    const read = await readFamilies(db, entity_id, [...new Set(roots.values())]);
    const gone = asked.filter((one) => allLeft(netted(one.wanted, stateOf(read, roots.get(one.family), String(one.chit.chit_id)))));
    return new Set(gone.map((one) => one.chit.chit_id));
  });
}

/** the movements of the delivery rows of one order that were written for bills; each row has its own ref, so it moves once */
function rowMovements(order_id, rows, order) {
  const all = new Set(rows.map(billOfRow).filter(Boolean));
  return rowsForBills(rows, order, all).map((row) => ({
    item_id: row.item_id, reason: 'sale', qty: Number(row.quantity), unit: row.unit || null, ref: goRef(row), line_ref: row.line_id, at: row.delivered_at || null, family: order_id, paper: 'row'
  })).filter((move) => move.qty > 0);
}

/** after delivery rows are recorded for a bill: post what the order's end state still owes. NEVER THROWS: the rows are recorded and stand */
async function postBilledRows(entity_id, order_id, opts) {
  try {
    if (!(await ready())) return;
    const { withEntity } = require('../db');
    const wanted = await withEntity(entity_id, async (db) => {
      const rows = (await db.query(ROWS_SQL, [entity_id, [String(order_id)]])).rows;
      if (!rows.some(billOfRow)) return [];
      const order = (await db.query('SELECT line_items FROM chit_detail WHERE entity_id = $1 AND chit_id = $2::uuid LIMIT 1', [entity_id, String(order_id)])).rows[0];
      return rowMovements(String(order_id), rows, order);
    });
    if (wanted.length) await require('./stock-from-chit').postMovements(entity_id, wanted, withEntity, opts);
  } catch (error) {
    logger.fellBack('stock-handover postBilledRows: the rows are recorded; their stock post failed — pending', error);
  }
}

/** a header row as an answer carries it: without the two columns b978 adds, which only repeat business_json */
function ownColumns(header) {
  if (!header) return header;
  const { order_from, against_chit, ...own } = header;
  return own;
}

/** why a post moved nothing because another paper of the order had already taken the goods out → { why }, else nothing to add */
function saidAlready(posted, skippedLines) {
  const nothing = !posted.moved && !posted.duplicate && !posted.failed.length;
  return nothing && skippedLines.some((move) => move.code === 'already_left') ? { why: 'these goods already left on another paper of this order' } : {};
}

module.exports = { ready, saidAlready, beforeLinks, ownColumns, netMoves, netted, leftElsewhere, rowMovements, postBilledRows, billOfRow };
