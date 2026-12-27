'use strict';
// lib/cost-write.js — what a cost-blind co-assist may WRITE on a chit (RAIL-147): the amend and reprice doors. Door-side only: nothing here writes a row.
//
// OWNS      sideOf (the side for the WRITING shop: lib/cost-view costSideOf over ONE small header read and ONE role read) · lockedLines (the stored lines under FOR UPDATE, by
//           line_id and, through the frozen payload replayed over the amendments, by line_index) · storedFor (the stored line an edit names; both keys must agree) · moneyKeysOf
//           (the money keys ONE replacement line would SET or CHANGE against its stored line) · insideDoor (the door, INSIDE amend.record's transaction) · recordAmend · repriceOpts · hideAmendments · carryFromSource / verifySourceCarry / hideSendAnswer (RAIL-149: a SOURCE chit's stored line money carried for a blind sender)
// CALLED BY routes/chits.js — POST /:chit_id/amend (recordAmend in place of amend.record) · POST /:chit_id/reprice (repriceOpts) · POST /send sendSourceCarry + sendWrite (carryFromSource, verifySourceCarry); the refusal is the 403 COST_BLIND body of
//           lib/cost writeRefusal (the PATCH /products precedent: code · blocked = key names, never values), thrown as a refusal with its body — lib/chits-contract faultOf answers it
// FLOW      blind? (ONE can_see_costs read: the owner and a paired counter pay nothing) ──▶ amend.record(…, inside = insideDoor) ──▶ IN ITS TRANSACTION: side, the lines FOR UPDATE
//           ──▶ 'sell': as today ──▶ else per edit, the money keys it would set or change against the stored line (a re-sent equal price is not a change; an omitted or null
//           price is carried) ──▶ any → ONE 403 naming every such key, the transaction ends with nothing written ──▶ none → the carried lines are what record writes, and the
//           answer's lines are pruned to LINE_KEEP; reprice: 403 (preview too — it computes and answers prices by definition)
// CARD      01-rail-core-the-chit/chits-routes
//
// ⚠️ THE STORED LINE DECIDES, NEVER THE CLIENT — AND IT IS READ UNDER THE LOCK THAT WRITES IT. After RAIL-146 a blind reader never sees the price, so the amend screen re-sends
// a line WITHOUT one; an amendment is a full replacement line (lib/amend writeLine), so before this file that wrote NULL over the supplier's rate (#549's lesson in another
// coat). The price is read with SELECT … FOR UPDATE inside amend.record's own transaction (cb-security, #568: a read in a second transaction is the CAT-238 lost update — an
// owner's reprice landing in between would be overwritten by the stale carry). The side is the reader's own (RAIL-146): a sale stays as it was, anything not positively a sale
// is gated. amend writes the LIVE row by line_id (writeLine) and the audit row by both keys, so line_id is the key; an edit naming only line_index is resolved through the
// frozen payload replayed over the amendments (the overlay lib/amend liveSet reads, which is exactly what an erased price would have fallen out of); an edit whose two keys
// name different lines is refused 400 rather than carrying one line's price onto another.
const cost = require('./cost');
const costView = require('./cost-view');
const amend = require('./amend');
const booksStore = require('./books-store');
const { withEntity } = require('../db');
const deliverline = require('./deliverline');
const { round: roundMoney } = require('./money');
const log = require('./logger');

/** the header columns the side needs: small, never the whole business_json (a frozen invoice is large) */
const SIDE_SQL = `SELECT ch.purpose, ch.sender_entity_id, ch.all_recipients, ${costView.smallBusinessJsonSql('ch')} AS business_json FROM chit_header ch WHERE ch.chit_id = $1 AND ch.entity_id = $2`;
/** the live rows, LOCKED for this transaction (the owner's concurrent reprice waits, or we read what it wrote); pre-b142 there is no table and no row. $1 shop, $2 chit */
const LINES_FOR_UPDATE = 'SELECT line_id, seq, price FROM chit_line WHERE entity_id = $1 AND chit_id = $2 ORDER BY seq, line_id FOR UPDATE';
/** the frozen payload, LOCKED (a chit with no line rows is serialised on its detail row). $1 shop, $2 chit */
const DETAIL_FOR_UPDATE = 'SELECT line_items FROM chit_detail WHERE entity_id = $1 AND chit_id = $2 LIMIT 1 FOR UPDATE';
const notMigrated = (e) => e && (e.code === '42P01' || e.code === '42703');
/** what a blind actor may still do on the line, said in the refusal */
const AMEND_MAY = 'You can change the item, the quantity and the unit';
const REPRICE_MAY = 'A reprice sets prices';
const MISMATCH = amend.MISMATCH;
const isObject = (value) => !!value && typeof value === 'object';

