/**
 * ── lib/supply-store.js · WHAT A SHOP BUYS TO USE ──────────────────────────────────────────────────────────────
 *
 * Athi, 2026-09-10: *"i would purchase what I intend to sell, rest i may use it"* and *"we may have to have a
 * screen to add sundry items in case it is not coming through the channel."*
 *
 * ⭐⭐⭐ THE WHOLE POINT IS THAT NOTHING HERE CAN REACH A STOREFRONT. Supplies live in their own table (b217), so
 * a storefront query cannot accidentally include one by forgetting a WHERE clause — it would have to JOIN a table
 * it has no reason to know about. That is the difference between safe-by-construction and safe-if-everyone-
 * remembers, and the failure it prevents is floor cleaner on a customer-facing shop front.
 *
 * ⚠️ SUPPLIES ARE NOT PRODUCTS and this file gives them no way to become one. No price, no offers, no tax slab
 * for sale, no visibility. Adopting into the CATALOGUE is lib/adopt.js and it is a different act with a
 * confirmation in front of it.
 *
 * ⭐⭐ STOCKED OR EXPENSED. keep_stock=false — the default — means the purchase is recorded and costed and then
 * forgotten as a quantity: no balance, nothing to count. That is the materiality judgement every business makes,
 * and it is a per-item column because it is the shop's call and not ours. Under Ind AS 2 supplies to be consumed
 * ARE inventory, so expensing the small ones is a practical decision, not a rule.
 *
 * OWNS  supply_item and the purchase of supplies (cost and stock only; books_posted is false — R9)
 * CALLED BY  routes/supplies.js
 * FLOW  purchase → ensureMany → last_cost stamp → stock.post (kept) | expensed++ (not in the books)
 * // CARD 16-finance/supply-store
 */
'use strict';
const stock = require('./stock-store');
const bounds = require('./bounds'); // C11 10a: the one set of figure bounds

/** ⚠️ one name per shop, case- and space-insensitively — two rows would split a spend figure nobody could add up */
const nameKey = (name) => require('./local-identity').fold(name); /* the ONE fold (lib/local-identity): the b218 index folds the same way */

/**
 * ⭐ A SUGGESTION, NOT A RULE. Below a de-minimis a shop almost never wants to count something, and above it they
 * usually do. It is offered as a default on the form and the shop overrules it freely — which is what materiality
 * actually is: a judgement about whether the tracking is worth more than the thing.
 */
function suggestKeepStock(options) {
  const line = options || {};
  const value = (Number(line.cost) || 0) * (Number(line.qty) || 0);
  if (value >= 5000) return { keep: true, why: 'worth counting — this one delivery is ' + Math.round(value) };
  if ((Number(line.qty) || 0) >= 100) return { keep: true, why: 'bought in quantity, so how many are left is a real question' };
  return { keep: false, why: 'small enough that counting it would cost more than it is worth' };
}

/** the entity's supplies by name (retired ones only when opts.all is true), as the screen reads them */
async function list(entity_id, withEntity, opts) {
  const options = opts || {};
  const queryResult = await withEntity(entity_id, (db) =>
    db.query(
      `SELECT s.supply_item_id, s.name, s.unit, s.sku, s.keep_stock, s.last_cost, s.last_from, s.last_at, s.note,
            s.retired_at
       FROM supply_item s
      WHERE s.entity_id = $1 AND ($2::boolean IS TRUE OR s.retired_at IS NULL)
      ORDER BY s.name`,
      [entity_id, options.all === true]
    )
  );
  return queryResult.rows.map((x) => ({
    supply_item_id: x.supply_item_id,
    name: x.name,
    unit: x.unit,
    sku: x.sku,
    keep_stock: x.keep_stock,
    last_cost: x.last_cost == null ? null : Number(x.last_cost),
    last_from: x.last_from,
    note: x.note,
    last_at: x.last_at instanceof Date ? x.last_at.toISOString() : x.last_at,
    retired: !!x.retired_at
  }));
}

/**
 * ⭐⭐ FIND OR CREATE — the operation a repeat purchase actually needs. Buying floor cleaner for the fourth time
 * must land on the same row, or the spend figure is four rows nobody adds up.
 * ⚠️ ON CONFLICT DO NOTHING then re-select, rather than checking first: two tills recording the same purchase at
 * once would both find nothing and both insert, and the unique index is the only thing that can actually settle it.
 */
