/* lib/order-billing.js — what of an order is billed and what is left, and what a saved bill adds to "delivered"
   OWNER     cb-orders
   OWNS      billed and not yet billed per order line, by quantity (linesToBill) · the bill number a delivery body names (billedNo) · one order for the counter whatever has been delivered (orderForBilling) · the delivery rows a saved bill adds (owedRows)
   FLOW      order lines + live bills naming the order − bills credited in full -> billed · unbilled · billed over -> rows max(0, min(billed, ordered) − delivered)
   CARD      02-tasks-orders-and-workflow/open-orders-queue
   RISK      money
   CALLED BY routes/till.js GET /tasks?id= · routes/chits.js deliver-lines ({ billed })
*/
'use strict';
const { withEntity } = require('../db');
const select = require('./select');
const deliverline = require('./deliverline');
const openOrders = require('./open-orders');
const { textOf } = require('./input-hygiene');
const { NOT_WITHDRAWN_SQL } = require('./counter-bill');
const { earlierNotes } = require('./credit-cap');
const cost = require('./cost');
const { UUID_RE } = require('./trace');
const pageLimit = require('./page-limit');

const { round3 } = deliverline;
const itemOf = (line) => (line.item_data && line.item_data.item_id) || line.item_id || null;
const unitOf = (line) => String(line.unit || 'piece').trim().toLowerCase();
const nameOf = (line) => String(line.particulars || line.name || '').trim().toLowerCase();
/** the order line a bill line was made from, when the counter carried it */
const orderLineIdOf = (line) => line.order_line_id || (line.item_data && line.item_data.order_line_id) || null;

/**
 * the order lines a bill line may count against, best first: the line it names; else the same product (no product: the same name and unit), those at its price before the rest, then in the order's own sequence
 */
function candidatesFor(lines, billLine) {
  const named = lines.find((line) => String(line.line_id) === String(orderLineIdOf(billLine)));
  if (named) return [named];
  const item = itemOf(billLine);
  const same = lines.filter((line) =>
    item ? String(line.item_id) === String(item) : !line.item_id && nameOf(line) === nameOf(billLine) && unitOf(line) === unitOf(billLine)
  );
  const atPrice = (line) => line.rate != null && Number(line.rate) === Number(billLine.price);
  return same.filter(atPrice).concat(same.filter((line) => !atPrice(line)));
}

/** one bill line onto the order lines: same unit only (another unit is kept to be said, never subtracted); what is over the order stays on the first line */
function countBillLine(lines, billLine) {
  const candidates = candidatesFor(lines, billLine);
  if (!candidates.length) return;
  const sameUnit = candidates.filter((line) => unitOf(line) === unitOf(billLine));
  if (!sameUnit.length) return void candidates[0].billed_other.push({ quantity: Number(billLine.quantity) || 0, unit: billLine.unit || 'piece' });
  let left = Number(billLine.quantity) || 0;
  for (const line of sameUnit) {
    const take = Math.min(left, Math.max(0, round3(line.ordered - line.billed)));
    line.billed = round3(line.billed + take);
    left = round3(left - take);
  }
  if (left > 0) sameUnit[0].billed = round3(sameUnit[0].billed + left);
}

/** quantities by product (or name), of one document's lines or several documents' */
function quantitiesOf(lines) {
  const totals = new Map();
  for (const line of lines || []) {
    const key = itemOf(line) ? String(itemOf(line)) : nameOf(line);
    totals.set(key, round3((totals.get(key) || 0) + Math.abs(Number(line.quantity) || 0)));
  }
  return totals;
}

/** is this bill credited in full: every quantity on it has come back on its credit notes (a price reduction moves no quantity) */
function creditedInFull(billLines, creditLines) {
  const back = quantitiesOf(creditLines);
  const sold = [...quantitiesOf(billLines)].filter(([, quantity]) => quantity > 0);
  return sold.length > 0 && sold.every(([key, quantity]) => (back.get(key) || 0) >= quantity);
}

/**
 * PURE. orderLines' lines + the bills [{ lines, credited }] → each line with billed · unbilled · billed_over · delivered · billed_other · to_bill (the only quantity that may
 * be billed now; on a CLOSED order closedLines below: what was delivered, never above ordered, less what is billed). A bill credited in full counts nothing here.
 */
function linesToBill(orderLines, bills) {
  const lines = orderLines.map((line) => Object.assign({}, line, { billed: 0, billed_other: [] }));
  bills.filter((bill) => !bill.credited).forEach((bill) => (bill.lines || []).forEach((billLine) => countBillLine(lines, billLine)));
  return lines.map((line) =>
    Object.assign(line, { delivered: line.moved, unbilled: Math.max(0, round3(line.ordered - line.billed)), billed_over: Math.max(0, round3(line.billed - line.ordered)) })
  ).map((line) => Object.assign(line, { to_bill: line.unbilled }));
}