/** the 403 body a cost-blind co-assist gets (lib/cost writeRefusal's shape: code COST_BLIND, blocked = key names, never values), thrown as a refusal with its body */
function costBlindRefusal(blocked, allowed) {
  const body = {
    error: 'Not permitted',
    code: 'COST_BLIND',
    blocked,
    message: 'Your access does not include cost or price. ' + allowed + '; the account owner can grant "Sees costs" in Co-assists to change: ' + blocked.join(', ') + '.'
  };
  return Object.assign(new Error(body.message), { status: 403, refused: true, code: body.code, body });
}
/** sideOfCopy(db, shopId, copy) → 'buy' | 'sell' | 'unknown' for a copy in hand ({ purpose, sender_entity_id, all_recipients, business_json }): the counterparty's role on THIS shop's lists, then lib/cost-view costSideOf */
async function sideOfCopy(db, shopId, copy) {
  const party = costView.counterpartyOf(copy, shopId);
  const role = party ? (await booksStore.partiesOn(db, shopId, [party])).get(party) || null : null;
  return costView.costSideOf(copy, shopId, role);
}
/** sideOf(db, shopId, chitId) → 'buy' | 'sell' | 'unknown' for the writing shop, on the caller's connection; a missing header or a failed read is unknown (gated) */
async function sideOf(db, shopId, chitId) {
  try {
    const header = (await db.query(SIDE_SQL, [chitId, shopId])).rows[0];
    return header ? await sideOfCopy(db, shopId, header) : 'unknown';
  } catch (failure) {
    log.fellBack('cost-write: a blind writer\'s side read failed — the side is unknown and the door is shut to money', failure);
    return 'unknown';
  }
}
/** the rows of one locked statement ($1 shop, $2 chit); a table that is not there (pre-b142) is no rows */
async function lockedRows(db, sql, shopId, chitId) {
  try {
    return (await db.query(sql, [shopId, chitId])).rows;
  } catch (failure) {
    if (notMigrated(failure)) return [];
    throw failure;
  }
}
/** the price of a line as a number, null when it has none or the line is gone */
const priceOf = (line) => (!line || line.price == null ? null : Number(line.price));
/**
 * lockedLines(db, shopId, chitId, prepared) → { byId, byIndex } — the stored lines under FOR UPDATE on THIS connection: the live rows by line_id ({ price } as stored); and,
 * unless every edit is a removal, the frozen payload replayed over the amendments by line_index ({ line_id of the original line, price of the live one }).
 */
async function lockedLines(db, shopId, chitId, prepared) {
  const rows = await lockedRows(db, LINES_FOR_UPDATE, shopId, chitId);
  const byId = new Map(rows.map((row) => [String(row.line_id), { price: priceOf(row) }]));
  if (!prepared.some((item) => item.line !== null)) return { byId, byIndex: new Map() };
  const detail = await lockedRows(db, DETAIL_FOR_UPDATE, shopId, chitId);
  const overlay = amend.liveSet((detail[0] && detail[0].line_items) || [], (await amend.list(shopId, chitId, db)).amendments);
  const byIndex = new Map(overlay.map((entry) => [entry.index, { line_id: entry.original && entry.original.line_id ? String(entry.original.line_id) : null, price: entry.removed ? null : priceOf(entry.live), quantity: entry.removed ? null : entry.live.quantity }]));
  return { byId, byIndex };
}
/**
 * storedFor(locked, item) → the stored line a prepared edit names ({ price }, or null when the chit has no such line): by line_id (the key amend writes the live row by), else by
 * line_index through the overlay. Both given and naming different lines → a 400 refusal (a carry across lines is the hazard this guards).
 */