async function ensure(entity_id, item, withEntity, opts) {
  const options = opts || {};
  const name = String((item && item.name) || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!name) return { error: 'a supply needs a name' };
  const keep = item.keep_stock === true;

  await withEntity(entity_id, (db) =>
    db.query(
      `INSERT INTO supply_item (entity_id, name, unit, sku, keep_stock, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [entity_id, name, item.unit || null, item.sku || null, keep, item.note || null, options.actor_id || null]
    )
  );

  const queryResult = await withEntity(entity_id, (db) =>
    db.query(
      `SELECT supply_item_id, name, unit, sku, keep_stock FROM supply_item
      WHERE entity_id = $1 AND lower(btrim(name)) = $2 AND retired_at IS NULL`,
      [entity_id, nameKey(name)]
    )
  );
  const row = queryResult.rows[0];
  if (!row) return { error: 'the supply could not be created' };
  return { supply_item_id: row.supply_item_id, name: row.name, unit: row.unit, keep_stock: row.keep_stock, created: !!(queryResult.rowCount && !item.supply_item_id) };
}

/** each requested supply as { name, key, item } (name trimmed, inner spaces folded, key = nameKey), or { error } when it has no name */
function foldedEntries(entries) {
  return entries.map((item) => {
    const name = String((item && item.name) || '')
      .trim()
      .replace(/\s+/g, ' ');
    return name ? { name, key: nameKey(name), item } : { error: 'a supply needs a name' };
  });
}

/** one INSERT for every new supply of the set (a name already held is left alone: ON CONFLICT DO NOTHING) */
async function insertFresh(db, entity_id, fresh, options) {
  await db.query(
    `INSERT INTO supply_item (entity_id, name, unit, sku, keep_stock, note, created_by)
     SELECT $1, u.name, u.unit, u.sku, u.keep, u.note, $7
       FROM unnest($2::text[], $3::text[], $4::text[], $5::boolean[], $6::text[]) AS u(name, unit, sku, keep, note)
     ON CONFLICT DO NOTHING`,
    [
      entity_id,
      fresh.map((x) => x.name),
      fresh.map((x) => x.item.unit || null),
      fresh.map((x) => x.item.sku || null),
      fresh.map((x) => x.item.keep_stock === true),
      fresh.map((x) => x.item.note || null),
      options.actor_id || null
    ]
  );
}

/**
 * ⭐ ensureMany(entity_id, items, withEntity, opts) → one result per item, IN ORDER — the same answer ensure() gives
 * for each, in TWO statements for the whole set instead of two per line (2026-09-28, tests/query-shape "known debt").
 * A twenty-line purchase was forty round trips before a single stock line moved.
 * ⚠️ Same rules as ensure(): names fold with nameKey (the unique index is lower(btrim(name))), an existing supply is
 * reused, a new one is created with that line's unit/sku/keep_stock. Two lines naming one supply share one row.
 */
async function ensureMany(entity_id, items, withEntity, opts) {
  const options = opts || {};
  const entries = Array.isArray(items) ? items : [];
  const out = foldedEntries(entries);
  const firstByKey = new Map();
  out.forEach((x) => {
    if (!x.error && !firstByKey.has(x.key)) firstByKey.set(x.key, x);
  });
  const fresh = [...firstByKey.values()];
  if (!fresh.length) return out.map((x) => ({ error: x.error }));
  const rows = await withEntity(entity_id, async (db) => {
    await insertFresh(db, entity_id, fresh, options);
    const queryResult = await db.query(
      `SELECT supply_item_id, name, unit, sku, keep_stock, lower(btrim(name)) AS k FROM supply_item
        WHERE entity_id = $1 AND lower(btrim(name)) = ANY($2::text[]) AND retired_at IS NULL`,
      [entity_id, fresh.map((x) => x.key)]
    );
    return queryResult.rows;
  });
  const byKey = new Map(rows.map((item) => [item.k, item]));
  return out.map((x) => {
    if (x.error) return { error: x.error };
    const row = byKey.get(x.key);
    if (!row) return { error: 'the supply could not be created' };
    return { supply_item_id: row.supply_item_id, name: row.name, unit: row.unit, keep_stock: row.keep_stock };
  });
}

/** ⚠️ a supply is a DESCRIPTION and may be edited — unlike a movement, which is a claim about an event */
async function update(entity_id, supply_item_id, patch, withEntity) {
  const patchData = patch || {};
  if (typeof patchData.name === 'string' && !patchData.name.trim()) return { error: 'a supply needs a name' }; /* C11 10a: spaces alone were a 500 (supply_item_name_chk); the same words as the add door */
  const queryResult = await withEntity(entity_id, (db) =>
    db.query(
      `UPDATE supply_item
        SET name       = COALESCE($3, name),
            unit       = COALESCE($4, unit),
            sku        = COALESCE($5, sku),
            keep_stock = COALESCE($6, keep_stock),
            note       = COALESCE($7, note),
            retired_at = CASE WHEN $8::boolean IS TRUE THEN now()
                              WHEN $8::boolean IS FALSE THEN NULL ELSE retired_at END,
            updated_at = now()
      WHERE entity_id = $1 AND supply_item_id = $2
      RETURNING supply_item_id, name, unit, sku, keep_stock, note, retired_at`,
      [
        entity_id,
        supply_item_id,
        patchData.name == null ? null : String(patchData.name).trim(),
        patchData.unit == null ? null : String(patchData.unit),
        patchData.sku == null ? null : String(patchData.sku),
        patchData.keep_stock == null ? null : !!patchData.keep_stock,
        patchData.note == null ? null : String(patchData.note),
        patchData.retired == null ? null : !!patchData.retired
      ]
    )
  );
  return queryResult.rows[0] || null;
}

/**
 * ⭐ OPS-72 — A BILL NUMBER IS THE SUPPLIER'S, NOT THE SHOP'S. The stock ledger keeps a document once per (ref, line); two suppliers who both
 * number a bill 1 are two bills, so the ref the ledger sees carries who it is from. No supplier named: the ref stands alone, as before.
 */
function stockRefOf(ref, from) {
  const supplier = nameKey(from).slice(0, 40);
  return supplier ? ref + ' · ' + supplier : ref;
}

/** OPS-70: a number as the person meant it — a number, or text that is only a number — and null for anything else (true, "abc", an object, NaN) */
function readAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/* C11 10a: the bounds the schema (lib/supplies-contract.js) puts on a figure, asked again of numeric TEXT, which the schema lets through and readAmount reads: one number per column (chit-ceiling), never typed here */
const QUANTITY_BOUND = bounds.amount({ column: 'quantity' });
const COST_BOUND = bounds.amount({ column: 'total' });

/** C11 10a: the words for a figure at or past its column's ceiling (a negative cost is the next check's own words), or null */
const tooLargeWhy = (quantity, cost) => (!bounds.holds(QUANTITY_BOUND, quantity) ? 'the quantity is too large' : cost !== null && cost >= 0 && !bounds.holds(COST_BOUND, cost) ? 'the cost is too large' : null);

/** OPS-70: THE ONE NUMBER CHECK for a line → { qty, cost, why }. An absent quantity is 0 (the "nothing" words follow); an absent cost is null (said "at no cost"); anything else must be a number, the cost 0 or more, both below their column's ceiling */
function numbersOf(line) {
  const absent = (value) => value == null || value === '';
  const quantity = absent(line.qty) ? 0 : readAmount(line.qty);
  const cost = absent(line.cost) ? null : readAmount(line.cost);
  if (quantity === null) return { why: 'the quantity is not a number' };
  const tooLarge = tooLargeWhy(quantity, cost);
  if (tooLarge) return { why: tooLarge };
  if (cost !== null && cost < 0) return { why: 'the cost must be a number, 0 or more' };
  if (cost === null && !absent(line.cost)) return { why: 'the cost must be a number, 0 or more' };
  return { qty: quantity, cost };
}

/** why a line cannot be recorded, or null: its supply failed, its numbers are not numbers, or it buys nothing */
const refusalOf = (made, figures) => made.error || figures.why || (figures.qty <= 0 ? 'a purchase of nothing records nothing' : null);

/** the lines of this bill that the shop counts, by the line_ref the ledger keys them on */
function keptLines(lines, madeAll) {
  const kept = new Map();
  lines.forEach((line, index) => {
    const made = madeAll[index];
    if (made && !made.error && made.keep_stock && countsAt(line || {})) kept.set(String(index + 1), { item_id: made.supply_item_id, qty: numbersOf(line).qty });
  });
  return kept;
}

/** a line with good numbers and something bought */
const countsAt = (line) => {
  const figures = numbersOf(line);
  return !figures.why && figures.qty > 0;
};

/** the ledger's lines for a bill against the lines sent: another item or amount where one sat, or a line the ledger has and this one lacks */
function differsFrom(held, kept) {
  return held.some((move) => {
    const sent = kept.get(String(move.line_ref));
    return !sent || sent.item_id !== move.item_id || sent.qty !== move.qty;
  });
}

/**
 * ⭐ OPS-72 — WHERE DOES THIS BILL STAND? → { differs, legacy }. The supplier-scoped ref is read first. A bill recorded BEFORE the scoping
 * sits under the bare number, so when the scoped ref holds nothing the bare one is read too: the same lines there are the same bill again
 * (legacy: said, never counted twice), other lines refuse. ⚠️ A different supplier's old bill with the same number and lines reads as
 * already recorded — the safe direction (refuse over double count).
 */
async function billStanding(entity_id, bill, kept, withEntity) {
  const held = await stock.movesOfRef(entity_id, bill.stockRef, 'purchase', withEntity);
  if (held.length || bill.stockRef === bill.ref) return { differs: differsFrom(held, kept), legacy: false };
  const old = await stock.movesOfRef(entity_id, bill.ref, 'purchase', withEntity);
  const exact = old.length === kept.size && !differsFrom(old, kept);
  return { differs: old.length > 0 && !exact, legacy: exact };
}

/** what it cost and who from, on the supply itself — one statement for every line; this is what makes a repeat purchase recognisable */
async function stampLastCost(entity_id, lines, madeAll, from, withEntity) {
  const stamp = new Map(); /* supply_item_id → its LAST line's cost, as the loop left it */
  lines.forEach((item, index) => {
    const m = madeAll[index];
    if (!m || m.error || !countsAt(item || {})) return;
    stamp.set(m.supply_item_id, numbersOf(item).cost);
  });
  if (stamp.size) {
    await withEntity(entity_id, (db) =>
      db.query(
        `UPDATE supply_item s SET last_cost = COALESCE(u.cost, s.last_cost), last_from = COALESCE($3, s.last_from),
                                last_at = now(), updated_at = now()
         FROM unnest($2::uuid[], $4::numeric[]) AS u(id, cost)
        WHERE s.entity_id = $1 AND s.supply_item_id = u.id`,
        [entity_id, [...stamp.keys()], from, [...stamp.values()]]
      )
    );
  }
}

/** ⭐ ONE KEPT LINE onto the shelf: the same post() as products, keyed on the supplier-scoped ref and the line's place on the bill */
function countLine(entity_id, bill, withEntity, opts) {
  const { made, line, amount, cost, stockRef, index, at } = bill;
  return stock.post(
    entity_id,
    {
      item_id: made.supply_item_id,
      item_kind: 'supply',
      reason: 'purchase',
      qty: amount,
      rate: cost == null ? 0 : cost,
      unit: line.unit || made.unit || null,
      ref: stockRef,
      line_ref: String(index + 1),
      note: made.name,
      at: at || null
    },
    withEntity,
    opts
  );
}

/** one purchase line: the refusal or the stock count or the expensing, written onto `out` (at = { lines, madeAll, standing, stockRef, doc, out, index }) */
async function recordLine(entity_id, at, withEntity, options) {
  const { lines, madeAll, standing, stockRef, doc, out, index } = at;
  const line = lines[index] || {};
  const made = madeAll[index];
  const figures = numbersOf(line);
  const refusal = refusalOf(made, figures);
  if (refusal) {
    out.failed.push({ line: index, why: refusal });
    return;
  }
  const { qty: quantity, cost } = figures;

  if (made.keep_stock) {
    /**
     * ⚠️ THE SAME LEDGER AS PRODUCTS, and it has to be: a shop counts both, and Ind AS 2 calls both inventory.
     * item_kind is what says which list the id points into — without it a supply and a product could share an
     * id space and nothing would be able to tell a balance apart.
     */
    const countResult = standing.legacy ? { ok: true, duplicate: true } : await countLine(entity_id, { made, line: line, amount: quantity, cost, stockRef, index, at: doc.at }, withEntity, options);
    if (!countResult.ok) {
      out.failed.push({ line: index, why: countResult.why });
      return;
    }
    if (countResult.duplicate) out.already++;
    else out.stocked++;
  } else {
    out.expensed++;
  }
  out.recorded.push({ supply_item_id: made.supply_item_id, name: made.name, qty: quantity, cost, kept: made.keep_stock });
}

/** a purchase document's lines, its reference (trimmed, 64 characters) and who it is from — or { error } when it has no lines or no reference */
function purchaseHead(doc) {
  const lines = Array.isArray(doc && doc.lines) ? doc.lines : [];
  if (!lines.length) return { error: 'a purchase needs at least one line' };
  const ref = String((doc && doc.ref) || '')
    .trim()
    .slice(0, 64);
  if (!ref) return { error: 'a purchase needs its own reference — the bill number, or the date and the shop' };
  const from = (doc && doc.from) || null;

  return { lines, ref, from };
}

/**
 * ⭐⭐⭐ RECORD A PURCHASE. Every line is costed and recorded; only the ones the shop keeps stock of move a balance.
 *
 * ⚠️ NOTHING IS "IGNORED". Athi asked whether some goods need no accounting — money left the business, and there
 * may be input credit to claim, so the answer is no. What varies is whether it is COUNTED. An expensed supply
 * still updates last_cost and last_from, because "what did we pay for this last time" is the question a shopkeeper
 * asks at the counter of the hardware shop, and it is the whole reason to keep the list at all.
 */
/* books_posted: false on the answer — this store keeps cost and stock only; no expense, payable or input tax is posted (R9: say so, never imply it) */
async function purchase(entity_id, doc, withEntity, opts) {
  const options = opts || {};
  const head = purchaseHead(doc);
  if (head.error) return { error: head.error };
  const { lines, ref, from } = head;

  const out = { ref, from, recorded: [], stocked: 0, already: 0, expensed: 0, books_posted: false, failed: [] };
  /* ⭐ every line's supply in two statements, and every "last cost / who from" in one (2026-09-28) — the stock
     postings below stay one per line on purpose: the weighted-average ledger is ORDER-dependent */
  const madeAll = await ensureMany(
    entity_id,
    lines.map((item) => item || {}),
    withEntity,
    options
  );
  const stockRef = stockRefOf(ref, from);
  const kept = keptLines(lines, madeAll);
  const standing = kept.size ? await billStanding(entity_id, { ref, stockRef }, kept, withEntity) : { differs: false, legacy: false };
  if (standing.differs) return { conflict: 'bill-differs', ref, from };
  await stampLastCost(entity_id, lines, madeAll, from, withEntity);
  for (let index = 0; index < lines.length; index++) await recordLine(entity_id, { lines, madeAll, standing, stockRef, doc, out, index }, withEntity, options);
  return out;
}

/**
 * ⭐ USED SOME. The movement that turns a sundry purchase into a spend a person can read — "₹2,300 of packaging
 * used in July" — rather than a cost that vanished the day it arrived.
 * ⚠️ Only meaningful for a supply the shop keeps stock of; an expensed one was already spent on arrival, and
 * saying so is more useful than recording a movement against a balance that does not exist.
 */
async function issue(entity_id, supply_item_id, quantity, withEntity, opts) {
  const options = opts || {};
  const queryResult = await withEntity(entity_id, (db) =>
    db.query(`SELECT name, keep_stock, unit FROM supply_item WHERE entity_id = $1 AND supply_item_id = $2`, [entity_id, supply_item_id])
  );
  const row = queryResult.rows[0];
  if (!row) return { error: 'no such supply', notFound: true }; /* OPS-114: the route answers this 404 (an unknown id, another shop's too), as PATCH /:id does */
  if (!row.keep_stock) return { error: 'this supply is expensed when it arrives, so there is no balance to issue from' };
  return stock.post(
    entity_id,
    {
      item_id: supply_item_id,
      item_kind: 'supply',
      reason: 'issued',
      qty: Number(quantity) || 0,
      unit: row.unit || null,
      ref: options.ref || 'use-' + Date.now(), /* the route puts the caller's Idempotency-Key here as 'use-' + key, so a resend of one attempt is the same movement (OPS-10) */
      line_ref: '1',
      note: row.name,
      refuse_below_zero: true /* AT-F-03: used more than is on hand is refused in words (lib/stock-store post) */
    },
    withEntity,
    options
  );
}

module.exports = { numbersOf, nameKey, suggestKeepStock, list, ensure, ensureMany, update, purchase, issue };