/** the lines of a CLOSED order: every figure as on an open one, `to_bill` from the delivered quantities (lib/order-left leftOf) */
function closedLines(orderLines, bills) {
  const left = require('./order-left').leftOf(orderLines, bills);
  return linesToBill(orderLines, bills).map((line, position) => Object.assign(line, { to_bill: left[position].left }));
}
/* on a SALE order my own copy is the seller's; the sender or every other party is the buyer */
const closedSaid = (shut) => ({ why: shut.status, side: shut.by === 'own' ? 'seller' : 'buyer', by_name: shut.name, at: shut.at });

/** PURE. what a saved bill adds to "delivered": per line, what is billed (never past what was ordered) and not yet delivered */
const owedOf = (lines) =>
  lines
    .map((line) => ({ line_id: line.line_id, unit: line.unit, quantity: round3(Math.min(line.billed, line.ordered) - line.delivered) }))
    .filter((row) => row.quantity > 0);

/** the lines of the live credit notes against these bills: Map(bill chit_id → lines). WHICH note is a bill's is credit-cap's earlierNotes: by the bill's id, or, only for a note carrying no id, by number on the bill's own till */
async function creditLinesOf(db, entity_id, bills) {
  const noteBills = new Map();
  for (const bill of bills) {
    const notes = await earlierNotes(db, entity_id, { chit_id: bill.chit_id, bill_no: bill.no, till_id: bill.till_id }, null);
    notes.forEach((note) => noteBills.set(String(note.chit_id), bill.chit_id));
  }
  const byBill = new Map();
  if (!noteBills.size) return byBill;
  const found = await db.query('SELECT chit_id, line_items FROM chit_detail WHERE entity_id = $1 AND chit_id = ANY($2::uuid[])', [entity_id, [...noteBills.keys()]]);
  found.rows.forEach((row) => {
    const bill = noteBills.get(String(row.chit_id));
    byBill.set(bill, (byBill.get(bill) || []).concat(row.line_items || []));
  });
  return byBill;
}

/** the live bills naming these orders, each with its credit notes read: Map(order id → [{ chit_id, no, lines, credited }]) */
async function billsOfOrders(db, entity_id, order_ids) {
  const bills = await db.query(
    `SELECT h.chit_id, h.business_json -> 'order' ->> 'from' AS order_id, h.business_json ->> 'bill_no' AS no, upper(COALESCE(h.business_json -> 'till' ->> 'id', '')) AS till_id, d.line_items
       FROM chit_header h LEFT JOIN chit_detail d ON d.chit_id = h.chit_id AND d.entity_id = h.entity_id
      WHERE h.entity_id = $1 AND h.chit_id IN (SELECT chit_id FROM chit_header WHERE entity_id = $1 AND ${openOrders.billNames('ANY($2::text[])')}) ${NOT_WITHDRAWN_SQL}`,
    [entity_id, order_ids.map(String)]
  );
  const credits = await creditLinesOf(db, entity_id, bills.rows);
  const out = new Map(order_ids.map((id) => [String(id), []]));
  bills.rows.forEach((bill) => (out.get(String(bill.order_id)) || []).push({ chit_id: bill.chit_id, no: bill.no, lines: bill.line_items || [], credited: creditedInFull(bill.line_items, credits.get(bill.chit_id)) }));
  return out;
}
const billsOfOrder = async (db, entity_id, order_id) => (await billsOfOrders(db, entity_id, [order_id])).get(String(order_id));

/** my copy of one SALE order with its live lines and its bills: { head, business, lines, bills } · null when it is not mine, not an order, or not a sale of mine */
async function saleOrder(db, entity_id, order_id, heads) {
  const found = await db.query(
    `SELECT h.business_json, d.line_items FROM chit_header h LEFT JOIN chit_detail d ON d.chit_id = h.chit_id AND d.entity_id = h.entity_id WHERE h.entity_id = $1 AND h.chit_id = $2 LIMIT 1`,
    [entity_id, order_id]
  );
  const detail = found.rows[0] || {},
    business = detail.business_json || {};
  const head = business.bill_no ? null : heads.find((one) => openOrders.sideOf(one, business) === 'sell');
  if (!head) return null;
  const progress = await deliverline.progressMany(entity_id, [order_id], db);
  const bills = await billsOfOrder(db, entity_id, order_id);
  const orderLines = openOrders.orderLines(order_id, detail.line_items, progress && progress.get(String(order_id)));
  return { head, business, bills, orderLines, lines: linesToBill(orderLines, bills) };
}

const headsOf = (entity_id, order_id) => select.rows(entity_id, { purpose: 'order', chit_id: order_id });

/** nothing left to bill · open (closed is rail-status closedFor, asked by the caller: ORD-107) */
function stateOf(lines) {
  return lines.some((line) => line.unbilled > 0) ? 'open' : 'nothing_left';
}

