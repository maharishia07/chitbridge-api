'use strict';
/**
 * lib/chit-proposal-money.js — the lines of a pricing, and what a chit round may say about money before anything is kept (LV-02 · LV-03 · CUR-1), split out of lib/chit-proposal.js (a file may not grow).
 * OWNER     cb-rail
 * RISK      money
 * OWNS      refuseLine(price, quantity) (a price or quantity below zero or past the widest the chit columns hold is a 400 in words) · refusePeerMoney(payload) (a peer's invoice is a plain object, its total a non-negative number the chit can hold)
 *           priceLines(copy, overrides) (the seller's prices over the live lines) · refuseUnsaidChange · refusePeerCurrency · refuseMixedAccept (CUR-1: an order never changes its currency unsaid, half priced, or after an invoice, a payment or a posting)
 * CALLED BY lib/chit-proposal.js (sellerRound for our own round, receive for a round that arrived, acceptHere and refuseUndecidable for an accept)
 * FLOW      a round's figures ──▶ sign and ceiling (lib/chit-ceiling, the one definition of the widest number) ──▶ a 400 PROPOSAL_BAD / CHIT_AMOUNT_TOO_LARGE, nothing kept
 * CARD      01-rail-core-the-chit/chits-routes
 */
const chitCeiling = require('./chit-ceiling');
const amend = require('./amend');
const { naming } = require('./currency-cells');
const { engineLineOf } = require('./tax-engine-line');
const refused = (code, message) => Object.assign(new Error(message), { status: 400, code, refused: true });

/** a price or a quantity below zero is no offer; one past the widest the chit columns hold would fail after the round was half applied */
function refuseLine(price, quantity) {
  if ((Number.isFinite(price) && price < 0) || (Number.isFinite(quantity) && quantity < 0)) throw refused('PROPOSAL_BAD', 'A price and a quantity cannot be below zero.');
  chitCeiling.refuseLine({ price, quantity });
}

/** the money a peer's round carries: an invoice is a plain object, the summary's total a non-negative number the chit can hold */
function refusePeerMoney(payload) {
  const invoice = payload.invoice, total = payload.summary && payload.summary.total_value;
  if (invoice != null && (typeof invoice !== 'object' || Array.isArray(invoice))) throw refused('PROPOSAL_BAD', 'The invoice on that round is not in a form we can keep, so it was not saved.');
  if (total != null && (!Number.isFinite(Number(total)) || Number(total) < 0)) throw refused('PROPOSAL_BAD', 'The total on that round is not a number we can keep, so it was not saved.');
  const over = chitCeiling.overOf({ total, lines: [] });
  if (over) throw chitCeiling.refusalFor(over, payload.currency_code);
}

/* ── the lines of a pricing (the seller's side only) ── */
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

/** a figure the caller really gave (0 is one) */
const hasValue = (value) => value != null && value !== '';

