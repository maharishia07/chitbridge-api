// CARD 07-offers-pricing-and-combos/offers-engine-as-service
/**
 * /api/offers — THE OFFER ENGINE AS A SERVICE.
 *
 * The owner, 2026-09-05: "can we create the entire offer as a capability and attach it to any other systems … an api or
 * micro service which can be attached to other systems?" The engine (lib/offers-engine.js, vendored verbatim from
 * app/offers.js) is PURE — lines and offers in, adjustments out — so a service is three routes and no state:
 *
 *   GET  /api/offers/kinds                → the registry: every kind, its scope, the fields it reads
 *   POST /api/offers/evaluate  (auth)     → { lines, offers?, ctx? } → { subtotal, total, adjustments, notes, skipped, perLine }
 *                                           offers omitted = THIS entity's live offers (the same shelf the storefront uses)
 *   POST /api/offers/explain   (auth)     → the same, plus a one-line 'why' per adjustment — for a screen in another system
 *
 * A line is { key, item_id?, sku?, name?, qty, unitPrice, categories? }. Money never leaves as a decision: the caller
 * still writes its own order; this only says what would come off and why. Same engine, same answer, in every system.
 */
const express = require('express');
const { problem } = require('../lib/problem'); // API-STANDARD S1: the one error writer; each answer's old body is frozen in docs/contracts/api-legacy.json
const { schemaValidate } = require('../middleware/validate'); // S9: the request is checked against the route's own schema
const { SAID, faultOf, contract, ctxOf } = require('../lib/offers-contract'); // the contract (each route's operation) and the words of a refusal and of a fault
const {
  round: roundMoney
} = require('../lib/money'); /* ⭐ money.round — the one rounder (SPEC-money-one-reader.md): half away from zero, on the decimal value */
const router = express.Router();
const auth = require('../middleware/auth');
const { withEntity } = require('../db');
const eng = require('../lib/offers-engine').CBOffers;
/** the schema check of one route (its own operation in lib/offers-contract.js), as a list to spread after the gates: a route that takes no input has none */
function checked(route) {
  const operation = contract.operationFor(route);
  return operation.parameters || operation.requestBody ? [schemaValidate(operation)] : [];
}

const FIELDS = {
  percent_off: ['percent', 'scope', 'applies_to'],
  amount_off: ['amount', 'scope', 'applies_to'],
  tier_price: ['tiers', 'applies_to'],
  threshold: ['min_amount', 'min_qty', 'percent', 'amount', 'get_item_id', 'get_item_name', 'get_qty', 'get_percent'],
  buy_x_get_y: ['buy', 'get', 'get_percent', 'get_item_id', 'get_item_name', 'max_sets', 'applies_to'],
  bundle_price: ['bundle_items', 'bundle_price', 'max_sets'],
  shipping: ['amount', 'percent', 'min_amount'],
  price_range: ['min', 'max', 'applies_to']
};

// @does Nobody needs to sign in -> we list the kinds of offer our engine understands and the fields each takes -> the offer kinds.
router.get('/kinds', (req, res) => {
  try {
    const kinds = (eng && eng.kinds) || [];
    res.json({
      engine: 'chitbridge-offers',
      version: 1,
      kinds: kinds.map((item) => ({ kind: item, scope: (eng.KINDS[item] || {}).scope || 'line', fields: FIELDS[item] || [] }))
    });
  } catch (e) {
    problem(req, res, faultOf(e, req));
  }
});

const services = require('../lib/services'); // the one line reader and the one refusal of a line (CAT-312): offers no longer keeps a Number()||0 reader of its own
const nameOf = (line) => '"' + String(line.name || line.item_id || line.code || 'line ' + line.key).slice(0, 60) + '"';
/** the lines the engine reads, from the shared reader: { key, item_id, sku, name, qty, unitPrice, categories, excluded } (the listPrice alias is honoured too) */
const engineLines = (lines) => lines.map((line) => ({ key: line.key, item_id: line.item_id, sku: line.code, name: line.name, qty: line.qty, unitPrice: line.listPrice, categories: line.categories, excluded: line.excluded }));
async function ownOffers(req) {
  const entity_id = auth.entityOf(req);
  const catalogueView = require('../lib/catalogue-view');
  return catalogueView.liveOffers({ entity_id, withEntity });
}
/** the handler of evaluate (explain = false) and of explain (true): same engine, same answer, with a reason per adjustment on the second */
const answer = (explain) =>
  async function offersAnswer(req, res) {
    try {
      const read = services.normLines(req.body || {});
      if (!read.length)
        return problem(req, res, { status: 400, code: 'LINES_REQUIRED', detail: SAID.lines, legacy: { error: 'validation', message: SAID.lines } });
      const refused = services.lineRefusal(read, nameOf, { requirePrice: true }); /* CAT-312: a negative, blank or missing quantity or price is refused, never a free or negative line */
      if (refused) return problem(req, res, { status: 400, code: refused[0], detail: refused[1], legacy: { error: 'validation', message: refused[1] } });
      const lines = engineLines(read);
      const offers = Array.isArray(req.body.offers) && req.body.offers.length ? req.body.offers : await ownOffers(req);
      const ctx = Object.assign({ now: new Date(), currency: null }, ctxOf(req.body.ctx)); /* T2-NATDEF: the caller's stated money, never INR by name */
      ctx.timezone = await require('../lib/offers-live').shopZoneFor(offers, auth.entityOf(req), withEntity); /* CAT-247: the SERVER names the shop's zone (not a caller key), so a date-only window runs on the shop's own day */
      /* the engine phrases every 'why' through ctx.money; a caller from another system need not know that */
      if (typeof ctx.money !== 'function') ctx.money = (n) => require('../lib/money-words').moneyWords(Math.round(roundMoney(Number(n) || 0) * Math.pow(10, require('../lib/money').decimals(ctx.currency))), ctx.currency);
      const ev = eng.evaluate({ lines, offers, ctx });
      const out = {
        subtotal: ev.subtotal,
        total: ev.total,
        adjustments: ev.adjustments || [],
        notes: ev.notes || [],
        skipped: ev.skipped || [],
        perLine: eng.perLine ? eng.perLine(ev, lines) : {},
        offers_considered: offers.length,
        engine: 'chitbridge-offers',
        version: 1
      };
      if (explain)
        out.explain = (ev.adjustments || []).map((item) => ({ label: item.label, why: item.why, amount: item.amount, scope: item.scope, target: item.target }));
      res.json(out);
    } catch (e) {
      problem(req, res, faultOf(e, req));
    }
  };
