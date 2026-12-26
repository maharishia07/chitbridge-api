'use strict';
// OWNS      the ONE proposal mechanism on a chit: the seller's pro-forma (round N), the buyer's counter (a request, never a computation), an amendment after agreement — propose · accept · reject ·
//           the record a party keeps (chit_proposal, per copy) · applying an accepted version to a copy
// CALLED BY routes/chit-proposals.js · routes/chits.js (POST /:chit_id/amend) · lib/ctpreturn.js (a proposal or a decision that arrived from another installation)
// FLOW      seller prices → moneyOfLines (the one calculation, at the SELLER's installation) → a proposal row on every local copy + an event to every remote party → the buyer accepts / counters / rejects
//           accept → lib/amend record (the lines) + the header's invoice and money set from the proposal, byte for byte; nothing is recomputed by anyone who did not issue it      CARD 01-rail-core-the-chit/chit-proposal
/**
 * ── ⭐⭐⭐ THE SELLER COMPUTES; EVERYONE ELSE SHOWS (the owner, 25 Oct 2026, DECISIONS 12:05 and 11:15) ────────────────────────────────────────────────
 *
 *   · The buyer's request is items and quantities (and notes) with NO binding price. A price on the buyer's screen is the seller's display only.
 *   · The SELLER's installation prices it — price, currency and tax by its own pack, through the same calculation a send uses (routes/chits moneyOfLines → invoiceAtSend) — and proposes it as
 *     "round N" on the same chit. On one installation it is this same code; across installations the proposal travels as a CTP event (lib/ctpreturn).
 *   · The buyer ACCEPTS (that version becomes the agreed record on BOTH copies, byte for byte, nothing recomputed: THIS FILE'S BUYER SIDE NEVER CALLS THE TAX ENGINE), COUNTERS (a request in
 *     text or numbers, never a computation; the seller prices it as round N+1) or REJECTS (it ends; both sides see it).
 *   · An amendment after agreement is the same: the seller proposes the change priced; the buyer asks for one (a request) and the seller prices it.
 *   · A round the engine cannot price (a seller with no country or tax setup, a party missing) is REFUSED like a send: 503 MONEY_NOT_COMPUTED (the owner 2026-11-02). A tax is never guessed.
 *
 * ── ⭐ MONEY-NEUTRAL (the owner, 25 Oct): the mechanism — propose, accept, counter, reject, rounds on one chit, both timelines, the bell, the event — carries no money of its own. A round that carries
 * TERMS (a date, a scope, a note: `terms`) is agreed by either party with the other and becomes business_json.agreed; no price, currency, seller, tax or jurisdiction is involved. The money layer
 * above (the seller prices, the quotation, the invoice) applies only to a round that carries lines with amounts.
 *
 * ── ⚠️ STALE IS REFUSED IN WORDS. Accepting a round that a newer round has replaced, or whose lines have changed since (a different hash of the live lines and the invoice), is a 409: the version the
 * person is looking at is not the version they would be agreeing to.
 */
const { withEntity, onEntity, query } = require('../db');
const log = require('./logger');
const schema = require('./schema');
const canon = require('./canon');
const currencyCells = require('./currency-cells');
const invoiceIssued = require('./invoice-issued'); /* ACC-192: an issued invoice is never rewritten by a round */
const priceNote = require('./price-note'); /* ACC-192 1b + 2: a price change on an issued invoice is a credit note (lower) or a debit note (raise) against it */
const amend = require('./amend');
const addressBook = require('./ctpaddress');
const ctpReturn = require('./ctpreturn');
const { boundRead } = require('./bound-read'); /* SEC-198: the identities read runs under its own id's binding */

const NOTE_MAX = 2000;
const NOT_SET_UP = 'Proposals are not set up on this installation yet.';
/** a refusal a route can answer as it is: status, a registered code, words a person can read */
const refused = (status, code, message) => Object.assign(new Error(message), { status, code, refused: true });

const sameId = (left, right) => String(left) === String(right);

/* ── reading my copy ────────────────────────────────────────────────────────────────────────────────────── */
/** the line_id of each live line row, in order; [] when the rows cannot be read (lines are then addressed by position) */
async function readLineIds(db, entity_id, chit_id) {
  try {
    const found = await db.query('SELECT line_id FROM chit_line WHERE entity_id = $1 AND chit_id = $2 ORDER BY seq, line_id', [entity_id, chit_id]);
    return found.rows.map((row) => row.line_id);
  } catch (e) {
    log.fellBack('chit-proposal: the live line rows were not read — lines are addressed by position', e);
    return [];
  }
}

