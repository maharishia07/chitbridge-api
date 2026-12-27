'use strict';
// lib/reprice.js — pull prices from the catalogue onto a chit that arrived without them (case 5).
// OWNS      the reprice of a chit's lines from the catalogue: plan (preview, writes nothing) and apply (amendments, never a price edit); an ISSUED invoice is refused first (ACC-323)
// FLOW      refuse if issued (lib/invoice-issued) → plan → the order's money with those prices (lib/chit-proposal priceMoney, one transaction with the amendments) → itemmatch (the reader's own matcher) → shelfPrice (services.priceLine, sellable-price) → will_price / needs_price / unchanged → apply → amend.record
// CARD      06-catalogue-pim/items-create-edit-bulk-status · 07-offers-pricing-and-combos/till-price-and-worth-an-offer
// CALLED BY routes/chits.js POST /:chit_id/reprice   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
//
// The owner, 2026-08-13: *"Assume if the price is not available, there must be a way to pick from the catalogue... Either
// wholistically or for an individual item the price should be pulled in. Price update as a whole chit or maybe
// select few items... Whether price is already there or not, it really doesn't matter."*
//
// ── ⚠️ IT WRITES AMENDMENTS, NOT PRICES ─────────────────────────────────────────────────────────────────────────
// A chit is a record. Setting a price directly on the line would be exactly the invisible edit b138 exists to
// prevent — the customer's ₹0 would vanish and nobody could later say what arrived versus what we charged. So a
// reprice is a normal correction: the old value stays struck through, the new one is live, and it carries who did
// it and why. The mechanism already exists; this only chooses the numbers.
//
// ── ⚠️ PREVIEW BEFORE APPLY, AND THAT IS THE POINT ──────────────────────────────────────────────────────────────
// Pricing a whole chit in one tap is the useful version and also the dangerous one. `preview` computes exactly what
// would change and writes nothing, so the decision is made against a list rather than a promise. Same discipline as
// the folder-rules preview.
//
// ── ⚠️ WHAT CANNOT BE PRICED IS REPORTED, NEVER GUESSED ─────────────────────────────────────────────────────────
// The owner: *"if the exact item not found, then highlight for the cost to be updated."* An unmatched line, an ambiguous
// one, or a catalogue item with no price comes back in `needs_price` — visible, and still at whatever it was.
// Silently leaving it at 0 is how a chit ends up looking priced when a third of it is not.
const { withEntity } = require('../db');
const { round: roundMoney } = require('./money'); /* ⭐ money.round — the one rounder (SPEC-money-one-reader.md): half away from zero, on the decimal value */
const itemmatch = require('./itemmatch');
const money = require('./money');
const sellablePrice = require('./sellable-price'); // CAT-324: when a stored price cannot be sold
const amend = require('./amend');
const { lineIdOf } = require('./deliverline');
const invoiceIssued = require('./invoice-issued'); /* ACC-192: the ONE "is this invoice issued" reader, the same the amend door asks */
const { pickOf } = require('./counter-bill'); /* the one reader of a stored total */
const cells = require('./currency-cells'); /* CUR-1: the order's own currency, one read */
const services = require('./services'); /* CAT-251: priceLine is the ONE reader of a product's price structure at a quantity (tiered, banded, ...) */

/** round a price to the money rule, for comparing and showing */
const roundedPrice = (v) => roundMoney(Number(v));
/** why the matcher's answer cannot be priced (several items, no grade named, no match), in words — or null when it names one item */
function unmatchedReason(found) {
  if (found.ambiguous) return found.matches + ' catalogue items answer to this name';
  if (found.variant_unspecified) return 'grade not named (' + (found.variants || []).join(' / ') + ')';
  return found.item ? null : found.reason || 'no catalogue match';
}
/** ⭐ CAT-251: the shelf price AT THIS LINE'S QUANTITY, by the product's own pricing structure — the reader invoice/build uses (services.priceLine), never the bare list price */
const shelfPrice = (row, item) => services.priceLine({ key: row.line_id, qty: Number(row.quantity) || 0, listPrice: null, pricing: null }, item);

/** the price the chit line arrived with (a number), or null when it came without one */
function statedPrice(line) {
  return line.price === null || line.price === undefined ? null : Number(line.price);
}