// @does Basket lines and optional offers from a key with the offers scope -> we price the basket with those offers, or the shop's own, and refuse bad quantities or prices -> subtotal, total and each adjustment.
router.post('/evaluate', auth, auth.requireScope('offers'), ...checked('POST /evaluate'), answer(false));
// @does The same basket lines and offers from a key with the offers scope -> we price them as evaluate does and add a reason for each discount -> the totals with an explanation per adjustment.
router.post('/explain', auth, auth.requireScope('offers'), ...checked('POST /explain'), answer(true));

/* OpenAPI 3.0 — what another system reads to attach. Kept beside the code that it describes so it cannot drift far. */
// @does Nobody needs to sign in -> we assemble the offers API description other systems read to connect -> the OpenAPI document.
router.get('/openapi.json', (req, res) => {
  try {
    res.json(require('./openapi').assemble(req));
  } catch (e) {
    problem(req, res, faultOf(e, req));
  }
});
router.openapi = (function () {
  const line = {
    type: 'object',
    required: ['qty', 'unitPrice'],
    properties: {
      key: { type: 'string' },
      item_id: { type: 'string' },
      sku: { type: 'string' },
      name: { type: 'string' },
      qty: { type: 'number' },
      unitPrice: { type: 'number' },
      categories: { type: 'array', items: { type: 'string' } },
      excluded: { type: 'array', items: { type: 'string' } }
    }
  };
  const offer = {
    type: 'object',
    required: ['kind'],
    properties: {
      id: { type: 'string' },
      label: { type: 'string' },
      kind: { type: 'string', enum: (eng && eng.kinds) || [] },
      scope: { type: 'string', enum: ['line', 'cart'] },
      percent: { type: 'number' },
      amount: { type: 'number' },
      min_amount: { type: 'number' },
      min_qty: { type: 'number' },
      tiers: { type: 'array', items: { type: 'object', properties: { qty: { type: 'number' }, price: { type: 'number' } } } },
      buy: { type: 'number' },
      get: { type: 'number' },
      get_percent: { type: 'number' },
      get_item_id: { type: 'string' },
      get_item_name: { type: 'string' },
      get_qty: { type: 'number' },
      max_sets: { type: 'number' },
      bundle_items: { type: 'array', items: { type: 'string' } },
      bundle_price: { type: 'number' },
      min: { type: 'number' },
      max: { type: 'number' },
      applies_to: {
        type: 'object',
        properties: { item_ids: { type: 'array', items: { type: 'string' } }, category_ids: { type: 'array', items: { type: 'string' } } }
      },
      valid_from: { type: 'string' },
      valid_to: { type: 'string' }
    }
  };
  const adjustment = {
    type: 'object',
    properties: {
      offer_id: { type: 'string' },
      label: { type: 'string' },
      kind: { type: 'string' },
      scope: { type: 'string' },
      target: { type: 'string', nullable: true },
      amount: { type: 'number', description: 'negative = comes off' },
      basis: { type: 'string' },
      why: { type: 'string' },
      shortfall: { type: 'number' },
      claim: { type: 'object' }
    }
  };
  const result = {
    type: 'object',
    properties: {
      subtotal: { type: 'number' },
      total: { type: 'number' },
      adjustments: { type: 'array', items: adjustment },
      notes: { type: 'array', items: adjustment },
      skipped: { type: 'array', items: { type: 'object' } },
      perLine: { type: 'object' },
      offers_considered: { type: 'integer' },
      explain: { type: 'array', items: { type: 'object' } }
    }
  };
  const body = {
    type: 'object',
    additionalProperties: false /* CAT-284: the DOCUMENTED shape is closed; the route stays tolerant (an unknown key is ignored) until a /v2, Athi API-43 */,
    required: ['lines'],
    properties: {
      lines: { type: 'array', items: line },
      offers: { type: 'array', items: offer, description: "omit to evaluate against the caller entity's live offers" },
      ctx: { type: 'object', properties: { currency: { type: 'string' }, now: { type: 'string', format: 'date-time' } } }
    }
  };
  return {
    schemas: { Line: line, Offer: offer, Adjustment: adjustment, Result: result, EvaluateBody: body },
    paths: contract.pathsOf()
  };
})();
module.exports = router;
