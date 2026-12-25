/**
 * OWNS      /api/pricing: the pricing structure as a service — the kinds of structure, and the unit price of each line at its quantity.
 * CALLED BY server.js (mounted at /api/pricing); a key with scope pricing, the cart and the storefront through lib/pricing-engine.
 * FLOW      (price) auth → scope → schema check (lib/pricing-contract.js) → lib/services → lib/pricing-engine → the answer; a refusal → problem(req, res, { status, ...said(...) }), its old body frozen in docs/contracts/api-legacy.json
 * CARD      07-offers-pricing-and-combos/pricing-structure-price-lists
 * /api/pricing — THE PRICING STRUCTURE AS A SERVICE (rung 2). Same engine as the product page, the cart, the storefront
 * and the order line (lib/pricing-engine.js, vendored from app/pricing.js).
 *   GET  /api/pricing/kinds              → fixed · tiered · range, and the fields each reads
 *   POST /api/pricing/price   (key: pricing)  { lines:[{ key?, item_id?|code?, qty, listPrice?, pricing?:{kind,tiers,amount,min,max} }] }
 *                                         → { lines:[{ unit_price, list_price, structure, tier, why, bands, violation }] }
 *        a line without `pricing` takes the structure the entity's product cites (by item_id or code); without a
 *        listPrice it takes the product's list price.
 */
const express = require('express');
const { SAFE_SENTENCE } = require('../lib/respond');
const { problem, internalSpec } = require('../lib/problem'); // API-STANDARD S1: the one error writer
const { schemaValidate } = require('../middleware/validate'); // S9: the request is checked against the route's own schema
const { said, SCHEMAS, operationFor, pathsOf } = require('../lib/pricing-contract'); // the contract (each route's operation) and the words of a refusal
const router = express.Router();
const auth = require('../middleware/auth');
const services = require('../lib/services');
/** the schema check of one route (its own operation in lib/pricing-contract.js), as a list to spread after the gates: a route that takes no input has none */
function checked(route) {
  const operation = operationFor(route);
  return operation.parameters || operation.requestBody ? [schemaValidate(operation)] : [];
}

const KINDS = {
  engine: 'chitbridge-pricing',
  version: 1,
  order: ['pricing structure', 'offers', 'tax'],
  kinds: [
    { kind: 'fixed', fields: ['amount'], note: 'one declared amount; no amount = the list price (a blank or negative amount is refused)' },
    {
      kind: 'tiered',
      fields: ['tiers[{qty,price}]'],
      note: 'from quantity q each unit costs p; below the first break the list price; a RE-PRICE, not a discount'
    },
    { kind: 'range', fields: ['min', 'max'], note: 'a band the price must sit in; reported, never clamped' }
  ]
};

/* public: no sign-in, so the only refusal is a fault of ours */
// @does Nothing in -> we list the kinds of price the pricing engine knows -> the kinds in order (public).
router.get('/kinds', (req, res) => {
  try {
    res.json({ engine: KINDS.engine, version: KINDS.version, order: KINDS.order, kinds: KINDS.kinds });
  } catch (e) {
    problem(req, res, internalSpec(req, e, { error: 'Failed', message: SAFE_SENTENCE }));
  }
});

/** ⭐ CAT-258: the total is the sum of the PRICED rows only; when a row has no price it says so (total_partial, which keys, in words) — an unknown is never added as 0 */
function partialTotal(out) {
  const keys = out.filter((item) => item.unit_price == null).map((item) => String(item.key));
  return keys.length ? { total_partial: true, unpriced_lines: keys, total_words: 'The total leaves out ' + keys.length + ' line' + (keys.length === 1 ? '' : 's') + ' with no price set: ' + keys.join(', ') + '.' } : {};
}

const nameOf = (line) => '"' + String(line.name || line.item_id || line.code || 'line ' + line.key).slice(0, 60) + '"';
/** the first line whose own pricing structure is refused (lib/services structureRefusal), or null */
function firstStructureRefusal(lines) {
  for (const line of lines) {
    const refused = services.structureRefusal(line, nameOf);
    if (refused) return refused;
  }
  return null;
}

// @does Lines with items and quantities in -> we price them from the shelf and its offers, refusing bad quantities -> the priced lines (needs the pricing scope).
router.post('/price', auth, auth.requireScope('pricing'), ...checked('POST /price'), async (req, res) => {
  try {
    const lines = services.normLines(req.body);
    if (!lines.length) return problem(req, res, { status: 400, ...said('NO_LINES', 'validation', 'lines[] required: { item_id|code, qty, listPrice?, pricing? }') });
    const refused = services.lineRefusal(lines, nameOf) || firstStructureRefusal(lines); /* CAT-305/306: a quantity not above 0, a price below 0 or a structure we do not know is refused, never priced */
    if (refused) return problem(req, res, { status: 400, ...said(refused[0], 'validation', refused[1]) });
    const needShelf = lines.some((item) => !item.pricing || item.listPrice == null);
    const shelf = needShelf ? await services.shelfOf(auth.entityOf(req)) : null;
    const out = lines.map((item) => services.priceLine(item, shelf ? shelf.productOf(item) : null));
    res.json({ engine: 'chitbridge-pricing', version: 1, lines: out, total: services.R2(out.reduce((total, item) => total + (item.unit_price || 0) * item.qty, 0)), ...partialTotal(out) });
  } catch (e) {
    problem(req, res, internalSpec(req, e, { error: 'Failed', message: SAFE_SENTENCE }));
  }
});

router.openapi = { paths: pathsOf(), schemas: SCHEMAS };
module.exports = router;