/** whether a catalogue price is a bare figure: a number, or an amount that names no currency, so it is the shop's money (one that names an unreadable code is not bare: money.currencyOf refuses it as before) */
function isBarePrice(price) {
  if (price === null || price === undefined || String(price).trim() === '') return false;
  return typeof price !== 'object' || !price.currency;
}

/** the two currencies a reprice compares: the order's own, and the shop's (read only when a catalogue price is bare) */
async function moniesOf(entity_id, chit_id, items) {
  const order = await cells.currencyOfChit(entity_id, chit_id);
  const shop = items.some((item) => isBarePrice(item.price)) ? await require('./regional').currencyFor(entity_id) : null;
  return { order, shop };
}
/** the currency of a catalogue item's price: the one it names, the shop's for a bare one, or null */
const priceCurrency = (item, monies) => (isBarePrice(item.price) ? monies.shop : money.currencyOf(item.price, { stored: true })) || null;

/** CUR-1: why this catalogue price may not be written on this order, in words, or null: a number of one currency never stands under the name of another, and nothing is converted */
function otherMoneyReason(item, monies) {
  const own = priceCurrency(item, monies);
  if (!own) return isBarePrice(item.price) ? require('./regional').NO_CURRENCY_SAYS : null;
  if (!monies.order || own === monies.order) return null;
  return 'The catalogue price is in ' + own + ', this order is in ' + monies.order + '. Type the price yourself.';
}

/** why no price can be written for this item, in words, or null: it has none at this quantity, or it is in another currency than the order (asked before "already right": USD 100.00 is not INR 100.00) */
function unpricedReason(read, ours, item, monies) {
  if (ours === null) return read.why || 'the catalogue item has no price';
  return otherMoneyReason(item, monies);
}

/** one line's verdict: which of will_price / needs_price / unchanged it belongs in, and the row to show for it */
function priceVerdict(line, catalogue, has_catalogue, opts) {
  const current = statedPrice(line);
  const entry = { line_id: line.line_id, particulars: line.particulars, quantity: line.quantity, unit: line.unit, price: current };
  const needs = (reason) => ({ bucket: 'needs_price', row: { ...entry, reason } });
  if (!has_catalogue) return needs('no catalogue on this entity');
  if (opts.only_unpriced && current) return { bucket: 'unchanged', row: entry };

  /* ⚠️ THE SAME MATCHER THE READER USED. A price arrived at by a different resolution than the name on the line
     would attach somebody else's figure to this item, and it would look completely normal. */
  const found = itemmatch.match(line.asked_as || line.particulars, line.comment, catalogue);
  const unmatched = unmatchedReason(found);
  if (unmatched) return needs(unmatched);

  const read = shelfPrice(line, found.item);
  const ours = sellablePrice.soldAt(read.unit_price); // CAT-251 reads the price at the quantity; CAT-324: a negative one is no price (needs_price)
  const unpriced = unpricedReason(read, ours, found.item, opts.monies);
  if (unpriced) return needs(unpriced);
  if (current !== null && roundedPrice(current) === roundedPrice(ours)) return { bucket: 'unchanged', row: { ...entry, matched: found.item.name } };

  return { bucket: 'will_price', row: willPriceRow(entry, found, read, ours, current, priceCurrency(found.item, opts.monies)) };
}

/** the preview row for a line that WOULD be repriced */
function willPriceRow(entry, found, read, ours, current, currency) {
  return {
    ...entry,
    to: roundedPrice(ours),
    matched: found.item.name + (found.item.variant ? ' · ' + found.item.variant : ''),
    currency,
    ...(read.structure ? { structure: read.structure, tier: read.tier || null } : {}),
    ...(found.fuzzy ? { matched_by_spelling: true } : {}),
    /* Shown because it is a decision, not a formality: replacing a figure the customer stated is different from
       filling an empty one, and only a person can say which is right. */
    replaces_stated_price: current !== null
  };
}

/**
 * plan(entity_id, chit_id, opts) — what repricing WOULD do.
 *
 * opts: { line_ids?: [uuid], only_unpriced?: bool }
 *
 * ⚠️ `only_unpriced` DEFAULTS FALSE, deliberately. Athi: *"whether price is already there or not, it really
 * doesn't matter."* A shop that quoted its own figure and a catalogue that says otherwise is a real disagreement
 * someone may want to resolve in either direction — so the default is to show BOTH and let a person choose,
 * rather than quietly protecting whichever number happened to arrive first.
 */