/** the price and quantity an override asks for, over the current line's; a non-number is refused in words */
function priceAndQuantity(override, current) {
  const price = hasValue(override.price) ? Number(override.price) : current.price;
  const quantity = hasValue(override.quantity) ? Number(override.quantity) : current.quantity;
  const badPrice = override.price != null && !Number.isFinite(price);
  const badQuantity = override.quantity != null && !Number.isFinite(quantity);
  if (badPrice || badQuantity) throw refused('PROPOSAL_BAD', 'A price and a quantity must be numbers.');
  refuseLine(price, quantity); /* LV-02 */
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

/** a line with a newly agreed price, as the tax engine should see it: that price is its list price, and the sent line's total (ACC-253) and currency (CUR-1) do not travel with it */
function repriced(line, price) {
  const next = Object.assign({}, line, { list_price: price });
  delete next.total;
  delete next.currency;
  return next;
}

/**
 * a line this round does not touch, as the tax engine should see it. CUR-1: once corrected it stands at its agreed price (chit_detail.line_items stays as sent),
 * or an order agreed in AUD would carry "Discount AUD 4,900.00" from its INR list price into the next round.
 */
function untouchedLine(original, entry) {
  const line = Object.assign({}, original, entry.live);
  return entry.versions ? repriced(line, entry.live.price) : line;
}

/** one live line priced from its override (if any): { edit?, line? } — the correction to apply on acceptance and the line as the tax engine should see it */
function priceOneLine(copy, entry, index, lookup) {
  const original = copy.lines[index] || entry.original || {};
  const override = overrideOf(original, index, lookup);
  const current = entry.live;
  if (!current) return {}; /* already removed: it counts nowhere */
  if (!override) return { line: untouchedLine(original, entry) };
  const edit = { line_index: index, line_id: original.line_id || null, reason_code: 'rate_agreed', reason: override.note || null };
  if (override.remove || override.line === null) return { edit: Object.assign(edit, { line: null }) };
  const amounts = priceAndQuantity(override, current);
  const replacement = replacementOf(override, current, amounts);
  const line = repriced(Object.assign({}, original, replacement), amounts.price);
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

/* ── CUR-1: a round that changes the order's currency ── */
/** a 409 in words; the proposals door and the event answer say it as it is */
const conflict = (code, message) => Object.assign(new Error(message), { status: 409, code, refused: true });
const NEEDS_PRICES = 'CURRENCY_CHANGE_NEEDS_PRICES';
const NAMES_SHOWN = 5;

/** the order's own currency when this round's is another one, else null (an order that names none is set by its first round) */
function changedFrom(copy, currency) {
  const own = naming(copy.currency_code), next = naming(currency);
  return own && next && own !== next ? own : null;
}

/** did the caller give this line a price of its own in this round? a quantity alone keeps the old price, in the old currency */
const givenPrice = (override) => !!override && (hasValue(override.price) || !!(override.line && hasValue(override.line.price)));
const isRemoved = (override) => !!override && (!!override.remove || override.line === null);

/** the names of some lines, at most five, then how many more */
function namesOf(lines) {
  const names = lines.slice(0, NAMES_SHOWN).map((line) => String(line.particulars || line.name || 'a line'));
  return names.join(', ') + (lines.length > NAMES_SHOWN ? ' and ' + (lines.length - NAMES_SHOWN) + ' more' : '');
}

/** the live lines that keep an amount of the old currency in this round: { unpriced: a price nobody gave anew, reduced: money off (read off the sent line too, a corrected line has lost the key) } */
function oldAmountsOf(copy, overrides) {
  const lookup = overrideLookup(overrides);
  const kept = copy.live.map((entry, index) => {
    const original = copy.lines[index] || entry.original || {};
    return { live: entry.live, line: Object.assign({}, original, entry.live), override: overrideOf(original, index, lookup) };
  }).filter((item) => item.live && !isRemoved(item.override));
  return {
    unpriced: kept.filter((item) => Number(item.live.price) && !givenPrice(item.override)).map((item) => item.line),
    reduced: kept.filter((item) => engineLineOf(item.line).discount).map((item) => item.line)
  };
}

/** is the money of this order settled on this copy: an issued invoice, a payment, or any entry in the books that stands on it? */
async function isSettled(entity_id, chit_id) {
  if (await require('./invoice-issued').isIssued(entity_id, chit_id)) return true;
  const hasBooks = await require('./schema').hasTable('journal_entry');
  return require('../db').withEntity(entity_id, async (db) => (await require('./chit-paid').tenderOn(db, entity_id, chit_id)) || (hasBooks && (await require('./books-evidence').isSourceOf(db, entity_id, chit_id))));
}

/** another currency is refused once the money is settled on any of these copies */
async function refuseSettled(entityIds, chit_id, own) {
  for (const entity_id of entityIds) {
    if (await isSettled(entity_id, chit_id)) throw conflict(NEEDS_PRICES, 'This order already has an invoice, a payment or an entry in the books, in ' + own + ', so its currency cannot change. Price it in ' + own + ', or send a new order.');
  }
}

/** the seller prices in another currency than the order's: it must be said, every line needs a new price, and nothing may be settled. The same currency: nothing is read or asked */
async function refuseUnsaidChange(copy, entity_id, chit_id, { lines, currency, stated }) {
  const own = changedFrom(copy, currency);
  if (!own) return;
  await refuseSettled([entity_id], chit_id, own);
  const both = 'This order is in ' + own + '; you are pricing in ' + currency + '. ';
  if (!stated) throw conflict(NEEDS_PRICES, both + 'Say so, and enter a price in ' + currency + ' for every line.');
  const old = oldAmountsOf(copy, lines);
  if (old.reduced.length) throw conflict(NEEDS_PRICES, both + 'There is a discount in ' + own + ' on: ' + namesOf(old.reduced) + '. Remove it from the round, or send a new order.');
  if (old.unpriced.length) throw conflict(NEEDS_PRICES, both + 'Enter a price in ' + currency + ' for: ' + namesOf(old.unpriced) + '.');
}

/** a kept or arriving round's corrections as overrides, by position: the line ids of another installation are its own */
const asOverrides = (edits) => (Array.isArray(edits) ? edits : []).map((edit) => ({ line_index: edit.line_index, line: edit.line }));

/** does this round leave an amount of the order's old currency under a new one? */
function mixes(copy, round) {
  const old = oldAmountsOf(copy, asOverrides(round.edits));
  return old.unpriced.length > 0 || old.reduced.length > 0;
}
const mixWords = (own, currency) => 'This round mixes ' + own + ' and ' + naming(currency) + ' prices. Ask for a new round.';
const carriesMoney = (round) => !!(round.invoice || round.summary);

/** a priced round that arrived names its currency, the same one as its money, and never mixes two; nothing is kept when it does not */
function refusePeerCurrency(payload, copy) {
  if (!carriesMoney(payload)) return;
  const currency = naming(payload.currency_code);
  const inside = naming(((payload.summary || {}).money || {}).currency_code);
  if (!currency) throw refused('PROPOSAL_BAD', 'That round carries money and does not say in which currency, so it was not saved.');
  if (inside && inside !== currency) throw refused('PROPOSAL_BAD', 'That round says ' + currency + ' and its money says ' + inside + ', so it was not saved.');
  const own = changedFrom(copy, currency);
  if (own && mixes(copy, payload)) throw conflict(NEEDS_PRICES, mixWords(own, currency));
}

/** an accept is asked the same again, of every copy on this installation: a round kept before this rule, or a payment taken since, may not change the order's currency */
async function refuseMixedAccept(entityIds, chit_id, copy, row) {
  const own = carriesMoney(row) ? changedFrom(copy, row.currency_code) : null;
  if (!own) return;
  await refuseSettled(entityIds, chit_id, own);
  if (mixes(copy, row)) throw conflict(NEEDS_PRICES, mixWords(own, row.currency_code));
}
module.exports = { hasValue, refuseLine, refusePeerMoney, priceLines, refuseUnsaidChange, refusePeerCurrency, refuseMixedAccept };