function storedFor(locked, item) {
  const byIndex = locked.byIndex.get(item.idx) || null;
  if (!item.line_id) return byIndex;
  if (byIndex && byIndex.line_id && byIndex.line_id !== String(item.line_id)) throw Object.assign(new Error(MISMATCH), { status: 400 });
  return locked.byId.get(String(item.line_id)) || byIndex;
}
/** is the price sent the stored line's own, to the money unit's rounding? (a re-sent figure is not a change); no stored price means any figure is a set */
function samePrice(sent, stored) {
  if (!stored || stored.price == null || sent == null || !Number.isFinite(Number(sent))) return false;
  return roundMoney(Number(sent)) === roundMoney(Number(stored.price));
}
/** every money key at ANY depth below a key that is not itself money (a picker's ref, a lot) */
function deepMoneyKeys(value, found) {
  if (!isObject(value)) return;
  Object.keys(value).forEach((key) => (costView.isMoneyKey(key) ? found.add(key) : deepMoneyKeys(value[key], found)));
}
/**
 * moneyKeysOf(line, stored) → the money keys ONE replacement line AS SENT would SET or CHANGE on a cost-side chit (lib/cost-view isMoneyKey at any depth: price, total, rate,
 * discount, the cost names …), except a top-level `price` equal to the stored line's, and a null price (carried). A removal (null) and a line with no money key answer [].
 * Judged on the line AS SENT, not the cleaned one: lib/amend clean keeps only LINE_FIELDS, and the refusal must name what was sent.
 */
function moneyKeysOf(line, stored) {
  if (!isObject(line)) return [];
  const found = new Set();
  Object.keys(line).forEach((key) => {
    if (!costView.isMoneyKey(key)) return deepMoneyKeys(line[key], found);
    if (key === 'price' && (line.price === null || samePrice(line.price, stored))) return;
    found.add(key);
  });
  return Array.from(found);
}
/** the prepared edit's line with the stored price carried when the client sent none (undefined or null) — re-cleaned by lib/amend clean, the one place a line's total is computed */
function priceCarried(item, sentEdits, stored) {
  if (item.line === null || item.line.price !== undefined || !stored || stored.price == null) return item.line;
  return amend.clean(Object.assign({}, sentEdits.line, { price: stored.price }));
}
/**
 * insideDoor(db, shopId, chitId, prepared, sentEdits, door) → prepared — the amend door for a blind actor, run INSIDE amend.record's transaction (its `inside` step), before anything
 * is written: the side and the stored lines are read on this connection under FOR UPDATE; a sale leaves the edits as they are; on a cost side every edit is judged against its
 * stored line (a money key it would set or change → ONE 403 naming every such key across the batch, the transaction ends with nothing written), else each omitted price is
 * carried in place and door.hide says the answer is to be pruned.
 */
async function insideDoor(db, shopId, chitId, prepared, sentEdits, door) {
  if ((await sideOf(db, shopId, chitId)) === 'sell') return prepared;
  const locked = await lockedLines(db, shopId, chitId, prepared);
  const stored = prepared.map((item) => storedFor(locked, item));
  const blocked = new Set();
  prepared.forEach((item, position) => moneyKeysOf(sentEdits[position].line, stored[position]).forEach((key) => blocked.add(key)));
  if (blocked.size) throw costBlindRefusal(Array.from(blocked), AMEND_MAY);
  prepared.forEach((item, position) => {
    item.line = priceCarried(item, sentEdits[position], stored[position]);
  });
  door.hide = true;
  return prepared;
}
/** the amendments as a blind actor on a cost-side chit reads them back: lib/cost-view's own spec for amendments[] (the line by LINE_KEEP, no typed reason) — on a COPY */
function hideAmendments(out) {
  const copy = structuredClone(out);
  cost.dropCostKeys(copy);
  costView.prune(copy.amendments, costView.ANSWER_KEEP.amendments);
  return copy;
}
/**
 * recordAmend(req, shopId, chitId, edits, writer) → amend.record's answer — the door and the record in one call, so the route's line stays one line. For the owner, a
 * cost-allowed actor and an empty batch this IS amend.record (its answer byte for byte); a blind actor's record runs with insideDoor as its inside step, and a thrown refusal
 * (status 403 or 400, nothing written) reaches the route's faultOf.
 */
async function recordAmend(req, shopId, chitId, edits, writer) {
  const sentEdits = (Array.isArray(edits) ? edits : [edits]).filter(Boolean);
  if (!sentEdits.length || !(await cost.isCostBlind(req, shopId))) return amend.record(shopId, chitId, edits, writer);
  const door = { hide: false };
  const out = await amend.record(shopId, chitId, sentEdits, writer, (db, prepared) => insideDoor(db, shopId, chitId, prepared, sentEdits, door));
  return door.hide ? hideAmendments(out) : out;
}
/**
 * repriceOpts(req, shopId, chitId, opts) → opts — the reprice door: a reprice sets prices by definition (and its preview computes and answers them), so a cost-blind
 * co-assist is refused on any chit that is not positively the shop's sale; the owner, a cost-allowed actor and a sales chit pass with the options untouched.
 */