async function plan(entity_id, chit_id, opts = {}) {
  await require('../db').withEntity(entity_id, (db) => require('./rail-status').refuseClosed(db, entity_id, chit_id, 'priced again')); /* ORD-107: the preview too */
  await invoiceIssued.refuseIfIssued(entity_id, chit_id, true); /* ACC-323: an issued invoice is changed by a credit or debit note, never by a catalogue price (preview and apply both pass here) */
  const rows = await amend.readLines(entity_id, chit_id);
  if (!rows) {
    const e = new Error('This chit has no line rows yet (b142).');
    e.status = 503;
    throw e;
  }

  const want = opts.line_ids && opts.line_ids.length ? new Set(opts.line_ids) : null;
  const catalogue = await itemmatch.loadCatalogue(entity_id);
  const has_catalogue = catalogue.items.length > 0;
  const asked = { ...opts, monies: has_catalogue ? await moniesOf(entity_id, chit_id, catalogue.items) : {} };

  const buckets = { will_price: [], needs_price: [], unchanged: [] };
  for (const line of rows) {
    if (line.removed) continue; // a struck line is not priced; it is not happening
    if (want && !want.has(line.line_id)) continue;
    const verdict = priceVerdict(line, catalogue, has_catalogue, asked);
    buckets[verdict.bucket].push(verdict.row);
  }
  const { will_price, needs_price, unchanged } = buckets;

  return {
    has_catalogue,
    will_price,
    needs_price,
    unchanged,
    totals: { to_price: will_price.length, needs_attention: needs_price.length, already_right: unchanged.length }
  };
}

/**
 * positionsFrom(chit_id, sent, amended) → (line_id) → the number a correction of that line carries: its place in the payload the chit was SENT with (positions never move; amend refuses a pair naming two lines,
 * RAIL-148). A line added since has no place there: it keeps the number its own corrections already carry, else the next free one. Sent payloads with no line ids are read by the database's own rule (lineIdOf).
 */
function positionsFrom(chit_id, sent, amended) {
  const at = new Map(sent.map((line, pos) => [lineIdOf(chit_id, line, pos + 1), pos]));
  let free = Math.max(sent.length, ...amended.map((row) => Number(row.line_index) + 1));
  for (const row of amended) if (row.line_id && row.line_index >= sent.length && !at.has(String(row.line_id))) at.set(String(row.line_id), Number(row.line_index));
  return (line_id) => {
    if (!at.has(String(line_id))) at.set(String(line_id), free++);
    return at.get(String(line_id));
  };
}

/** the positions of one chit's lines, read from what it was sent with and from its corrections so far */
function positionsOf(entity_id, chit_id) {
  return withEntity(entity_id, async (db) => {
    const sent = await amend.frozenItems(db, entity_id, chit_id); /* the very read refuseMismatch judges a number by */
    const amended = await db.query('SELECT line_index, line_id FROM chit_line_amendment WHERE entity_id = $1 AND chit_id = $2', [entity_id, chit_id]);
    return positionsFrom(chit_id, sent, amended.rows);
  });
}

/**
 * ORD-110 · the order's money once these prices stand: the lines as they are now with the new prices, through the ONE maker the rounds use → the row writeAgreedMoney takes;
 * null when nothing is to be priced or the chit carries no money of its own (not an order and no invoice).
 */
async function moneyWith(entity_id, chit_id, priced) {
  if (!priced.length) return null;
  const rounds = require('./chit-proposal');
  const copy = await rounds.readCopy(entity_id, chit_id);
  const header = (copy && copy.header) || {};
  if (header.purpose !== 'order' && !(header.business_json || {}).invoice) return null;
  const group = rounds.partiesOf(header);
  if (group.severalSuppliers) return null; /* no one seller, so no money of one is written: the lines are priced, as before (the rounds refuse this case) */
  const { lines } = rounds.priceLines(copy, priced.map((item) => ({ line_id: item.line_id, price: item.to })));
  const currency = String(copy.currency_code || (await require('./regional').currencyFor(entity_id)) || '').toUpperCase();
  const { invoice, block } = await rounds.priceMoney({ copy, group }, lines, currency); /* the maker and, below, the writer a priced round uses */
  return { invoice, summary: { money: block, total_value: block.total }, currency_code: currency, madeFrom: rounds.baseHashOf(copy) };
}

