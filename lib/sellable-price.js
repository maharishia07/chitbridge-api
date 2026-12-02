'use strict';
/**
 * lib/sellable-price.js — WHEN A STORED PRICE CANNOT BE SOLD (CAT-318 rule, CAT-324 second door). One rule, read by every door that carries an item's price onward.
 *
 * OWNS      fault(price) → 'unset' | 'negative' | null · unsetSaid(name) · negativeSaid(name) · soldAt(price) (the price, or null when it cannot be sold) · refusalOfTyped(price, sent) (the sentence that refuses a TYPED price at the counter, or null)
 * CALLED BY lib/capture.js (raise: a negative catalogue price is unset) · lib/reprice.js · lib/catalogue-build.js (suggest) · routes/network-design.js (the price buyers see) · routes/catalogue.js (throwIfUnpriced refuses an order line in words · the public list · the network order) · lib/catalogue-view.js (the shop window hides and counts it) ·
 *           routes/till.js (tillItem and the verify sample: the counter is told "no price", never a negative one · POST /price: refusalOfTyped)
 * FLOW      stored item_data.price → money.priceOf → fault() → refused with a sentence (order) or sent as null (snapshot, so the till's existing unpriced path holds it back)
 * CARD      07-offers-pricing-and-combos/till-price-and-worth-an-offer
 * ⚠️ Zero IS a price (a free sample). A negative price is never clamped to 0: the counter would bill a real product for nothing, or pay the customer.
 */

/** 'unset' for a missing or unreadable price, 'negative' below zero, else null (sellable) */
function fault(price) {
  if (!Number.isFinite(price)) return 'unset';
  return price < 0 ? 'negative' : null;
}

/** the shopkeeper sentence for a price that is not set */
const unsetSaid = (name) => `Price for "${name}" is not set — order cannot be placed`;
/** the shopkeeper sentence for a stored negative price */
const negativeSaid = (name) => `The price of "${name}" is not valid, so it cannot be ordered right now — the shop needs to correct it.`;

/** the price itself, or null when it cannot be sold (null already means "no price" at the counter) */
const soldAt = (price) => (fault(price) ? null : price);

/* the price column as the catalogue declares it: required, a number (catwrite.validateAgainst reads this row as it reads schema_fields) */
const PRICE_FIELD = [{ field_key: 'price', field_name: 'Price', field_type: 'number', required: true }];
/**
 * the sentence that refuses a typed price, or null when it is fine. CTR-168: Number() reads null, "" and [] as 0 and true as 1 - a shelf price
 * wiped by a blank. What is no number at all is refused by the catalogue's own check, in PATCH /products' words (catwrite.validateAgainst);
 * a negative or a word keeps its frozen sentence.
 */
function refusalOfTyped(price, sent) {
  const isUsable = Number.isFinite(price) && price >= 0;
  const noNumber = isUsable ? require('./catalogue-write').validateAgainst(PRICE_FIELD, { price: sent }) : null;
  if (noNumber) return noNumber;
  return isUsable ? null : 'price must be a number, zero or more';
}

module.exports = { fault, unsetSaid, negativeSaid, soldAt, refusalOfTyped };