async function repriceOpts(req, shopId, chitId, opts) {
  const blind = await cost.isCostBlind(req, shopId);
  if (!blind) return opts;
  const refusal = repriceRefusal(blind, await withEntity(shopId, (db) => sideOf(db, shopId, chitId)));
  if (refusal) throw refusal;
  return opts;
}
/** repriceRefusal(blind, side) → the refusal the reprice door throws (a cost-blind co-assist on a chit that is not positively the shop's sale: 403 COST_BLIND), or null */
const repriceRefusal = (blind, side) => (blind && side !== 'sell' ? costBlindRefusal(['price'], REPRICE_MAY) : null);
/**
 * repriceVerdict(blind, header, shopId, party) → the chit read's `actions.reprice` for the cost step of the door: null when the door lets the reader through, else
 * { ok:false, why:'cost_blind', code:'COST_BLIND', say } with the door's own words. The side is the one the read already computed for a blind reader (costSideOf over the
 * counterparty's role from bundleExtras): no query, and nothing is said about the figures the blind read does not already hide.
 */
function repriceVerdict(blind, header, shopId, party) {
  const refusal = blind ? repriceRefusal(blind, costView.costSideOf(header, shopId, party)) : null;
  return refusal ? { ok: false, why: 'cost_blind', code: refusal.code, say: refusal.message } : null;
}

/* ── RAIL-149: a SOURCE chit's stored line money, carried for a cost-blind sender (today the source is the draft a send promotes: promote_draft_id) ───────────────────────────
   The blind screen never saw the price, so the resumed draft is re-sent WITHOUT one (the web sends 0, or null) and the send UPDATES the same chit's line_items. The stored
   line decides; the lines are read under FOR UPDATE and the send's own write transaction re-checks them (verifySourceCarry). A later source (a receipt sent against an order,
   RAIL-146c) widens carryFromSource by passing its own chit id: nothing in it is about drafts but the name of the id. */