/** ONE order for the counter's "Bill it", delivered or not: { state: 'open' | 'nothing_left' | 'closed' | 'not_found', tasks, bills } */
async function orderForBilling(entity_id, order_id, blind) {
  const heads = await headsOf(entity_id, order_id);
  return withEntity(entity_id, async (db) => {
    const order = heads.length ? await saleOrder(db, entity_id, order_id, heads) : null;
    if (!order) return { state: 'not_found', tasks: [], bills: [] };
    const shut = await require('./rail-status').closedFor(db, entity_id, order_id); /* ORD-107: closed is the rail's one question, not only my own copy */
    const task = openOrders.taskOf(order.head, order.business, shut ? closedLines(order.orderLines, order.bills) : order.lines);
    const tasks = await openOrders.tasksForReader(db, entity_id, heads, [task], blind, 'despatch');
    const answer = { state: shut ? 'closed' : stateOf(order.lines), tasks, bills: order.bills.map(({ chit_id, no, credited }) => ({ chit_id, no, credited })) };
    return shut ? Object.assign(answer, { closed: closedSaid(shut) }) : answer;
  });
}

/* its own read: the open list (lib/open-orders) leaves closed orders out in the database; the same window, 120 days and 300 orders */
const LIST_DAYS = 120, LIST_ROWS = 300;

/** my cancelled SALE orders that still have something to bill → { total, tasks } (the tasks as the open list's, with `closed`, cut at the limit); bills and deliveries are read for all of them at once */
async function toBillTasks(entity_id, limit, blind) {
  const since = new Date(Date.now() - LIST_DAYS * 24 * 3600 * 1000).toISOString();
  const heads = await select.rows(entity_id, { purpose: 'order', since, limit: LIST_ROWS, own_bills: false });
  if (!heads.length) return { total: 0, tasks: [] };
  return withEntity(entity_id, async (db) => {
    const gate = require('./order-left');
    const found = await db.query('SELECT chit_id, business_json FROM chit_header WHERE entity_id = $1 AND chit_id = ANY($2::uuid[])', [entity_id, heads.map((head) => head.chit_id)]);
    const business = new Map(found.rows.map((row) => [String(row.chit_id), row.business_json || {}]));
    const of = (head) => business.get(String(head.chit_id)) || {};
    const sales = heads.filter((head) => !of(head).bill_no && openOrders.sideOf(head, of(head)) === 'sell');
    const closed = gate.closedFrom((await db.query(gate.PARTIES_SQL, [entity_id, sales.map((head) => head.chit_id)])).rows, entity_id);
    const cancelled = sales.filter((head) => (closed.get(String(head.chit_id)) || {}).status === 'cancelled');
    const read = await gate.linesLeftMany(db, entity_id, cancelled.map((head) => head.chit_id));
    const tasks = cancelled.flatMap((head) => {
      const its = read.get(String(head.chit_id)), lines = closedLines(its.orderLines, its.bills);
      if (!lines.some((line) => line.to_bill > 0)) return [];
      return [Object.assign(openOrders.taskOf(head, of(head), lines), { closed: closedSaid(closed.get(String(head.chit_id))) })];
    });
    return { total: tasks.length, tasks: await openOrders.tasksForReader(db, entity_id, sales, tasks.slice(0, limit), blind, 'despatch') }; /* total = all that are owed, before the cut */
  });
}

/** GET /tasks?id=, the whole answer: that ONE sale order, delivered or not, with what is billed on each line · GET /tasks?kind=to_bill, the list above */
async function answerFor(req, entity_id) {
  if (req.query.id === undefined) {
    const limit = pageLimit.limitOf(req.query.limit, 40, 100);
    const { total, tasks } = await toBillTasks(entity_id, limit, await cost.isCostBlind(req, entity_id));
    return { kind: 'to_bill', count: tasks.length, tasks, total, page: 1, limit };
  }
  const id = textOf(req.query.id, { field: 'id' });
  const found = UUID_RE.test(id) ? await orderForBilling(entity_id, id, await cost.isCostBlind(req, entity_id)) : { state: 'not_found', tasks: [], bills: [] };
  return Object.assign({ kind: 'despatch', count: found.tasks.length, total: found.tasks.length, page: 1, limit: 1 }, found);
}

/** a refusal that reaches the caller as it is written */
const refusal = (status, message, code) => Object.assign(new Error(message), { status }, code ? { refused: true, body: { error: 'Bill not recorded', message, code } } : {});