/** what the answer says of the money: the new total, on MY copy only (an amendment is written on no other) */
const saidMoney = (row) => (row ? { money: { total: pickOf({ business_json: { invoice: row.invoice }, summary_json: row.summary }).total, tax: row.summary.money.tax, currency_code: row.currency_code, only_this_copy: true } } : {});

/** the preview: what would be priced, and what the order would then come to */
async function preview(entity_id, chit_id, opts = {}) {
  const planned = await plan(entity_id, chit_id, opts);
  return { ...planned, ...saidMoney(await moneyWith(entity_id, chit_id, planned.will_price)) };
}

/**
 * the total was made before this transaction: the chit's row and its lines are held, the copy is read again, and a correction made meanwhile refuses the press with nothing written.
 * A correction of a line that is already there waits for the held line and so comes after this press; a line ADDED in these moments is not waited for.
 */
async function refuseIfMoved(db, entity_id, chit_id, money) {
  await db.query('SELECT 1 FROM chit_header WHERE entity_id = $1 AND chit_id = $2 FOR UPDATE', [entity_id, chit_id]);
  await require('./cost-write').lockedLines(db, entity_id, chit_id, []); /* every line row of the chit, in the one order its other writers lock them */
  const rounds = require('./chit-proposal');
  const now = await rounds.readCopy(entity_id, chit_id, db);
  if (now && rounds.baseHashOf(now) === money.madeFrom) return;
  throw rounds.refused(409, 'PROPOSAL_STALE', 'The order was changed meanwhile. Look at it and press again.');
}

/** the amendments and the new money in ONE transaction: a total that cannot be worked out or written leaves no price written */
async function writePrices(entity_id, chit_id, edits, actor, money) {
  if (!money) return amend.record(entity_id, chit_id, edits, actor);
  return withEntity(entity_id, async (db) => {
    await refuseIfMoved(db, entity_id, chit_id, money);
    const done = await amend.record(entity_id, chit_id, edits, actor, undefined, db);
    await require('./chit-proposal').writeAgreedMoney(db, entity_id, chit_id, money);
    return done;
  });
}

/**
 * apply(entity_id, chit_id, opts, actor) — plan it, then write it as amendments.
 *
 * ⚠️ RE-PLANNED SERVER-SIDE rather than trusting a client-sent list. The catalogue can change between the preview
 * and the tap, and a client that posted its own numbers could price a line at anything.
 */
async function apply(entity_id, chit_id, opts = {}, actor = {}) {
  const planned = await plan(entity_id, chit_id, opts);
  if (!planned.will_price.length) return { ...planned, applied: 0 };

  /* the copy the write is compared with is read BEFORE the lines that are resent: a correction landing after it differs, and the press is refused */
  const money = await moneyWith(entity_id, chit_id, planned.will_price);
  const rows = await amend.readLines(entity_id, chit_id);
  const byId = new Map((rows || []).map((item) => [item.line_id, item]));
  const positionOf = await positionsOf(entity_id, chit_id);

  const edits = planned.will_price.map((item) => {
    const old = byId.get(item.line_id) || {};
    /* The whole line is resent because an amendment REPLACES a line — that is the b138 model. Everything except
       the price is carried through untouched. */
    return {
      line_index: positionOf(item.line_id),
      line_id: item.line_id,
      line: { particulars: old.particulars, quantity: old.quantity, unit: old.unit, unit_size: old.unit_size, price: item.to, comment: old.comment },
      /* ⚠️ 'other' + an explicit reason, NOT 'rate_agreed'. Nobody agreed anything — we filled in our own shelf
         price. Borrowing a code that means "the two of us settled on this" would corrupt the one statistic those
         codes exist for. A dedicated code would need a CHECK-constraint migration; the sentence is honest now. */
      reason_code: 'other',
      reason: 'priced from catalogue: ' + item.matched + ' @ ' + item.to + (item.replaces_stated_price ? ' (replaced ' + item.price + ')' : '')
    };
  });

  const out = await writePrices(entity_id, chit_id, edits, actor, money);
  return { ...planned, ...saidMoney(money), applied: out.amendments.length };
}

module.exports = { plan, preview, apply };