/** what a blind sender may still do on the lines of a source, said in the refusal */
const SOURCE_MAY = 'You can change the item, the quantity and the unit of a line';
const SOURCE_SHIFTED = 'The lines are not the ones this draft was saved with (a line was moved or removed); open the draft again and send it from there.';
const SOURCE_NESTED = 'This draft holds a cost inside an item that this access cannot carry; ask the account owner to send it.';
const SOURCE_CHANGED = 'The draft changed while you were sending it. Open it again and send it from there.';
/** a refusal thrown as data (lib/knownerr thrownRefusal; the send step answers its body) with no money key to name */
const sourceRefusal = (status, code, message) => Object.assign(new Error(message), { status, refused: true, code, body: { error: 'Not sent', code, message } });
/** a figure: a number, or a numeric string, that is not zero. null, '', 0 and prose are NO figure — a blind screen has none to send, so the web's 0 stands for "empty" */
const isFigure = (value) => (typeof value === 'number' || typeof value === 'string') && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) !== 0;
const isEmptyFigure = (value) => !isObject(value) && !isFigure(value);
/** every key holding a figure under a money key (any depth below one; the whole subtree of a money key counts) */
function figuresIn(value, found, under) {
  Object.keys(value).forEach((key) => {
    const child = value[key];
    const money = under || costView.isMoneyKey(key);
    if (isObject(child)) figuresIn(child, found, money);
    else if (money && isFigure(child)) found.add(key);
  });
}
/** sentFigures(line, stored) → the money keys the line carries a real figure under, except a top-level figure equal to the stored line's own (a re-send, not a set) */
function sentFigures(line, stored) {
  const found = new Set();
  figuresIn(line, found, false);
  return Array.from(found).filter((key) => !(stored && stored[key] != null && samePrice(line[key], { price: stored[key] })));
}
/** the money keys BELOW the top level of a stored line (inside a non-money key, item_data included): a blind read strips them at any depth and the re-sent line cannot bring them back */
function nestedMoneyOf(line) {
  const found = new Set();
  const below = (holder) => Object.keys(holder).forEach((key) => { if (!costView.isMoneyKey(key) && key !== 'item_data' && isObject(holder[key])) deepMoneyKeys(holder[key], found); });
  below(line || {});
  if (isObject(line && line.item_data)) Object.keys(line.item_data).forEach((key) => { if (!costView.isMoneyKey(key) && isObject(line.item_data[key])) deepMoneyKeys(line.item_data[key], found); });
  return found;
}
/** the money of a stored line, the part a blind read hides: every money key it holds (price, total, discount …) and the cost keys of its item_data (unit_cost, landed …) */
function moneyOfLine(line) {
  const out = {};
  Object.keys(line || {}).forEach((key) => {
    if (costView.isMoneyKey(key) && line[key] != null) out[key] = line[key];
  });
  const data = isObject(line && line.item_data) ? line.item_data : {};
  const costs = Object.keys(data).filter((key) => costView.isMoneyKey(key));
  if (costs.length) out.item_data = Object.fromEntries(costs.map((key) => [key, data[key]]));
  return out;
}
/** the line's total after a carry: the stored total while the quantity is the stored one, else quantity x price less the discount (the price is the stored one) */
function totalAfterCarry(out, stored) {
  if (out.total == null || Number(out.quantity) === Number(stored.quantity) || !Number.isFinite(Number(out.price))) return out.total;
  return roundMoney(Number(out.quantity) * Number(out.price) - (Number(out.discount) || 0));
}
/** RAIL-146c: on a goods receipt an EMPTY money figure (the screen's 0 or null for what it could not see) is no figure: it is taken off the line, with item_data's, unless the stored line supplied one — so no 0 reaches rateOf */
function dropEmptyMoney(out, money) {
  Object.keys(out).forEach((key) => {
    if (costView.isMoneyKey(key) && isEmptyFigure(out[key]) && !(key in money)) delete out[key];
  });
  if (!isObject(out.item_data)) return;
  const kept = (money.item_data) || {};
  Object.keys(out.item_data).forEach((key) => {
    if (costView.isMoneyKey(key) && isEmptyFigure(out.item_data[key]) && !(key in kept)) delete out.item_data[key];
  });
}
/** carriedLine(line, stored) → a COPY of the sent line with every money key the sender left empty taken from the stored line (item_data's cost keys: the stored ones win) */
function carriedLine(line, stored, dropEmpty) {
  const out = Object.assign({}, line);
  const money = moneyOfLine(stored);
  Object.keys(money).forEach((key) => {
    if (key !== 'item_data' && isEmptyFigure(line[key])) out[key] = money[key];
  });
  if (money.item_data) out.item_data = Object.assign({}, isObject(line.item_data) ? line.item_data : {}, money.item_data);
  if (dropEmpty) dropEmptyMoney(out, money);
  if (out.total != null) out.total = totalAfterCarry(out, stored);
  return out;
}
const sameWords = (first, second) => String(first || '').trim().toLowerCase() === String(second || '').trim().toLowerCase();
/** the stored line at the sent line's position (it carried no id); another name there is a shifted list: 400, as RAIL-147 refuses two keys naming two lines */
function storedByPosition(stored, sent, position) {
  const byIndex = stored[position] || null;
  const renamed = byIndex && byIndex.particulars && sent.particulars && !sameWords(byIndex.particulars, sent.particulars);
  if (renamed) throw sourceRefusal(400, 'CHIT_BAD_REQUEST', SOURCE_SHIFTED);
  return byIndex;
}
/** the stored line a sent line_id names (null: an ADDED line); a line_index that names another stored line is refused 400 */
function storedById(stored, sent) {
  const byId = stored.find((line) => line && String(line.line_id) === String(sent.line_id)) || null;
  const named = Number.isInteger(sent.line_index) ? stored[sent.line_index] || null : null;
  if (byId && named && named !== byId) throw sourceRefusal(400, 'CHIT_BAD_REQUEST', MISMATCH);
  return byId;
}
/** sourceLineFor(stored, sentLine, position) → the stored line a sent line is: by its line_id first, else by its position; null for an added line */
function sourceLineFor(stored, sentLine, position, byId) {
  const sent = isObject(sentLine) ? sentLine : {};
  if (byId) return storedByOrderLine(stored, sent); /* a receipt: the order's own line id, in item_data, or nothing (an added line) — never a position */
  return sent.line_id ? storedById(stored, sent) : storedByPosition(stored, sent, position);
}
/** RAIL-146c: the order line a receipt line is against: the line_id the till sends in item_data (or on the line); null when it names none */
function storedByOrderLine(stored, sent) {
  const id = sent.line_id || (isObject(sent.item_data) && sent.item_data.line_id);
  return id ? stored.find((line) => line && String(line.line_id) === String(id)) || null : null;
}
/** the source's frozen lines (chit_detail.line_items) LOCKED on this connection; none when there is no row or no table */
async function storedSourceLines(db, shopId, sourceId, live) {
  if (!sourceId) return [];
  const rows = await lockedRows(db, DETAIL_FOR_UPDATE, shopId, sourceId);
  const frozen = rows[0] && Array.isArray(rows[0].line_items) ? rows[0].line_items : [];
  return live ? liveSourceLines(db, shopId, sourceId, frozen) : frozen;
}
/** the money of a frozen line once the live price is laid over it: the price, and a total made from that price when the price moved (an old total over a new price would be two answers) */
function repricedTo(line, price) {
  if (price == null || !line || Number(line.price) === Number(price)) return {};
  return line.total == null ? { price } : { price, total: roundMoney(Number(line.quantity) * Number(price) - (Number(line.discount) || 0)) };
}
/** RAIL-146c: an ORDER's lines as they are NOW: each frozen line with its id (the one chit_line and the till use) and the live price an amend or reprice wrote (chit_line, LOCKED), plus a line only an amendment added */
async function liveSourceLines(db, shopId, orderId, frozen) {
  const rows = await lockedRows(db, LINES_FOR_UPDATE, shopId, orderId);
  const live = new Map(rows.map((row) => [String(row.line_id), priceOf(row)]));
  const seen = new Set();
  const lines = frozen.map((line, position) => {
    const id = String(line && line.line_id ? line.line_id : deliverline.lineIdOf(orderId, line, position + 1));
    seen.add(id);
    return Object.assign({}, line, { line_id: id }, repricedTo(line, live.get(id)));
  });
  rows.forEach((row) => !seen.has(String(row.line_id)) && lines.push({ line_id: String(row.line_id), price: priceOf(row) }));
  return lines;
}
/**
 * carryFromSource(db, shopId, sourceId, lines, rawLines) → null (the source is positively a sale: the lines go as they are) or { lines, stamp } — for a cost-blind sender whose
 * SOURCE chit is not a sale: each sent line is matched to its stored line (sourceLineFor) and takes the stored money it left empty; a real figure sent on any line (an added line
 * included) is ONE 403 COST_BLIND naming the keys, nothing written. `stamp` is the stored money as read, for verifySourceCarry inside the write transaction.
 */