/** my copy of a chit as a proposal sees it: header, lines (with their ids), amendments, proposals and the live set; null when I hold no copy */
async function readCopy(entity_id, chit_id) {
  return withEntity(entity_id, async (db) => {
    const header = await db.query('SELECT sender_entity_id, purpose, business_json, summary_json, all_recipients FROM chit_header WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit_id, entity_id]);
    if (!header.rows.length) return null;
    const detail = (await db.query('SELECT line_items, currency_code FROM chit_detail WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit_id, entity_id])).rows[0] || {};
    const amendments = await db.query('SELECT line_index, line_id, seq, line FROM chit_line_amendment WHERE entity_id = $1 AND chit_id = $2 ORDER BY line_index, seq', [entity_id, chit_id]);
    const rowIds = await readLineIds(db, entity_id, chit_id);
    const proposals = await db.query('SELECT * FROM chit_proposal WHERE entity_id = $1 AND chit_id = $2 ORDER BY created_at, round', [entity_id, chit_id]);
    const items = Array.isArray(detail.line_items) ? detail.line_items : [];
    const lines = items.map((line, index) => Object.assign({}, line, { line_id: line.line_id || rowIds[index] || null }));
    return { header: header.rows[0], currency_code: detail.currency_code, lines, amendments: amendments.rows, proposals: proposals.rows, live: amend.liveSet(lines, amendments.rows) };
  });
}

/** a counter bill carries the till's bill number and id: the counter sells it, whoever it is sent to */
const isCounterBill = (bizJson) => !!(bizJson.bill_no && bizJson.till && bizJson.till.id);

/** the recipients named on the header who are not the sender */
function othersOnChit(header, sender) {
  const named = Array.isArray(header.all_recipients) ? header.all_recipients : [];
  return named.filter((entry) => entry && entry.entity_id && String(entry.entity_id) !== sender);
}

/** who sells and who buys on this chit — the same two questions a send asks (routes/chits sendIds), asked of the header: the seller of an order is its single recipient, otherwise the sender */
function partiesOf(header) {
  const orderLike = /^(order|offer)$/.test(String(header.purpose || ''));
  const counterBill = isCounterBill(header.business_json || {});
  const sender = String(header.sender_entity_id);
  const recipients = othersOnChit(header, sender);
  const toIds = recipients.filter((entry) => entry.role === 'receiver').map((entry) => String(entry.entity_id));
  const sellerId = orderLike && !counterBill && toIds.length === 1 ? toIds[0] : sender;
  const buyerId = counterBill ? null : orderLike ? sender : toIds.length === 1 ? toIds[0] : null;
  const everyone = [...new Set([sender].concat(recipients.map((entry) => String(entry.entity_id))))];
  return { sellerId, buyerId, everyone };
}
const parties = (copy) => partiesOf(copy.header);

/** the parties a round may be put to as a TO party: the sender and every receiver (a CC or a For holds a copy but is only told) */
function toPartiesOf(header) {
  const sender = String(header.sender_entity_id);
  const receivers = othersOnChit(header, sender).filter((entry) => entry.role === 'receiver').map((entry) => String(entry.entity_id));
  return [sender].concat(receivers);
}

/** the one buyer of a chit that partiesOf cannot name (a counter bill's customer): its single receiver who is not the seller; null when there are several */
function soleBuyerOf(header, sellerId) {
  const others = toPartiesOf(header).filter((id) => !sameId(id, sellerId));
  return others.length === 1 ? others[0] : null;
}

/**
 * WHO A ROUND IS PUT TO (R3-05, R3-01) — the ONE rule both doors ask: a priced round (pro-forma, change) goes to the chit's buyer, a request to its seller, a terms round to the To parties other than its proposer.
 * A CC or For party is told of a round and never decides it. → the entity ids that may decide it ([] when no one can be named: more than one buyer)
 */
function addresseesOf(copy, row) {
  const group = parties(copy);
  if (row.kind === 'request') return [group.sellerId];
  if (row.kind === 'terms') return toPartiesOf(copy.header).filter((id) => !sameId(id, row.from_entity_id));
  return [group.buyerId || soleBuyerOf(copy.header, group.sellerId)].filter(Boolean);
}
/** may this entity decide this round? (the one rule: the local door, the screen's awaiting_me and a decision that arrived all ask it) */
const isAddressee = (copy, row, entityId) => addresseesOf(copy, row).some((id) => sameId(id, entityId));

/** a round I have accepted that waits for the proposer's installation to confirm it (nothing is applied on my copy until then) */
const isAwaiting = (row) => row.status === 'proposed' && !!row.decided_at;

/** how long an acceptance waits for the other side's confirmation before the decider may take it back (a peer that never confirms must not leave a screen stuck) */
const AWAIT_WITHDRAW_HOURS = 24;
const awaitingStale = (row) => Date.now() - new Date(row.decided_at).getTime() > AWAIT_WITHDRAW_HOURS * 3600 * 1000;
const STILL_AWAITING_WORDS = 'You accepted this and it is waiting for the other side to confirm. Nothing else can be done on this chit until they do, or until you take the acceptance back after ' + AWAIT_WITHDRAW_HOURS + ' hours.';
const WITHDRAWN_WORDS = 'You took your acceptance back. The round is open again: accept it again, or answer it.';

/** a hash of what the agreed record is NOW: the live lines and the invoice. A proposal remembers the hash it was made against; a different one when it is accepted means it is stale */
function baseHashOf(copy) {
  const bizJson = copy.header.business_json || {};
  return canon.hash(JSON.parse(JSON.stringify({ lines: copy.live.map((entry) => entry.live), invoice: bizJson.invoice || null, agreed: bizJson.agreed || null })));
}

/** the local copies of a chit: mine, and every other party whose row is in THIS database (a business on another installation has its own database and is told by an event) */
async function localGroup(entity_id, copy) {
  const group = [entity_id];
  for (const id of parties(copy).everyone) {
    if (sameId(id, entity_id) || group.includes(id)) continue;
    const where = await addressBook.resolve(id);
    /* reviews1 EL F3: {local:true, resolved:false} means the topology could not be read — not 'mine'. Refuse the round before any copy is written (mint.deliver's rule). */
    if (where.resolved === false) throw refused(503, 'CTP_UNRESOLVABLE', 'Where one of the parties is hosted could not be read just now, so nothing was written. Try again in a moment.');
    if (where.local !== false) group.push(id);
  }
  return group;
}

/* ── the lines of a pricing, and the money of them (the seller's side only) ─────────────────────────────── */
/** the seller's overrides looked up by line id and by line position */
function overrideLookup(overrides) {
  const byId = new Map();
  const byIndex = new Map();
  for (const item of overrides || []) {
    if (item && item.line_id) byId.set(String(item.line_id), item);
    else if (item && Number.isInteger(Number(item.line_index))) byIndex.set(Number(item.line_index), item);
  }
  return { byId, byIndex };
}

const hasValue = (value) => value != null && value !== '';

/** the price and quantity an override asks for, over the current line's; a non-number is refused in words */
function priceAndQuantity(override, current) {
  const price = hasValue(override.price) ? Number(override.price) : current.price;
  const quantity = hasValue(override.quantity) ? Number(override.quantity) : current.quantity;
  const badPrice = override.price != null && !Number.isFinite(price);
  const badQuantity = override.quantity != null && !Number.isFinite(quantity);
  if (badPrice || badQuantity) throw refused(400, 'PROPOSAL_BAD', 'A price and a quantity must be numbers.');
  require('./chit-proposal-money').refuseLine(price, quantity); /* LV-02 */
  return { price, quantity };
}

/** the whole replacement line an override proposes: the allowed fields from what was given, else from the current line, with the new price and quantity over them */
function replacementOf(override, current, amounts) {
  const given = override.line && typeof override.line === 'object' ? override.line : {};
  const replacement = {};
  for (const field of amend.LINE_FIELDS) {
    if (given[field] !== undefined) replacement[field] = given[field];
    else if (current[field] !== undefined) replacement[field] = current[field];
  }
  replacement.price = given.price !== undefined && override.price == null ? Number(given.price) : amounts.price;
  replacement.quantity = given.quantity !== undefined && override.quantity == null ? Number(given.quantity) : amounts.quantity;
  return replacement;
}

/** the override that names this line, by its id first and then by its position */
function overrideOf(original, index, lookup) {
  const byId = original.line_id ? lookup.byId.get(String(original.line_id)) : null;
  return byId || lookup.byIndex.get(index);
}

/** one live line priced from its override (if any): { edit?, line? } — the correction to apply on acceptance and the line as the tax engine should see it */
function priceOneLine(copy, entry, index, lookup) {
  const original = copy.lines[index] || entry.original || {};
  const override = overrideOf(original, index, lookup);
  const current = entry.live;
  if (!current) return {}; /* already removed: it counts nowhere */
  if (!override) return { line: Object.assign({}, original, current) };
  const edit = { line_index: index, line_id: original.line_id || null, reason_code: 'rate_agreed', reason: override.note || null };
  if (override.remove || override.line === null) return { edit: Object.assign(edit, { line: null }) };
  const amounts = priceAndQuantity(override, current);
  const replacement = replacementOf(override, current, amounts);
  const line = Object.assign({}, original, replacement, { list_price: amounts.price });
  delete line.total; /* ACC-253: the engine works the line out from price, quantity and discount; the issued line's old total does not travel with a new price */
  return { edit: Object.assign(edit, { line: replacement }), line };
}

/**
 * The proposed version of the lines from the seller's overrides ({ line_id | line_index, price?, quantity?, remove?, note? }): the corrections to apply on acceptance (lib/amend shape) and the
 * lines as the tax engine should see them (the original's rating fields kept, the amended price and quantity over them, no total: the engine works it out).
 */
function priceLines(copy, overrides) {
  const lookup = overrideLookup(overrides);
  const edits = [];
  const lines = [];
  copy.live.forEach((entry, index) => {
    const step = priceOneLine(copy, entry, index, lookup);
    if (step.edit) edits.push(step.edit);
    if (step.line) lines.push(step.line);
  });
  return { edits, lines };
}

/* ── proposing ─────────────────────────────────────────────────────────────────────────────────────────── */
const ready = () => schema.hasTable('chit_proposal');

/**
 * ⭐ INTERNATIONAL TRADE IS A DEAL TYPE (Athi, 25 Oct 2026, DECISIONS 14:10). A chit is an international deal only when another party ON IT lives on another installation (its stub links to an
 * installation: lib/ctpreturn remoteParties, the one definition). ONLY those chits get proposals, rounds, the quotation / jurisdiction fields and the status and dispute bells. A domestic or
 * same-installation chit behaves exactly as it did before 25 Oct: an amendment is direct, and a proposal on it is refused in words.
 */
async function isInternationalDeal(entity_id, chit_id) {
  return (await ctpReturn.remoteParties(entity_id, chit_id)).length > 0;
}

/**
 * usesRfq(entity_id, chit_id[, business_json]) — THE gate (DECISIONS 14:10 and its addition): a chit uses proposals, rounds, the quotation / jurisdiction fields and the status and dispute
 * bells when it is an international deal OR it was composed as an RFQ (`business_json.deal_type === 'rfq'`, "Ask for a quote", chosen at compose; a domestic chit with two local parties may opt in; the cart stays the default).
 * Anything else behaves exactly as it did before 25 Oct. Pass the chit's business_json when the caller already holds it (no read); otherwise it is read from my copy.
 */
async function usesRfq(entity_id, chit_id, business_json) {
  if (await isInternationalDeal(entity_id, chit_id)) return true;
  let bizJson = business_json;
  if (bizJson === undefined) {
    const found = await withEntity(entity_id, (db) => db.query('SELECT business_json FROM chit_header WHERE chit_id = $1 AND entity_id = $2 LIMIT 1', [chit_id, entity_id]));
    bizJson = found.rows[0] && found.rows[0].business_json;
  }
  return !!bizJson && typeof bizJson === 'object' && bizJson.deal_type === 'rfq';
}

/** write one proposal row on one copy (idempotent by proposal id) */
async function writeRow(entity_id, row) {
  const json = (value) => (value ? JSON.stringify(value) : null);
  await withEntity(entity_id, (db) =>
    db.query(
      `INSERT INTO chit_proposal (proposal_id, entity_id, chit_id, round, kind, from_entity_id, from_bridge_id, from_name, status, edits, request, invoice, summary, currency_code, tax_note, base_hash, note, terms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'proposed',$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17::jsonb)
       ON CONFLICT (proposal_id, entity_id) DO NOTHING`,
      [
        row.proposal_id, entity_id, row.chit_id, row.round, row.kind, row.from_entity_id, row.from_bridge_id, row.from_name || null,
        json(row.edits), json(row.request), json(row.invoice), json(row.summary), row.currency_code || null, row.tax_note || null, row.base_hash || null, row.note || null, json(row.terms)
      ]
    )
  );
}

const setStatus = (entity_id, proposal_id, status, actorName) =>
  withEntity(entity_id, (db) => db.query("UPDATE chit_proposal SET status = $3, decided_at = now(), decided_by = $4 WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed'", [entity_id, proposal_id, status, actorName || null]));

const logRow = (entity_id, chit_id, actor_id, actor_name, action, detail, givenDb = null) =>
  onEntity(entity_id, givenDb, (db) =>
    db.query(`INSERT INTO state_log (chit_id, entity_id, action, action_by_identity_id, action_by_display_name, detail) VALUES ($1,$2,$3,$4,$5,$6)`, [chit_id, entity_id, action, actor_id, actor_name, String(detail).slice(0, 500)])
  );

/** the words a timeline row and a bell carry */
const WHAT = { proposed: 'Quotation proposed', accepted: 'Quotation accepted', rejected: 'Quotation rejected', countered: 'Re-quote asked' };

/** what rings for the other party: the same events.emit every local action uses */
function ring(to_ids, chit_id, what, actorName) {
  try {
    const targets = (to_ids || []).filter(Boolean);
    if (targets.length) require('./events').emit(targets, { kind: 'proposal', id: chit_id, what, who: actorName || null });
  } catch (e) {
    log.warn('chit-proposal: the bell did not ring', { chit_id, error: String((e && e.message) || e) });
  }
}

/** the identity row's bridge id and name (a proposal names who put it forward) */
async function bridgeOf(entity_id) {
  const found = await boundRead(query, entity_id, 'SELECT bridge_id, display_name FROM identities WHERE identity_id = $1', [entity_id]);
  return found.rows[0] || { bridge_id: null, display_name: null };
}

/** a country of a business, by the one reader (lib/profile countryOf over its identities row); null when none is stated — never assumed */
async function countryOf(entity_id) {
  try {
    const found = await boundRead(query, entity_id, 'SELECT country, gstn FROM identities WHERE identity_id = $1', [entity_id]);
    const row = found.rows[0] || {};
    return require('./profile').countryOf({ country: row.country, gstin: row.gstn }) || null;
  } catch (e) {
    log.fellBack('chit-proposal: the seller country was not read — stated as none', e);
    return null;
  }
}

/** the seller's own money by the one resolver; null when it cannot be read */
async function sellerCurrency(entity_id) {
  try {
    return await require('./regional').currencyFor(entity_id);
  } catch (e) {
    log.fellBack('chit-proposal: the seller currency was not read — the chit’s own is used', e);
    return null;
  }
}

const isOtherMoney = (currency, askedCurrency) => !!currency && !!askedCurrency && currency !== askedCurrency;
const isOtherCountry = (asked, sellerCountry) => !!sellerCountry && !!asked && !!asked.buyer_country && asked.buyer_country !== sellerCountry;

/**
 * The two jurisdictions a priced round carries: the seller's (country, currency, installation) and the buyer's (stamped on the request at send). `document` is 'quotation' while the chit is asked from
 * somewhere else or priced in another currency — only the ACCEPTED round is the pro-forma (applyVersion sets that). The buyer's duty and taxes are never computed.
 */
function jurisdictionOf(asked, sellerCountry, currency, askedCurrency) {
  const crossing = !!asked || isOtherMoney(currency, askedCurrency) || isOtherCountry(asked, sellerCountry);
  return Object.assign({}, asked || {}, {
    seller_country: sellerCountry,
    seller_currency: currency,
    seller_installation: process.env.INSTALLATION_KEY || null,
    document: crossing ? 'quotation' : 'pro_forma',
    buyer_duty_and_taxes: crossing ? 'not_included' : undefined
  });
}

/** the terms of a money-free round: a small flat object of text, numbers and flags (a date, a scope…), each bounded */
function termsOf(input) {
  const out = {};
  for (const key of Object.keys(input).slice(0, 20)) {
    const value = input[key];
    if (value === null || value === undefined || typeof value === 'object') continue;
    out[String(key).slice(0, 60)] = typeof value === 'string' ? value.slice(0, 500) : value;
  }
  return out;
}

/**
 * Everything every kind of round needs, read once: my copy (checked), the parties, the note, the newest round and the next round number, and the row that every kind completes.
 * ONE chit per deal, ONE count of rounds: the buyer's request that the chit IS is round 1; every version put forward after it (the seller's priced reply, a counter, the next price) is the next round.
 */
async function openContext(entity_id, chit_id, input, actor) {
  if (!(await ready())) throw refused(503, 'PROPOSAL_NOT_SETUP', NOT_SET_UP);
  const copy = await readCopy(entity_id, chit_id);
  if (!copy) throw refused(404, 'NOT_FOUND', 'Chit not found');
  await withEntity(entity_id, (db) => require('./rail-status').refuseClosed(db, entity_id, chit_id, 'priced again')); /* ORD-107 */
  if (!(await usesRfq(entity_id, chit_id, copy.header.business_json))) {
    throw refused(409, 'PROPOSAL_DOMESTIC', 'Proposals are for deals with a business on another installation, or a chit made as an RFQ (ask for a quote). On this chit, change it directly.');
  }
  if (!toPartiesOf(copy.header).some((id) => sameId(id, entity_id))) throw refused(403, 'PROPOSAL_NOT_YOURS', 'A round is put forward by the parties this chit is addressed to. You are told of it, and cannot answer it.');
  if (copy.proposals.some(isAwaiting)) throw refused(409, 'PROPOSAL_CLOSED', STILL_AWAITING_WORDS);
  const note = input.note ? String(input.note).slice(0, NOTE_MAX) : null;
  const rounds = copy.proposals.map((row) => row.round);
  const nextRound = (rounds.length ? Math.max(...rounds) : 1) + 1;
  const mineRow = await bridgeOf(entity_id);
  const row = { proposal_id: require('crypto').randomUUID(), chit_id, from_entity_id: entity_id, from_bridge_id: mineRow.bridge_id, from_name: actor.name || mineRow.display_name, note, base_hash: baseHashOf(copy) };
  return { copy, group: parties(copy), note, latest: copy.proposals[copy.proposals.length - 1] || null, nextRound, row };
}

/** the open round a new one replaces on every copy, and what becomes of it: { old, oldStatus } (superseded: same side replaced it · countered: the other side answered it with a request) */
function replacing(latest, statusOf) {
  if (!latest || latest.status !== 'proposed') return { old: null, oldStatus: null };
  return { old: latest, oldStatus: statusOf(latest) };
}

/** a money-free round: either party puts terms forward (a date, a scope, a note); the other agrees, counters or rejects. No price, currency, tax or seller is involved */
function termsRound(ctx, entity_id, input) {
  const terms = termsOf(input.terms);
  if (!Object.keys(terms).length && !ctx.note) throw refused(400, 'PROPOSAL_BAD', 'Say what you are proposing: a date, a scope, a note.');
  const fields = { round: ctx.nextRound, kind: 'terms', terms, currency_code: null };
  return Object.assign({ fields }, replacing(ctx.latest, (latest) => (sameId(latest.from_entity_id, entity_id) ? 'superseded' : 'countered')));
}

/**
 * ACC-301 · the price basis a note on an ISSUED invoice is priced on: the invoice's own (price-note.priceBasisOf). One that cannot be told is refused in words, exactly as a
 * round the engine cannot price is (503 MONEY_NOT_COMPUTED) — the live flag would price it on a basis it was never issued on. Provisional (unfrozen) copies are not asked: they read the live flag by design.
 */
function issuedBasisOf(business) {
  const basis = priceNote.priceBasisOf(business.invoice);
  if (basis === null) throw refused(503, 'MONEY_NOT_COMPUTED', 'The money could not be worked out: this invoice does not say which price basis it was issued on (whether its prices held the tax), so a note cannot be priced on it. Tell us; nothing was written.');
  return basis;
}

/**
 * the money of the seller's lines, by THE ONE calculation a send uses (lib/send-money invoiceOfLines, ACC-206) at the seller's installation → { invoice, block }.
 * The header's figures are COPIED off the engine's invoice (routes/chits moneyOfInvoice). ONE RULE ON EVERY PATH (Athi 2026-11-02, "refuse both"): a round
 * the engine cannot price (a party missing, no country or tax setup, the engine threw) is REFUSED exactly as a send is — 503 MONEY_NOT_COMPUTED in the
 * same words — never accepted as a round with no tax. Nothing is written: the refusal comes before the round's row.
 */
async function priceMoney(ctx, lines, currency, asNote) {
  const business = ctx.copy.header.business_json || {};
  /* ACC-192: a NOTE is its own document and carries its own date: the original invoice's billed_at is left out, so the engine dates the note today (price-note.noteInvoice restamps the date at issue).
     The rate is the line's own, stamped when the invoice was issued — the engine call does no date lookup of a rate (checked: tax-lines.invoiceFor uses `at` for DocDtls.Dt only). */
  const noted = Object.assign({}, business);
  if (asNote) delete noted.billed_at;
  const question = { lines, sellerId: ctx.group.sellerId, buyerId: ctx.group.buyerId, business_json: noted, purpose: asNote ? 'credit_note' : undefined, currency_code: currency }; /* CTRY-139: a note (credit or debit, one rule) is never price-banded: its delta lines keep the rate they carry */
  if (asNote) question.priceIncludesTax = issuedBasisOf(business); /* ACC-301: a note keeps the basis its invoice was issued on, never the live flag */
  let invoice;
  try {
    invoice = await require('./send-money').invoiceOfLines(question);
  } catch (e) {
    /* XC-1119: a pack-missing refusal passes through in its own words; anything else is the 503 */
    throw require('./no-pack-words').refusalOr(e, () => {
      log.warn('proposal.money-not-computed', { entity_id: ctx.group.sellerId, why: String((e && e.message) || e) });
      return refused(503, 'MONEY_NOT_COMPUTED', 'The money could not be worked out: ' + String((e && e.message) || 'the tax engine did not answer') + '. Try again; if it repeats, tell us.');
    });
  }
  return { invoice, block: require('../routes/chits').moneyOfInvoice(invoice, currency) };
}

/** the money a priced round is in: the one stated, else the seller's own, else the chit's; none is refused in words */
async function roundCurrency(entity_id, input, copy) {
  const stated = input.currency_code || (await sellerCurrency(entity_id)) || copy.currency_code || '';
  const currency = String(stated).toUpperCase();
  if (!currency) throw refused(400, 'PROPOSAL_BAD', 'Say which currency the prices are in.');
  return currency;
}

/** a priced round after one was accepted is a change; the first is the pro-forma */
const pricedKindOf = (copy) => (copy.proposals.some((item) => item.status === 'accepted') ? 'change' : 'pro_forma');

/** the seller prices: the one calculation, at the seller's installation → the round's fields, and the open round it replaces */
async function sellerRound(ctx, entity_id, input) {
  const { copy, group, row } = ctx;
  const priced = priceLines(copy, input.lines);
  const prepared = priced.edits.length ? amend.prepare(priced.edits) : [];
  if (prepared.length) await withEntity(entity_id, (db) => amend.guard(db, entity_id, row.chit_id, prepared));
  const currency = await roundCurrency(entity_id, input, copy);
  currencyCells.assertRound(input.lines, currency); /* CUR-1: a line that names another currency than the round's is refused, never read as the round's money */
  if (await invoiceIssued.isIssued(entity_id, row.chit_id)) return noteRound(ctx, { priced, currency, asked: input.lines }); /* ACC-192: the issued invoice stays; a lowering is priced as a credit note, a raise as a debit note */
  const priced2 = await priceMoney(ctx, priced.lines, currency);
  /* the two jurisdictions (DECISIONS 13:10): what the chit was asked under (the buyer's country, stamped at send) and what the seller prices it under. A quotation until accepted whenever they differ. */
  const jurisdiction = jurisdictionOf((copy.header.business_json || {}).jurisdiction || null, await countryOf(group.sellerId), currency, copy.currency_code);
  const fields = {
    round: ctx.nextRound,
    kind: pricedKindOf(copy),
    edits: prepared.length ? priced.edits : [],
    invoice: priced2.invoice,
    summary: { money: priced2.block, total_value: priced2.block.total, jurisdiction } /* ACC-206: total_value IS money.total — the engine's, never the net */,
    currency_code: currency,
    tax_note: null /* a priced round is always the engine's (priceMoney refuses otherwise); the column stays for rounds stored before 2 Nov */
  };
  return Object.assign({ fields }, replacing(ctx.latest, () => 'superseded'));
}

/** a round on an ISSUED invoice (ACC-192): the engine prices the CHANGED LINES ONLY, at the invoice's own date (never total_new minus total_old); the round carries that note's invoice and money, the invoice itself is untouched */
async function noteRound(ctx, { priced, currency, asked }) {
  priceNote.refuseAddedLines(ctx.copy, asked); /* a line the invoice does not have is a new sale, not a note */
  const delta = priceNote.deltaOf(ctx.copy, priced.edits);
  priceNote.purposeOf(delta.direction, await countryOf(ctx.group.sellerId)); /* a raise needs the seller pack's document; none is refused now, before a round exists */
  const note = await priceMoney(ctx, delta.lines, currency, true);
  const fields = { round: ctx.nextRound, kind: 'change', edits: priced.edits, invoice: note.invoice, summary: { money: note.block, total_value: note.block.total }, currency_code: currency, tax_note: null };
  return Object.assign({ fields }, replacing(ctx.latest, () => 'superseded'));
}

/** one asked line, bounded: what and how many, a wanted price as TEXT (never a computation) */
function askedLine(item) {
  return {
    line_id: item.line_id || null,
    line_index: Number.isInteger(Number(item.line_index)) ? Number(item.line_index) : null,
    quantity: hasValue(item.quantity) ? Number(item.quantity) : null,
    requested_price: item.requested_price != null ? String(item.requested_price).slice(0, 80) : null,
    remove: !!item.remove,
    note: item.note ? String(item.note).slice(0, 300) : null
  };
}

/** the buyer asks: what and how many, a wanted price as text — never a computation → the round's fields, and the open round it replaces */
function buyerRound(ctx, input) {
  const asked = (Array.isArray(input.lines) ? input.lines : []).filter(Boolean).map(askedLine);
  if (!asked.length && !ctx.note) throw refused(400, 'PROPOSAL_BAD', 'Say what you are asking for: the lines and quantities, or a note.');
  if (asked.some((item) => item.quantity !== null && !Number.isFinite(item.quantity))) throw refused(400, 'PROPOSAL_BAD', 'A quantity must be a number.');
  const fields = { round: ctx.nextRound, kind: 'request', request: { lines: asked }, currency_code: null };
  return Object.assign({ fields }, replacing(ctx.latest, (latest) => (latest.kind === 'request' ? 'superseded' : 'countered')));
}

/** a terms input is an object of terms and no lines (the money-free kind) */
const isTermsInput = (input) => !!input.terms && typeof input.terms === 'object' && !Array.isArray(input.terms) && !Array.isArray(input.lines);

/** which kind of round this is: terms · the seller's pricing · the buyer's request */
function buildRound(ctx, entity_id, input) {
  if (isTermsInput(input)) return termsRound(ctx, entity_id, input);
  if (sameId(entity_id, ctx.group.sellerId)) return sellerRound(ctx, entity_id, input);
  return buyerRound(ctx, input);
}

/** the round on ONE local copy: its row, the replaced round's new status, the timeline row */
async function keepRound(copyOwner, entity_id, row, round, actor) {
  await writeRow(copyOwner, row);
  if (round.old) await setStatus(copyOwner, round.old.proposal_id, round.oldStatus, actor.name);
  const what = row.kind === 'request' ? 'Re-quote asked' : 'Change proposed';
  await logRow(copyOwner, row.chit_id, entity_id, row.from_name, 'proposal_proposed', what + ' — round ' + row.round + (row.tax_note ? ' (' + row.tax_note + ')' : ''));
}

/** the event a party on another installation is told: the round as it was issued, and which open round it replaces */
function crossingEvent(row, round, note) {
  return {
    proposal_id: row.proposal_id, round: row.round, version: row.kind, edits: row.edits || null, request: row.request || null, invoice: row.invoice || null, summary: row.summary || null,
    currency_code: row.currency_code || null, tax_note: row.tax_note || null, base_hash: row.base_hash, note, by_name: row.from_name,
    terms: row.terms || null, replaces: round.old ? round.old.proposal_id : null, replaces_status: round.oldStatus
  };
}

/** write the round on every local copy, tell every remote party by an event, ring the local others → the answer the door gives */
async function putForward(ctx, entity_id, round, actor) {
  const row = Object.assign(ctx.row, round.fields);
  const { oldStatus } = round;
  const local = await localGroup(entity_id, ctx.copy);
  for (const id of local) await keepRound(id, entity_id, row, round, actor);
  const crossed = await ctpReturn.onProposal(entity_id, row.chit_id, crossingEvent(row, round, ctx.note));
  ring(local.filter((id) => !sameId(id, entity_id)), row.chit_id, row.kind === 'request' || oldStatus === 'countered' ? 'countered' : 'proposed', row.from_name);
  return { proposal_id: row.proposal_id, round: row.round, kind: row.kind, status: 'proposed', terms: row.terms || null, money: row.summary ? row.summary.money : null, tax_note: row.tax_note || null, ctp: crossed };
}

/**
 * propose(entity_id, chit_id, input, actor) — ONE door for the three ways a version is put forward.
 *   the SELLER sends { lines: [{ line_id|line_index, price?, quantity?, remove?, note? }], currency_code?, note } → a priced proposal (pro-forma round N, or a change after agreement); computed HERE
 *   any OTHER party sends { lines: [{ line_id|line_index, quantity?, requested_price?, note? }], note } → a request: recorded as asked, never priced, for the seller to price
 * → { proposal_id, round, kind, status, money?, tax_note?, ctp? }   or throws a refusal (lib refused()). A chit with nobody else on it returns null: the caller amends directly, as it always did.
 */
async function propose(entity_id, chit_id, input, actor) {
  const ctx = await openContext(entity_id, chit_id, input, actor);
  const round = await buildRound(ctx, entity_id, input);
  return putForward(ctx, entity_id, round, actor);
}

/* ── deciding ──────────────────────────────────────────────────────────────────────────────────────────── */
/** one proposal row of one copy, or null */
const readRow = (entity_id, chit_id, proposal_id) =>
  withEntity(entity_id, (db) => db.query('SELECT * FROM chit_proposal WHERE entity_id = $1 AND chit_id = $2 AND proposal_id = $3', [entity_id, chit_id, proposal_id])).then((found) => found.rows[0] || null);

/** the refusals about WHO decides what: not the proposer · a request is priced, never accepted · the one the round is put to (a CC or For never decides) */
function deciderProblem(copy, row, decider_id, decision) {
  if (sameId(row.from_entity_id, decider_id)) throw refused(403, 'PROPOSAL_NOT_YOURS', 'You made this proposal; the other side decides it.');
  if (decision === 'accept' && row.kind === 'request') throw refused(409, 'PROPOSAL_BAD', 'This is a request. Answer it with a priced proposal.');
  if (!isAddressee(copy, row, decider_id)) throw refused(403, 'PROPOSAL_NOT_YOURS', 'This round is put to the other party, not to you. Only they can accept, counter or reject it.');
}

/**
 * the refusals before anyone is changed: not found · not yours to decide · a request is priced, not accepted · already decided · not the newest round → the row being decided.
 * THE ONE SET, asked by both doors (R3-01): the local route with the person deciding, and a decision that arrived from another installation with its stub (lib/ctpreturn) — no second copy of these tests.
 */
function decidableRow(copy, decider_id, proposal_id, decision) {
  const row = copy.proposals.find((item) => item.proposal_id === proposal_id);
  if (!row) throw refused(404, 'PROPOSAL_NOT_FOUND', 'No such proposal on this chit.');
  deciderProblem(copy, row, decider_id, decision);
  if (row.status !== 'proposed') throw refused(409, 'PROPOSAL_CLOSED', 'This proposal is already ' + row.status + '.');
  const newest = copy.proposals[copy.proposals.length - 1];
  if (newest.proposal_id !== row.proposal_id) throw refused(409, 'PROPOSAL_STALE', 'A newer round has replaced this one, so it cannot be ' + decision + 'ed. Look at the newest.');
  return row;
}

/** accept on every local copy: everyone here is checked BEFORE anyone is changed (a delivered line that the version removes refuses the whole acceptance, in the words amend gives) */
async function acceptHere(local, entity_id, chit_id, row, copy, actor) {
  if (row.base_hash !== baseHashOf(copy)) throw refused(409, 'PROPOSAL_STALE', 'The lines or the invoice have changed since this was proposed, so it cannot be accepted as it stands. Ask for a new round.');
  const rows = [];
  for (const id of local) {
    const mine = id === entity_id ? row : await readRow(id, chit_id, row.proposal_id);
    if (!mine || mine.status !== 'proposed') throw refused(409, 'PROPOSAL_CLOSED', 'This proposal is not open on every copy here.');
    if (mine.edits && mine.edits.length) await withEntity(id, (db) => amend.guard(db, id, chit_id, amend.prepare(mine.edits)));
    rows.push([id, mine]);
  }
  const awaiting = await settleAccept(local, entity_id, chit_id, row, copy, actor);
  if (awaiting) {
    await markAwaiting(entity_id, row.proposal_id, actor.name);
    return { awaiting };
  }
  await decidedOnce(rows, chit_id, copy, row, actor);
  return { awaiting: null };
}

/**
 * R3-02 · A DECISION IS APPLIED WHERE THE ROUND WAS MADE FIRST. A round whose proposer is on another installation waits: nothing changes on my copy until that installation has applied the accept
 * and confirmed it back, so a round it has since replaced can never leave the two copies holding different money. → 'proposer' when it must wait, else null (apply here now).
 * A note round (credit or debit on an issued invoice) is also checked here: only the PAYER accepts a raise, and the seller here issues the note BEFORE anyone is changed (a refused issue leaves every copy as it was).
 */
async function settleAccept(local, entity_id, chit_id, row, copy, actor) {
  const note = await isNoteRound(entity_id, chit_id, row);
  if (note) priceNote.refuseNotPayer(priceNote.deltaOf(copy, row.edits).direction, parties(copy).buyerId, entity_id);
  if (!local.includes(String(row.from_entity_id))) return 'proposer';
  if (note) await issueMarked(local, chit_id, row, copy, actor);
  return null;
}

/**
 * a NOTE round is marked as being accepted (committed) BEFORE its note is issued: a No finds the mark and is refused, so a note is never issued for a round that ends rejected. A refused issue takes
 * the mark off again. A mark left by a server that stopped is taken over after two minutes. No row is held while the note is sent.
 */
async function issueMarked(local, chit_id, row, copy, actor) {
  const first = firstCopyOf(local, copy);
  const marked = await withEntity(first, (db) => db.query("UPDATE chit_proposal SET decided_at = now(), decided_by = $3 WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed' AND (decided_at IS NULL OR decided_at < now() - interval '2 minutes')", [first, row.proposal_id, actor.name || null]));
  if (!marked.rowCount) throw refused(409, 'PROPOSAL_CLOSED', ANSWERED);
  try {
    await issueNote(parties(copy).sellerId, chit_id, row);
  } catch (e) {
    await withEntity(first, (db) => db.query("UPDATE chit_proposal SET decided_at = NULL, decided_by = NULL WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed'", [first, row.proposal_id]));
    throw e;
  }
}

/** I accepted a round whose proposer is elsewhere: mark it, so that only the proposer's confirmation of THIS acceptance is ever taken for it (R3-01) */
async function markAwaiting(entity_id, proposal_id, actorName) {
  const marked = await withEntity(entity_id, (db) => db.query("UPDATE chit_proposal SET decided_at = now(), decided_by = $3 WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed' AND decided_at IS NULL", [entity_id, proposal_id, actorName || null]));
  if (!marked.rowCount) throw refused(409, 'PROPOSAL_CLOSED', ANSWERED);
}

/** is this round a NOTE round (credit or debit): it moves money and the invoice on my copy is issued (the one test, lib/invoice-issued) */
async function isNoteRound(entity_id, chit_id, row) {
  return movesMoneyOf(row) && row.kind !== 'terms' && (await invoiceIssued.isIssued(entity_id, chit_id));
}

/** the seller's installation issues the note for this round (idempotent), from the seller's own copy */
async function issueNote(sellerId, chit_id, row) {
  const copy = await readCopy(sellerId, chit_id);
  const group = parties(copy);
  const buyer = group.buyerId || group.everyone.find((id) => !sameId(id, sellerId));
  return priceNote.issue({ issuer: sellerId, buyer, chit_id, row, copy, original: copy.header.business_json || {}, issuerBridge: (await bridgeOf(sellerId)).bridge_id, country: await countryOf(sellerId) });
}

/** reject on every local copy, with the timeline row */
async function rejectHere(local, entity_id, chit_id, row, actor, text, copy) {
  await oneDecision(local, copy, row, 'rejected', actor, async (db, id) => {
    await db.query("UPDATE chit_proposal SET status = 'rejected', decided_at = now(), decided_by = $3 WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed'", [id, row.proposal_id, actor.name || null]);
    await logRow(id, chit_id, entity_id, actor.name, 'proposal_rejected', 'Change rejected — round ' + row.round + (text ? ': ' + text : ''), db);
  });
}

const ANSWERED = 'This round has already been answered.';

/** the copy a decision is claimed on: the sender's when it is here, so that every decider of one round queues on the same row */
function firstCopyOf(ids, copy) {
  return ids.find((id) => sameId(id, copy.header.sender_entity_id)) || ids.slice().sort()[0];
}

/**
 * RAIL-269 · ONE ROUND IS ANSWERED ONCE, AND EVERY COPY MOVES WITH THE ANSWER. One transaction: the round is claimed first, only while still open (a rejection also only while nobody is
 * accepting it); whoever claims nothing gets the 409 and nothing is written; then each local copy is written under its own binding, so a failure part-way leaves every copy as it was.
 * The claim-first and set_config switch are the draft's (circlep2 e7198acde).
 */
async function oneDecision(local, copy, row, status, actor, write) {
  const first = firstCopyOf(local, copy);
  const ids = [first].concat(local.filter((id) => !sameId(id, first)));
  await withEntity(first, async (db) => {
    const claim = await db.query("UPDATE chit_proposal SET decided_at = now() WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed'" + (status === 'rejected' ? ' AND decided_at IS NULL' : ''), [first, row.proposal_id]);
    if (!claim.rowCount) throw refused(409, 'PROPOSAL_CLOSED', ANSWERED);
    for (const id of ids) {
      await db.query("SELECT set_config('app.current_entity', $1, true)", [String(id)]);
      await write(db, id);
    }
  });
}

/** an accepted round on every local copy at once: rows = [[entity, its own row of the round]] */
async function decidedOnce(rows, chit_id, copy, row, actor) {
  const mine = new Map(rows.map(([id, held]) => [String(id), held]));
  const notes = new Map();
  for (const [id, held] of rows) notes.set(String(id), held.kind !== 'terms' && (await isNoteRound(id, chit_id, held)));
  await oneDecision(rows.map(([id]) => id), copy, row, 'accepted', actor, (db, id) => applyOn(db, id, chit_id, mine.get(String(id)), actor, notes.get(String(id))));
}

/**
 * decide(entity_id, chit_id, proposal_id, decision, actor, note) — the addressee acts on a version: 'accept' · 'reject'. (A counter is a request: propose().)
 * Refused in words: not found · my own proposal · already decided · not the newest round · stale (the lines or the invoice are no longer what it was made against) · a seller's request is
 * answered by pricing it, not accepting it.
 */
async function decide(entity_id, chit_id, proposal_id, decision, actor, note) {
  const { copy, row } = await openDecision(entity_id, chit_id, proposal_id, decision);
  const local = await localGroup(entity_id, copy);
  const elsewhere = !local.includes(String(row.from_entity_id));
  if (elsewhere && isAwaiting(row)) return decideAwaiting(entity_id, chit_id, row, decision, actor);
  if (elsewhere) await refuseWhileAwaiting(local, entity_id, chit_id, row);
  const text = note ? String(note).slice(0, NOTE_MAX) : null;
  const done = decision === 'accept' ? await acceptHere(local, entity_id, chit_id, row, copy, actor) : await rejectHere(local, entity_id, chit_id, row, actor, text, copy);
  const crossed = await ctpReturn.onProposalDecided(entity_id, chit_id, { proposal_id, decision, by_name: actor.name, note: text });
  if (done?.awaiting) return { proposal_id, status: 'awaiting_seller', round: row.round, ctp: crossed, words: AWAITING_WORDS };
  ring(local.filter((id) => !sameId(id, entity_id)), chit_id, decision === 'accept' ? 'accepted' : 'rejected', actor.name);
  return { proposal_id, status: decision === 'accept' ? 'accepted' : 'rejected', round: row.round, ctp: crossed };
}

/** ORD-107: a cancel closes my open round, inside the cancel's own transaction, with a history line */
async function closeOpen(db, entity_id, chit_id, actor) {
  if (!(await ready())) return 0;
  const shut = await db.query("UPDATE chit_proposal SET status = 'superseded', decided_at = now(), decided_by = $3 WHERE entity_id = $1 AND chit_id = $2 AND status = 'proposed' AND decided_at IS NULL", [entity_id, chit_id, actor.name || null]);
  if (shut.rowCount) await logRow(entity_id, chit_id, actor.id || null, actor.name, 'proposal_closed', 'Open round closed: the order was cancelled', db);
  return shut.rowCount;
}

/** the checks every decision starts with, in their order: set up · a word the door knows · the chit exists · the round may be decided by this entity → { copy, row } */
async function openDecision(entity_id, chit_id, proposal_id, decision) {
  if (!(await ready())) throw refused(503, 'PROPOSAL_NOT_SETUP', NOT_SET_UP);
  if (decision !== 'accept' && decision !== 'reject') throw refused(400, 'PROPOSAL_BAD', 'Accept or reject.');
  const copy = await readCopy(entity_id, chit_id);
  if (!copy) throw refused(404, 'NOT_FOUND', 'Chit not found');
  if (decision === 'accept') await withEntity(entity_id, (db) => require('./rail-status').refuseClosed(db, entity_id, chit_id, 'agreed')); /* ORD-107 */
  return { copy, row: decidableRow(copy, entity_id, proposal_id, decision) };
}

/** another party of mine in this database has accepted this round and waits: nobody here may reject or accept it over their head (the copies would end unequal) */
async function refuseWhileAwaiting(local, entity_id, chit_id, row) {
  for (const id of local.filter((other) => !sameId(other, entity_id))) {
    const theirs = await readRow(id, chit_id, row.proposal_id);
    if (theirs && isAwaiting(theirs)) throw refused(409, 'PROPOSAL_CLOSED', STILL_AWAITING_WORDS);
  }
}

/**
 * R3-02 · a round I have accepted and that still waits: accept again = send it again (the proposer confirms a repeat); reject is refused while it waits, and after AWAIT_WITHDRAW_HOURS it takes
 * the acceptance back (the round is open again here, nothing was applied, no event goes) so a peer that never confirms cannot leave the screen stuck.
 */
async function decideAwaiting(entity_id, chit_id, row, decision, actor) {
  if (decision === 'accept') {
    const crossed = await ctpReturn.onProposalDecided(entity_id, chit_id, { proposal_id: row.proposal_id, decision, by_name: actor.name, note: null });
    return { proposal_id: row.proposal_id, status: 'awaiting_seller', round: row.round, ctp: crossed, words: AWAITING_WORDS };
  }
  if (!awaitingStale(row)) throw refused(409, 'PROPOSAL_CLOSED', STILL_AWAITING_WORDS);
  await withEntity(entity_id, (db) => db.query("UPDATE chit_proposal SET decided_at = NULL, decided_by = NULL WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed'", [entity_id, row.proposal_id]));
  return { proposal_id: row.proposal_id, status: 'withdrawn', round: row.round, words: WITHDRAWN_WORDS };
}

const AWAITING_WORDS = 'Sent to the other side. Your copy changes when they confirm it, so both copies hold the same.';

/** an accepted round closes: this one is accepted, every other open round is replaced */
async function closeRounds(db, entity_id, chit_id, row, actor) {
  await db.query("UPDATE chit_proposal SET status = 'accepted', decided_at = now(), decided_by = $4 WHERE entity_id = $1 AND chit_id = $2 AND proposal_id = $3 AND status = 'proposed'", [entity_id, chit_id, row.proposal_id, actor.name || null]);
  await db.query("UPDATE chit_proposal SET status = 'superseded', decided_at = now() WHERE entity_id = $1 AND chit_id = $2 AND proposal_id <> $3 AND status = 'proposed'", [entity_id, chit_id, row.proposal_id]);
}

/** does this round carry money (an invoice or a summary)? a terms round does not */
const movesMoneyOf = (row) => !!(row && (row.invoice || row.summary));

/** the header's invoice and money, and the detail's total and currency, set from an accepted proposal AS IT WAS ISSUED (the seller's JSON, byte for byte) */
async function writeAgreedMoney(db, entity_id, chit_id, row) {
  const { jurisdiction, ...rest } = row.summary || {};
  const summary = row.summary ? rest : null;
  await db.query(
    `UPDATE chit_header
        SET business_json = CASE WHEN $3::jsonb IS NULL THEN COALESCE(business_json, '{}'::jsonb) ELSE COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('invoice', $3::jsonb) END, /* LV-03: a round with no invoice never strips the invoice the chit already holds */
            summary_json = coalesce(summary_json, '{}'::jsonb) || coalesce($4::jsonb, '{}'::jsonb)
      WHERE chit_id = $1 AND entity_id = $2`,
    [chit_id, entity_id, row.invoice ? JSON.stringify(row.invoice) : null, summary ? JSON.stringify(summary) : null]
  );
  if (jurisdiction) {
    /* the accepted round is the pro-forma: the document says so, and the two jurisdictions stay on the chit as they were issued */
    await db.query("UPDATE chit_header SET business_json = COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('jurisdiction', COALESCE(business_json -> 'jurisdiction', '{}'::jsonb) || $3::jsonb) WHERE chit_id = $1 AND entity_id = $2", [chit_id, entity_id, JSON.stringify(Object.assign({}, jurisdiction, { document: 'pro_forma' }))]);
  }
  if (summary) {
    await db.query('UPDATE chit_detail SET total_value = $3, currency_code = coalesce($4, currency_code) WHERE chit_id = $1 AND entity_id = $2', [chit_id, entity_id, summary.total_value, row.currency_code || null]);
  }
}

/**
 * applyOn(db, entity_id, chit_id, row, actor, note) — an ACCEPTED version becomes the agreed record on ONE copy, inside the caller's transaction (LV-04: amendments, agreed money, closed rounds and the
 * timeline row; a failure part-way leaves the round open): the lines through lib/amend (the one writer of corrections), the header's invoice and money and the detail's total and currency set from the
 * proposal AS IT WAS ISSUED (the seller's JSON, byte for byte). Nothing is computed here, and the tax engine is never called.
 */
async function applyOn(db, entity_id, chit_id, row, actor, note) {
  if (row.kind === 'terms') return applyTerms(db, entity_id, chit_id, row, actor);
  if (row.edits && row.edits.length) await amend.record(entity_id, chit_id, row.edits, { actor_id: row.from_entity_id, actor_name: row.from_name, agreedBefore: actor.agreedBefore === true }, undefined, db);
  if (!note) await writeAgreedMoney(db, entity_id, chit_id, row);
  await closeRounds(db, entity_id, chit_id, row, actor);
  await logRow(entity_id, chit_id, row.from_entity_id, actor.name, 'proposal_accepted', (note ? 'Note agreed — round ' : 'Change accepted — round ') + row.round, db);
}

/** applyOn in a transaction of its own (one copy) */
async function applyVersion(entity_id, chit_id, row, actor) {
  const note = row.kind !== 'terms' && (await isNoteRound(entity_id, chit_id, row)); /* ACC-192 1b: on an issued invoice the lines move, the invoice and its money stay; the note is the money */
  await withEntity(entity_id, (db) => applyOn(db, entity_id, chit_id, row, actor, note));
}

/** an accepted money-free round: its terms become the agreed record (business_json.agreed), the round is accepted, older open rounds are closed. No money is touched. */
async function applyTerms(db, entity_id, chit_id, row, actor) {
  const agreed = { round: row.round, terms: row.terms || {}, by: row.from_name || null, agreed_with: actor.name || null, at: new Date().toISOString() };
  await db.query("UPDATE chit_header SET business_json = COALESCE(business_json, '{}'::jsonb) || jsonb_build_object('agreed', $3::jsonb) WHERE chit_id = $1 AND entity_id = $2", [chit_id, entity_id, JSON.stringify(agreed)]);
  await closeRounds(db, entity_id, chit_id, row, actor);
  await logRow(entity_id, chit_id, row.from_entity_id, actor.name, 'proposal_accepted', 'Terms agreed — round ' + row.round, db);
}

/* ── what arrives from another installation ────────────────────────────────────────────────────────────── */
/** the timeline sentence for a proposal that arrived */
function arrivedSentence(payload) {
  const what = payload.version === 'request' ? 'Re-quote asked' : payload.version === 'terms' ? 'Terms proposed' : 'Change proposed';
  return what + ' — round ' + payload.round + (payload.tax_note ? ' (' + payload.tax_note + ')' : '');
}

/**
 * R3-01 · WHO MAY PUT A ROUND FORWARD, asked of OUR copy of the chit: a priced round (pro-forma, change) only by its seller (the local door lets only the seller price, buildRound), a request only by
 * a party who is not the seller. A priced round from anyone else is refused, never kept: it would otherwise be accepted by the same hand.
 */
async function proposerProblem(local_id, chit_id, version, from_id) {
  const copy = await readCopy(local_id, chit_id);
  if (!copy) throw refused(404, 'NOT_FOUND', 'Chit not found');
  if (!toPartiesOf(copy.header).some((id) => sameId(id, from_id))) throw refused(409, 'PROPOSAL_NOT_YOURS', 'This chit is not addressed to the sender of that round, so it cannot put one forward.');
  const fromSeller = sameId(parties(copy).sellerId, from_id);
  if (version === 'request' && fromSeller) throw refused(409, 'PROPOSAL_NOT_YOURS', 'The seller prices a round; only a buyer asks for one.');
  if (version !== 'request' && version !== 'terms' && !fromSeller) throw refused(409, 'PROPOSAL_NOT_YOURS', 'Only the seller of this chit prices a round.');
}

/**
 * receive(local_id, remote, chit_id, payload) — a proposal the other installation's SELLER (or buyer, for a request) made: kept as it was issued on OUR copy, never recomputed. Idempotent by proposal id.
 * `remote` = { identity_id (the stub), bridge_id, display_name }.
 */
async function receive(local_id, remote, chit_id, payload) {
  if (!(await ready())) throw refused(503, 'PROPOSAL_NOT_SETUP', NOT_SET_UP);
  require('./chit-proposal-money').refusePeerMoney(payload); /* LV-03 */
  await proposerProblem(local_id, chit_id, payload.version, remote.identity_id);
  await withEntity(local_id, (db) => require('./rail-status').refuseClosed(db, local_id, chit_id, 'priced again')); /* ORD-107: a round that arrives on a cancelled order is refused back */
  const byName = payload.by_name || remote.display_name;
  await writeRow(local_id, {
    proposal_id: payload.proposal_id, chit_id, round: payload.round, kind: payload.version, from_entity_id: remote.identity_id, from_bridge_id: remote.bridge_id, from_name: byName,
    edits: payload.edits, request: payload.request, terms: payload.terms, invoice: payload.invoice, summary: payload.summary, currency_code: payload.currency_code, tax_note: payload.tax_note, base_hash: payload.base_hash, note: payload.note
  });
  if (payload.replaces) await setStatus(local_id, payload.replaces, payload.replaces_status === 'countered' ? 'countered' : 'superseded', payload.by_name);
  await logRow(local_id, chit_id, remote.identity_id, byName, 'proposal_proposed', arrivedSentence(payload));
  return { what: payload.version === 'request' || payload.replaces_status === 'countered' ? 'countered' : 'proposed' };
}

/**
 * an accepted round arrives at OUR copy (the decider's own installation told us). On an issued invoice, if I am the SELLER I issue the credit note FIRST (idempotent), then apply it here and on every other
 * copy of mine that still holds the round open. When I am the PROPOSER I CONFIRM back, to the decider only, with the same decision: its copy has been waiting for it (R3-02), so the two copies cannot diverge.
 * A failed issue throws, so the refusal travels back as the far end's last_error (lib/ctpreturn unconfirmed) and nothing is applied here.
 */
async function applyDecidedHere(local_id, chit_id, row, actor, decider_id) {
  const copy = await readCopy(local_id, chit_id);
  const issuing = sameId(parties(copy).sellerId, local_id) && (await isNoteRound(local_id, chit_id, row));
  if (issuing) await issueNote(local_id, chit_id, row);
  await applyOnHeldCopies(local_id, chit_id, row, copy, actor);
  if (sameId(row.from_entity_id, local_id)) await confirmBack(local_id, chit_id, row, actor.name, decider_id);
}

/** the accepted version on my copy and on every other copy in this database that still holds the round open, all at once */
async function applyOnHeldCopies(local_id, chit_id, row, copy, actor) {
  const rows = [];
  for (const id of await localGroup(local_id, copy)) {
    const held = sameId(id, local_id) ? row : await readRow(id, chit_id, row.proposal_id);
    if (held && held.status === 'proposed') rows.push([id, held]);
  }
  if (rows.length) await decidedOnce(rows, chit_id, copy, row, actor);
}

/** the proposer says its acceptance again, to the one who decided (the decider waits for it) */
const confirmBack = (local_id, chit_id, row, byName, decider_id) =>
  ctpReturn.onProposalDecided(local_id, chit_id, { proposal_id: row.proposal_id, decision: 'accept', by_name: byName || null, note: null }, decider_id);

/** is this arrival the outcome my row already has? (a replay: nothing to apply, and not a refusal) */
const repeatsOutcome = (row, payload) => row.status === (payload.decision === 'accept' ? 'accepted' : 'rejected');

/** a replayed accept of a round already applied: the PROPOSER says its confirmation again (the first one may not have been queued), so the decider is never left awaiting; the decider ignores a repeat */
async function reEcho(local_id, remote, chit_id, row, payload) {
  if (payload.decision === 'accept' && sameId(row.from_entity_id, local_id)) await confirmBack(local_id, chit_id, row, payload.by_name, remote.identity_id);
  return { applied: false };
}

/** R3-01 · R3-02 · is this decision the proposer's CONFIRMATION of an acceptance my copy made and is waiting on? Only then may the proposer's word apply a round — never otherwise. */
const confirmsMyAcceptance = (row, remote, payload) => payload.decision === 'accept' && sameId(row.from_entity_id, remote.identity_id) && isAwaiting(row);

/**
 * a decision the other side made, applied to OUR copy: the same applyVersion an acceptance here runs. It is asked the SAME questions as the local door (decidableRow: the one set) with the sender as the decider,
 * so a party it is not put to, a round already replaced or closed, or a request taken as a price is REFUSED — answered back as a refusal, never acknowledged and dropped (R3-02), and nothing is applied.
 * A repeat of an outcome already held is acknowledged; the proposer's confirmation of my own acceptance is the one decision a proposer may send.
 */
async function receiveDecision(local_id, remote, chit_id, payload) {
  const row = await readRow(local_id, chit_id, payload.proposal_id);
  if (!row) throw refused(404, 'PROPOSAL_NOT_FOUND', 'That proposal has not arrived here yet.');
  if (repeatsOutcome(row, payload)) return reEcho(local_id, remote, chit_id, row, payload);
  await refuseUndecidable(local_id, remote, chit_id, row, payload);
  if (payload.decision === 'accept' && !confirmsMyAcceptance(row, remote, payload)) await withEntity(local_id, (db) => require('./rail-status').refuseClosed(db, local_id, chit_id, 'agreed'));
  const actor = { name: payload.by_name || remote.display_name, agreedBefore: confirmsMyAcceptance(row, remote, payload) }; /* ORD-107: from what my copy holds only, never from what arrived */
  if (payload.decision === 'accept') await acceptArrived(local_id, remote, chit_id, row, actor);
  else await rejectArrived(local_id, remote, chit_id, row, payload, actor);
  return { applied: true, what: payload.decision === 'accept' ? 'accepted' : 'rejected' };
}

/** the refusals a decision that arrived must pass: the local door's own set with the sender as decider (the proposer's confirmation of my own acceptance is the one exception), and the round must still be open */
async function refuseUndecidable(local_id, remote, chit_id, row, payload) {
  if (!confirmsMyAcceptance(row, remote, payload)) decidableRow(await readCopy(local_id, chit_id), remote.identity_id, payload.proposal_id, payload.decision);
  if (row.status !== 'proposed') throw refused(409, 'PROPOSAL_CLOSED', 'This proposal is already ' + row.status + ' here.');
}

/** an accept arrived: the lines must still be changeable here, then the version is applied (and confirmed back when I am the proposer) */
async function acceptArrived(local_id, remote, chit_id, row, actor) {
  if (row.edits && row.edits.length) await withEntity(local_id, (db) => amend.guard(db, local_id, chit_id, amend.prepare(row.edits)));
  await applyDecidedHere(local_id, chit_id, row, actor, remote.identity_id);
}

/** a reject arrived: the round is closed on my copy, with the timeline row */
async function rejectArrived(local_id, remote, chit_id, row, payload, actor) {
  await setStatus(local_id, payload.proposal_id, 'rejected', actor.name);
  await logRow(local_id, chit_id, remote.identity_id, actor.name, 'proposal_rejected', 'Change rejected — round ' + row.round + (payload.note ? ': ' + payload.note : ''));
}

/* ── reading ───────────────────────────────────────────────────────────────────────────────────────────── */
const OPEN_LABELS = { request: 'Re-quote asked', pro_forma: 'Quotation', terms: 'Terms proposed' };
const AGREED_LABELS = { pro_forma: 'Pro-forma agreed', terms: 'Terms agreed' };
const CLOSED_LABELS = { rejected: 'Change rejected', countered: 'Countered' };

/** the words a proposal row is shown under, from its status and kind */
function labelOf(row) {
  if (row.status === 'proposed') return OPEN_LABELS[row.kind] || 'Change proposed';
  if (row.status === 'accepted') return AGREED_LABELS[row.kind] || 'Change accepted';
  return CLOSED_LABELS[row.status] || 'Replaced';
}

/** one proposal as the list shows it, with whether it is waiting for ME */
function viewOf(row, entity_id, newest, copy) {
  const fromOther = !sameId(row.from_entity_id, entity_id);
  return {
    proposal_id: row.proposal_id,
    round: row.round,
    kind: row.kind,
    status: row.status,
    label: labelOf(row),
    mine: !fromOther,
    from_name: row.from_name,
    edits: row.edits,
    request: row.request,
    terms: row.terms || null,
    money: row.summary ? row.summary.money : null,
    jurisdiction: row.summary ? row.summary.jurisdiction || null : null,
    currency_code: row.currency_code,
    tax_note: row.tax_note,
    note: row.note,
    created_at: row.created_at,
    decided_at: row.decided_at,
    decided_by: row.decided_by,
    awaiting_me: row.status === 'proposed' && !row.decided_at && fromOther && newest.proposal_id === row.proposal_id && isAddressee(copy, row, entity_id) /* the screen and the door ask the one rule (R3-05) */
  };
}

/** my copy's proposals, newest last, each with whether it is waiting for ME */
async function list(entity_id, chit_id) {
  if (!(await ready())) return { proposals: [], migrated: false };
  const copy = await readCopy(entity_id, chit_id);
  if (!copy) return null;
  const newest = copy.proposals[copy.proposals.length - 1];
  return { migrated: true, proposals: copy.proposals.map((row) => viewOf(row, entity_id, newest, copy)) };
}

module.exports = { closeOpen, applyVersion, isInternationalDeal, usesRfq, propose, decide, receive, receiveDecision, list, partiesOf, priceLines, priceMoney, baseHashOf, readCopy, refused, WHAT };