/** `{ billed }` of a delivery body: the bill number, or null when the body has no `billed`. 400 beside `rows` (they were dropped unsaid), and for an empty one (its waiting refusal would be tried for ever) */
function billedNo(body) {
  if (body.billed === undefined) return null;
  if (['rows', 'line_id', 'quantity'].some((key) => body[key] !== undefined)) throw refusal(400, 'Send either billed or rows, not both.'); /* a line beside billed would be dropped without a word */
  const billNo = textOf(body.billed, { field: 'billed' });
  if (!billNo) throw refusal(400, 'billed must be the number of the bill.');
  return billNo;
}

/** the number's own answer when it is not a bill of this order: not there yet → refused (the till sends again); another order's → a last answer; null = go on */
async function notOfThisOrder(db, ids, order, billNo) {
  const named = (await db.query(BILL_NUMBERED_SQL, [ids.entity_id, billNo])).rows;
  if (!named.length) {
    if (!order) throw refusal(400, 'This is not a sale order of this shop.');
    throw refusal(409, 'Bill ' + billNo + ' for this order has not arrived yet. It will be marked when it has.', 'BILL_NOT_RECORDED');
  }
  if (!named.some((bill) => String(bill.order_id) === String(ids.order_id))) return nothing('DELIVERY_BILL_OTHER_ORDER', 'Bill ' + billNo + ' is for another order, so nothing is marked delivered here.');
  return null;
}
/** on a closed order the rows go by the BILL. A marked bill adds nothing; one made before the cancel adds what is missing, on the closed copy too */
async function closedRows(db, ids, billNo, order, shut) {
  const marked = (await db.query(BILL_MARKED_SQL, [ids.entity_id, billNo, ids.order_id])).rows.length > 0;
  const missing = !marked && order ? owedRowsOf(order, billNo) : [];
  if (missing.length) return Object.assign(missing, { madeBefore: true });
  return nothing('DELIVERY_ORDER_CANCELLED', 'The order was ' + (shut.status === 'rejected' ? 'turned down' : 'cancelled') + ', so nothing more is marked delivered for bill ' + billNo + '.');
}

/**
 * the delivery rows a saved bill adds, worked out inside the delivery's own transaction: one order at a time (a lock), and once per bill number (the client_ref replay key).
 * A bill the server has not received yet is refused 409 BILL_NOT_RECORDED, a WAITING code: the counter keeps its line and sends it again by itself.
 * ORD-109 · ORD-107: a bill that can never add a row (withdrawn, naming another order, or an order closed since) gets a LAST answer: no rows, and a warning says why.
 */
async function owedRows(entity_id, order_id, billNo) {
  const heads = await headsOf(entity_id, order_id); /* its own connection: read before the delivery's transaction opens */
  return async (db) => {
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [entity_id + ':' + order_id]);
  const order = await saleOrder(db, entity_id, order_id, heads);
  const mine = !!order && order.bills.some((bill) => bill.no === billNo);
  const ids = { entity_id, order_id };
  const other = mine ? null : await notOfThisOrder(db, ids, order, billNo);
  if (other) return other;
  /* asked before any row is written, so a closed order is answered once and never tried for ever on the closed-copy refusal */
  const shut = await require('./rail-status').closedFor(db, entity_id, order_id, { deliveries: true });
  if (shut) return closedRows(db, ids, billNo, mine ? order : null, shut);
  return mine ? owedRowsOf(order, billNo) : nothing('DELIVERY_BILL_WITHDRAWN', 'Bill ' + billNo + ' was withdrawn, so nothing is marked delivered for it.');
  };
}
/* no rows, and why they never will be */
const nothing = (code, detail) => Object.assign([], { warnings: [{ code, detail, field: 'billed' }] });
const owedRowsOf = (order, billNo) => owedOf(order.lines).map((row) => Object.assign({ reference: billNo, note: 'billed', client_ref: 'billed:' + billNo }, row));
const BILL_MARKED_SQL = `SELECT 1 FROM chit_header WHERE entity_id = $1 AND sender_entity_id = $1 AND business_json ->> 'bill_no' = $2 AND business_json -> 'order' ->> 'from' = $3 AND business_json -> 'order_closed' IS NOT NULL LIMIT 1`; /* this order's bill: the number alone could be an older order's */
/* any bill of MINE under this number, withdrawn ones too: a supplier numbers his bills the same way (C1/26-27/0001), so his is never taken for mine */
const BILL_NUMBERED_SQL = `SELECT business_json -> 'order' ->> 'from' AS order_id FROM chit_header WHERE entity_id = $1 AND sender_entity_id = $1 AND business_json ->> 'bill_no' = $2 AND COALESCE(role, '') <> 'Draft'`;
/** what a delivery call records: the rows it brought, or, for { billed }, what that bill adds (owedRows) */
const rowsToRecord = (entity_id, order_id, body, billed) => (billed ? owedRows(entity_id, order_id, billed) : body.rows || body);

module.exports = { linesToBill, owedOf, creditedInFull, billsOfOrder, billsOfOrders, orderForBilling, answerFor, billedNo, owedRows, rowsToRecord };