async function carryFromSource(db, shopId, sourceId, lines, rawLines, options = {}) {
  const side = sourceId ? await sideOf(db, shopId, sourceId) : 'unknown';
  if (!options.cost && side === 'sell') return null;
  /* options.cost (a goods receipt): the receipt is the shop's spend, so its own figures are judged either way, but only a BUY order lends it a price: a sale order, or one of unknown side, carries nothing */
  const read = await storedSourceLines(db, shopId, sourceId, options.cost);
  const stored = options.cost && side !== 'buy' ? [] : read;
  const sentRaw = Array.isArray(rawLines) ? rawLines : [];
  const blocked = new Set();
  const carried = lines.map((line, position) => {
    const match = sourceLineFor(stored, sentRaw[position], position, options.cost);
    if (match && nestedMoneyOf(match).size) throw sourceRefusal(409, 'COST_CARRY_NESTED', SOURCE_NESTED);
    sentFigures(line, match).forEach((key) => blocked.add(key));
    return match || options.cost ? carriedLine(line, match || {}, options.cost) : line;
  });
  if (options.extra) sentFigures(options.extra, null).forEach((key) => blocked.add(key)); /* RAIL-146c: the receipt's own money (goods, extras, landed_total, costs, their bill's total) */
  if (blocked.size) throw costBlindRefusal(Array.from(blocked), SOURCE_MAY);
  return { lines: carried, stamp: JSON.stringify(read.map(moneyOfLine)) };
}
/** verifySourceCarry(db, shopId, sourceId, stamp) — INSIDE the send's write transaction: the source's money, read again under FOR UPDATE, is what was carried; else 409 and nothing is written */
async function verifySourceCarry(db, shopId, sourceId, stamp, options = {}) {
  const now = JSON.stringify((await storedSourceLines(db, shopId, sourceId, options.cost)).map(moneyOfLine));
  if (now !== stamp) throw sourceRefusal(409, 'CHIT_CONFLICT', SOURCE_CHANGED);
}
/**
 * hideSendAnswer(carried, answer) → the send's answer; for a send that CARRIED a source's money (sendSourceCarry set st.sourceCarry) a COPY with every money and cost key gone at any
 * depth (summary.money, total_value, the figures of a number check — lib/cost-view dropMoneyKeys, the RAIL-146 rule) and cost_hidden:true; anyone else's answer is returned as it is.
 */
