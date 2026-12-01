'use strict';
/**
 * price-refusal.js - the refusal of a price typed at the counter (POST /price), 1 Dec 2026.
 * OWNER     cb-counter
 * RISK      money
 * OWNS      the sentence that refuses a price typed at the counter (POST /price), or null when it is fine: CTR-168 - Number() reads null, "" and [] as 0 and true as 1, so a shelf price was wiped by a blank
 * CALLED BY routes/till.js (POST /price), which asks the catalogue's own check (catwrite.validateAgainst) first and passes its answer here
 * FLOW      price (a number or NaN) + the catalogue's answer for what was typed ──▶ the catalogue refused it: its words (as PATCH /products says them) ──▶ a negative or a word: the frozen sentence ──▶ else null
 * CARD      09-counter/README
 */
const FROZEN_REFUSAL = 'price must be a number, zero or more';

/** is this a price at all: a number, zero or more */
function isUsablePrice(price) {
  return Number.isFinite(price) && price >= 0;
}

/** the sentence that refuses a typed price, or null when it is fine; catalogueSaid is the catalogue check's answer (null when it had no complaint or was not asked) */
function priceRefusal(price, catalogueSaid) {
  if (catalogueSaid) return catalogueSaid;
  return isUsablePrice(price) ? null : FROZEN_REFUSAL;
}

module.exports = { priceRefusal, isUsablePrice };
