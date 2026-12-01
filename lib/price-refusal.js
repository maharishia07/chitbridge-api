'use strict';
/**
 * price-refusal.js - the refusal of a price typed at the counter (POST /price), 1 Dec 2026.
 * OWNER     cb-counter
 * RISK      money
 * OWNS      the sentence that refuses a price typed at the counter (POST /price), or null when it is fine: CTR-168 - Number() reads null, "" and [] as 0 and true as 1, so a shelf price was wiped by a blank
 * CALLED BY routes/till.js (POST /price)
 * FLOW      price (a number or NaN) + sent (what was typed) ──▶ not a number at all: the catalogue's own check, in PATCH /products' words (catwrite.validateAgainst) ──▶ a negative or a word: the frozen sentence ──▶ else null
 * CARD      09-counter/README
 */
const catwrite = require('./catalogue-write');

/* the price column as the catalogue declares it: required, a number (catwrite.validateAgainst reads this row as it reads schema_fields) */
const PRICE_FIELD = [{ field_key: 'price', field_name: 'Price', field_type: 'number', required: true }];

/** the sentence that refuses a typed price, or null when it is fine; a negative or a word keeps its frozen sentence */
function priceRefusal(price, sent) {
  const isUsable = Number.isFinite(price) && price >= 0;
  const noNumber = isUsable ? catwrite.validateAgainst(PRICE_FIELD, { price: sent }) : null;
  if (noNumber) return noNumber;
  return isUsable ? null : 'price must be a number, zero or more';
}

module.exports = { priceRefusal };