function hideSendAnswer(carried, answer) {
  if (!carried) return answer;
  const out = structuredClone(answer);
  cost.dropCostKeys(out);
  costView.prune(out, costView.SEND_ANSWER_KEEP); /* an allowlist (RAIL-149c): every sender-written summary rider and any money key are not named, so they go; number_check keeps its four words */
  out.cost_hidden = true;
  return out;
}
/* ── a price round follows the shop's cost rule ─────────────────────────────────────────────────────────── */
/** one round as a blind reader on the cost side may read it: only what is NAMED here is shown (a key from anywhere else, another installation's included, is left out) */
function hideRound(round) {
  const out = keysOf(round, ROUND_SHOWN);
  const asked = round.request && Array.isArray(round.request.lines) ? { lines: round.request.lines.map((item) => keysOf(item, ASKED_SHOWN)) } : null;
  const edits = Array.isArray(round.edits) ? round.edits.map(shownEdit) : null;
  const terms = round.terms ? Object.fromEntries(Object.entries(round.terms).filter(([key, value]) => PLAIN_KEY.test(key) && typeof value === 'string' && ISO_DATE.test(value))) : null;
  const jurisdiction = round.jurisdiction ? keysOf(round.jurisdiction, JURISDICTION_SHOWN) : null;
  return Object.assign(out, { edits, request: asked, terms, jurisdiction, money: null, note: null, tax_note: null, cost_hidden: true });
}
const ROUND_SHOWN = ['proposal_id', 'round', 'kind', 'status', 'label', 'mine', 'from_name', 'currency_code', 'created_at', 'decided_at', 'decided_by', 'awaiting_me'];
const ASKED_SHOWN = ['line_id', 'line_index', 'quantity', 'remove'];
const JURISDICTION_SHOWN = ['buyer_country', 'buyer_currency', 'seller_country', 'seller_currency', 'seller_installation', 'document', 'buyer_duty_and_taxes'];
const PLAIN_KEY = /^[a-z_]{1,30}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** the named keys of an object that hold a plain value (a date is one) */
const keysOf = (source, keys) => Object.fromEntries(keys.filter((key) => source && source[key] !== undefined && (source[key] === null || source[key] instanceof Date || typeof source[key] !== 'object')).map((key) => [key, source[key]]));
/** one edit: which line, why in a code, and of the line only what a blind receiver keeps of a line (lib/cost-view LINE_KEEP) */
const shownEdit = (edit) => Object.assign(keysOf(edit, ['line_index', 'line_id']), PLAIN_KEY.test(String(edit.reason_code)) ? { reason_code: edit.reason_code } : {}, { line: edit.line ? keysOf(edit.line, [...costView.LINE_KEEP]) : null });

/** a figure that was sent: not absent and not an empty text */
const sentFigure = (value) => value != null && String(value).trim() !== '';

const MONEY_HELD = 'SELECT total_value, currency_code FROM chit_detail WHERE entity_id = $1 AND chit_id = $2 LIMIT 1';
const ROUND_SUMMARY = 'SELECT summary FROM chit_proposal WHERE entity_id = $1 AND proposal_id = $2 LIMIT 1';
const otherCurrency = (round, held) => !!round.currency_code && !!held.currency_code && String(round.currency_code).toUpperCase() !== String(held.currency_code).toUpperCase();
/** what the agreed prices come to with the round's quantities, by the one calculation a round is priced with (on an issued invoice, the note it would raise) */
async function expectedTotal(entity_id, chit_id, round) {
  const proposals = require('./chit-proposal'); /* lazy: it requires this module */
  const copy = await proposals.readCopy(entity_id, chit_id);
  const quantities = (round.edits || []).map((edit) => ({ line_id: edit.line_id, line_index: edit.line_index, remove: !edit.line, quantity: edit.line ? edit.line.quantity : undefined }));
  const priced = proposals.priceLines(copy, quantities);
  const issued = await require('./invoice-issued').isIssued(entity_id, chit_id);
  const lines = issued ? require('./price-note').deltaOf(copy, priced.edits).lines : priced.lines;
  const ctx = { copy, group: proposals.partiesOf(copy.header) };
  return (await proposals.priceMoney(ctx, lines, round.currency_code, issued)).block.total;
}

/** the total an agreed round would store (writeAgreedMoney): undefined when it carries no money, null when the total it shows differs from the one it would store */
async function writtenTotal(db, shopId, proposal_id) {
  const summary = ((await db.query(ROUND_SUMMARY, [shopId, proposal_id])).rows[0] || {}).summary || {};
  const written = summary.total_value;
  const shown = summary.money ? summary.money.total : null;
  if (written == null && shown == null) return undefined;
  return written != null && shown != null && roundMoney(Number(written)) === roundMoney(Number(shown)) ? Number(written) : null;
}

/** agreeing a round moves money without a price on an edit: another currency than the order's, or a total that is not what the agreed prices come to (no edit is never "allowed") */
async function movesMoney(db, shopId, chitId, round, lines, locked) {
  const held = (await lockedRows(db, MONEY_HELD, shopId, chitId))[0] || {};
  if (otherCurrency(round, held)) return true;
  const written = await writtenTotal(db, shopId, round.proposal_id);
  if (written === null) return true; /* a round whose two totals differ is never agreed on this seat */
  const billed = require('./counter-bill').pickOf({ business_json: { invoice: round.invoice } }).total; /* the invoice is written too (writeAgreedMoney): its own total is judged, with or without a summary */
  const claims = [written, billed].filter((total) => total != null).map(Number);
  if (!claims.length) return false;
  const quantityOf = (item) => (locked && (locked.byIndex.get(item.line_index) || {}).quantity);
  const quantitiesStand = lines.every((item) => item.line && Number(item.line.quantity) === Number(quantityOf(item)));
  const expected = quantitiesStand ? held.total_value : await expectedTotal(shopId, chitId, round);
  return claims.some((total) => roundMoney(total) !== roundMoney(Number(expected)));
}

/** refuseRoundPrices(db, shopId, chitId, lines, round) — throws the 403. Making or asking a round (no `round`): ANY figure sent for a price, never compared. Agreeing one (`round` given): a price other than the stored one, or money that moves by itself. A quantity or a note alone passes */
async function refuseRoundPrices(db, shopId, chitId, lines, round) {
  const items = (lines || []).map((item) => ({ idx: item.line_index, line_id: item.line_id || null, line: {}, figures: [item.price, item.line && item.line.price, item.requested_price].filter(sentFigure) }));
  const locked = items.length ? await lockedLines(db, shopId, chitId, items) : null;
  const priced = items.some((item) => item.figures.some((figure) => !round || !samePrice(figure, storedFor(locked, item))));
  if (!priced && !(round && (await movesMoney(db, shopId, chitId, round, lines || [], locked)))) return;
  const refusal = costBlindRefusal(['price'], 'A change of quantity alone can be agreed or asked');
  refusal.body.hint = 'Ask the owner to give you Sees costs.';
  throw refusal;
}

/** the cost right, asked before a round is made or agreed: a seat without it, on a chit that is not the shop's sale, is judged by refuseRoundPrices */
async function refuseBlindRound(req, entity_id, chit_id, lines, round) {
  if (!(await cost.isCostBlind(req, entity_id))) return;
  await withEntity(entity_id, async (db) => (await sideOf(db, entity_id, chit_id)) === 'sell' || refuseRoundPrices(db, entity_id, chit_id, lines, round));
}

/** the answer of a door that made a round: its money is left out for a reader the rule hides money from */
async function blindAnswer(req, entity_id, chit_id, out) {
  if (!out || !out.money || !(await cost.isCostBlind(req, entity_id))) return out;
  const side = await withEntity(entity_id, (db) => sideOf(db, entity_id, chit_id));
  return side === 'sell' ? out : Object.assign({}, out, { money: null });
}

module.exports = { hideRound, blindAnswer, refuseRoundPrices, refuseBlindRound, hideSendAnswer, carryFromSource, verifySourceCarry, sideOf, sideOfCopy, lockedLines, storedFor, moneyKeysOf, priceCarried, recordAmend, repriceOpts, repriceVerdict, hideAmendments, SIDE_SQL };
