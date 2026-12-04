/*
 * OWNS      taking a supplier's delivery into the buyer's own catalogue.
 * CALLED BY web Catalogue › Adopt.
 * FLOW      consider → name + sku → mintProduct on the shop's default schema
 * CARD      06-catalogue-pim/adopt-a-supplier-s-delivery-into-my-catalogue
 */
/**
 * ── routes/adopt.js · TAKING A SUPPLIER'S DELIVERY INTO YOUR OWN CATALOGUE ─────────────────────────────────────
 *
 * Athi, 2026-09-10: *"create the product and SKU etc according to your own way of doing and then accept the
 * product, but we can offer that facility so he doesn't need to create all by himself. So offer is the right way
 * of doing, but should not be so easy — just a button should not accept the product, it has to ask for
 * confirmation. If it is not his own vertical, refuse and say if you want to override then please say so."*
 *
 * TWO ROUTES, AND THE SPLIT IS THE DESIGN:
 *
 *   GET  /api/adopt/:chit_id   what this delivery OFFERS. Reads nothing into anything. Safe to call twice.
 *   POST /api/adopt/:chit_id   accept named lines, with the shop's OWN name, SKU and price for each.
 *
 * ⭐⭐⭐ THE POST CANNOT BE A ONE-TAP ACCEPT, and that is enforced rather than requested: it takes an explicit list
 * of lines, and each one must carry the shop's own `name` and `sku`. There is no "accept everything" parameter.
 * A caller that wanted to skip the confirmation would have to compose the confirmation's own output by hand,
 * which is exactly the friction Athi asked for.
 *
 * ⚠️ THE RULES LIVE IN lib/adopt.js, NOT HERE. This route reads a chit, asks the engine, and mints what the engine
 * allowed. It re-checks on POST rather than trusting what the GET said, because the two calls are minutes apart
 * and a shop's sector or a supplier's kind can change between them.
 */
'use strict';
const express = require('express');
/** a price the shop typed: blank or absent -> null (no price), a plain non-negative finite figure -> the number, anything else -> NaN (refused). Never Number('') = 0. */
function adoptPrice(value) {
  if (value == null || (typeof value === 'string' && !value.trim())) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return NaN;
  const n = typeof value === 'number' ? value : /^[ ]*[0-9]+([.][0-9]+)?[ ]*$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}
/**
 * the shop's own words for a line it adopts → the refusal in words (the first that applies: name, price, SKU), or null when all three are usable.
 * reviews4 GF-catalogue-01 M14: a blank price is NO price (null), never 0; `price` is adoptPrice(w.price), so NaN is text that is not a plain non-negative figure.
 */
function typedRefusal(w, name, price) {
  if (!name) return 'this needs your own name for it before it can be added';
  if (Number.isNaN(price)) return 'that price cannot be read — write it as 1299.50, or leave it blank to set it later';
  if (!String(w.sku || '').trim()) return "this needs your own SKU — the supplier's is never adopted";
  return null;
}
const { problem, uuidParam } = require('../lib/problem'); // API-STANDARD S1: the one error writer · K-1: the one guard for an id in the address
const logger = require('../lib/logger');
const router = express.Router();
const auth = require('../middleware/auth');
const { queryFor, withEntity } = require('../db');
const adopt = require('../lib/adopt');
const govresolve = require('../lib/govresolve'); /* VERT-13: THE resolver of the shop's trade */
const { mintProduct } = require('../lib/mint-product');
const cost = require('../lib/cost');
const { words, failed, contract } = require('../lib/adopt-contract'); // the contract (each route's operation) and the words of a refusal

const ctx = (req) => auth.entityOf(req);
router.param('chit_id', uuidParam(words.notFound)); // K-1: a chit_id that is not a uuid is a 404, as an unknown one is; the database is never asked

/**
 * ⚠️ THE SENDER'S TRADE TRAVELS WITH THE GOODS, and where it is not on the chit it is looked up. A batch number is
 * a fact about the medicine, not about who is holding it — so the RECEIVER'S sector cannot make an expiry
 * optional, and the requirement has to come from the party that sent it.
 */
async function senderOf(chit) {
  const bj = chit.business_json || {};
  if (bj.source && bj.source.sectors) return { name: bj.source.name || (bj.party && bj.party.name), sectors: bj.source.sectors };
  /**
   * ⚠️⚠️ THERE IS NO FALLBACK LOOKUP, and there must not be. A receiver CANNOT read a supplier's
   * entity_profile — it is RLS-isolated and that is correct; nobody should be able to read another
   * business's profile just because they were sent something. The first cut tried anyway, got zero rows
   * (an empty answer, not an error) and silently judged every delivery as coming from a trade-less shop.
   * ⭐ So the stamp above is the ONLY source. If it is absent the goods require nothing, which is exactly
   * what a sender who declared no trade means.
   */
  return { name: (bj.party && bj.party.name) || chit.sender_name || null, sectors: [] };
}

/** what the receiving shop is, and what it already stocks — the two things the engine needs about "me" */
async function receiverOf(entity_id) {
  /* VERT-13: the receiver's trade is THE resolver's (constitution → identity → declared sectors), the same answer every other box reads.
     verticalOf never throws: a shop whose trade cannot be read answers "not stated" (logged), which gates nothing. */
  const sectors = govresolve.tradeWordsOf(await govresolve.verticalOf(entity_id));
  /**
   * ⚠️⚠️ MATCH ON WHAT THE SUPPLIER CALLS IT, NOT ONLY ON WHAT THE SHOP CALLS IT — and [ADOPT-02] found this
   * the first time a person walked the screen. The shop adopted "Paracetamol 500mg strip" as "Paracetamol
   * 500", and the next delivery of the very same line was offered again as NEW. Accept it twice and the
   * catalogue holds two products for one thing, which no report afterwards can unpick.
   * ⭐ The platform already had the idea: item_data.aliases is "the words this supplier uses", written by
   * the counter when it matches a delivery line by hand (POST /api/till/alias). Adoption writes one too, so
   * the two paths teach the same catalogue the same thing.
   */
  const r = await withEntity(entity_id, (db) =>
    db.query(
      `SELECT item_data->>'name' AS name, item_data->'aliases' AS aliases
       FROM catalogue_items WHERE entity_id = $1`,
      [entity_id]
    )
  );
  const have = new Set();
  const add = (v) => {
    const k = String(v || '')
      .trim()
      .toLowerCase();
    if (k) have.add(k);
  };
  for (const row of r.rows) {
    add(row.name);
    (Array.isArray(row.aliases) ? row.aliases : []).forEach((item) => add(item && item.text));
  }
  return {
    sectors,
    has_item: (n) =>
      have.has(
        String(n || '')
          .trim()
          .toLowerCase()
      )
  };
}

/** the delivery itself, from THIS shop's own copy — never the sender's */
async function deliveryOf(entity_id, chit_id) {
  const found = await withEntity(entity_id, (db) =>
    db.query(
      `SELECT h.chit_id, h.purpose, h.business_json, h.created_at, h.sender_entity_id, d.line_items
       FROM chit_header h
       LEFT JOIN chit_detail d ON d.chit_id = h.chit_id AND d.entity_id = h.entity_id
      WHERE h.entity_id = $1 AND h.chit_id = $2`,
      [entity_id, chit_id]
    )
  );
  return found.rows[0] || null;
}

/** ⚠️ the supplier's own designation (b216) — resale or own_use, answered once for the relationship */
async function supplierKind(entity_id, supplier_entity_id) {
  if (!supplier_entity_id) return null;
  try {
    const r = await withEntity(entity_id, (db) =>
      db.query(
        `SELECT supply_kind, nickname FROM supplier_list
        WHERE owner_entity_id = $1 AND supplier_entity_id = $2`,
        [entity_id, supplier_entity_id]
      )
    );
    return r.rows[0] ? { supply_kind: r.rows[0].supply_kind, nickname: r.rows[0].nickname } : null;
  } catch (e) {
    logger.fellBack('adopt supplierKind: the read failed — answered with nothing', e);
    return null;
  }
}

/** who sent the goods: the trade on the chit, and this shop's own designation of the supplier (resale or own_use, and its nickname) laid over it */
async function senderWithKind(entity_id, chit) {
  const from = await senderOf(chit);
  const kind = await supplierKind(entity_id, chit.sender_entity_id);
  if (kind) {
    from.supply_kind = kind.supply_kind;
    from.name = require('../lib/party-key').partyName({ nickname: kind.nickname, name: from.name });
  }
  return from;
}

/** ⭐ WHAT THIS DELIVERY OFFERS — reads only. Grouped the way a person reads it, never as forty rows. */
// @does A delivery chit id in -> we read what its lines would add to your catalogue, grouped the way a person reads it, writing nothing -> the offer.
router.get('/:chit_id', auth, ...contract.checked('GET /:chit_id'), async (req, res) => {
  try {
    const entity_id = ctx(req);
    const chit = await deliveryOf(entity_id, String(req.params.chit_id));
    if (!chit) return problem(req, res, { status: 404, ...words.notFound() });

    const from = await senderWithKind(entity_id, chit);
    const me = await receiverOf(entity_id);

    const out = adopt.considerAll(chit.line_items || [], from, me, {});
    /* [OFFR-04] seed.cost is the supplier's price to this shop: an actor without can_see_costs reads the offer without it, at any depth (the owner is untouched) */
    if (!(await cost.canReadSafe(req, entity_id))) out.rows.forEach(cost.dropCostKeys);
    res.json({
      chit_id: chit.chit_id,
      from: { name: from.name, vertical: adopt.verticalOf(from.sectors), supply_kind: from.supply_kind || null },
      says: out.says,
      rows: out.rows,
      /* ⚠️ counts, so a screen can lead with what needs a person rather than with a list */
      counts: { offer: out.offer.length, refused: out.refused.length, already: out.already.length, not_for_sale: out.not_for_sale.length }
    });
  } catch (e) {
    problem(req, res, failed(e, req, 'Could not read the delivery'));
  }
});

/**
 * ⭐⭐⭐ ACCEPT — and only what was named, with the shop's own words for it.
 *   { accept: [ { line, name, sku, price, unit, override, keep_stock } ] }
 *
 * ⚠️ EVERY LINE IS RE-CONSIDERED. What the GET offered is not a token: the shop's sector, the supplier's kind or
 * the catalogue can all have changed since, and a POST that trusted a minutes-old answer would be a way to adopt
 * something the rules now refuse.
 *
 * ⚠️ `name` IS REQUIRED even though the seed suggested one. Athi: the receiver creates the product "according to
 * your own way of doing" — so the shop has to have looked at it. Accepting a supplier's wording by default is how
 * a catalogue slowly becomes somebody else's.
 */
// @does A delivery chit id and the lines you accept in -> we add each as your own catalogue item under your name and SKU, refusing those that fail the rules now -> what was added and what was refused.
router.post('/:chit_id', auth, ...contract.checked('POST /:chit_id'), async (req, res) => {
  try {
    const entity_id = ctx(req);
    const wanted = Array.isArray((req.body || {}).accept) ? req.body.accept : [];
    if (!wanted.length) return problem(req, res, { status: 400, ...words.noLines() });

    const chit = await deliveryOf(entity_id, String(req.params.chit_id));
    if (!chit) return problem(req, res, { status: 404, ...words.notFound() });
    const lines = chit.line_items || [];
    const from = await senderWithKind(entity_id, chit);
    const me = await receiverOf(entity_id);

    const made = [],
      refused = [],
      schema_id = await require('../lib/catalogue-write').defaultSchemaId(entity_id); /* S2: the shop's OWN schema, never the body's */
    for (const w of wanted) {
      const i = Number(w.line);
      const line = lines[i];
      if (!line) {
        refused.push({ line: i, why: 'no such line on this delivery' });
        continue;
      }

      /* ⚠️ RE-CHECKED HERE, against the rules as they are NOW */
      const say = adopt.consider(line, from, me, { purpose: w.purpose, override: w.override === true });
      if (say.may !== 'offer') {
        refused.push({ line: i, why: say.why || say.may, refused: say.refused });
        continue;
      }

      const name = String(w.name || '').trim();
      const price = adoptPrice(w.price);
      const typedWhy = typedRefusal(w, name, price);
      if (typedWhy) {
        refused.push({ line: i, why: typedWhy });
        continue;
      }

      /**
       * ⭐ THE SHOP'S PRODUCT, seeded from theirs. The attributes the vertical requires travel; the COST travels
       * as a cost; the selling price is whatever the shop said and nothing else.
       * ⚠️ batch_tracked rides along so a pharma product arrives already keeping stock per batch (b215) rather
       * than needing somebody to remember afterwards.
       */
      const item_data = Object.assign({}, say.seed.attributes, {
        name,
        sku: String(w.sku).trim(),
        unit: w.unit || say.seed.unit || null,
        price,
        cost: say.seed.cost,
        batch_tracked: w.batch_tracked == null ? say.seed.batch_tracked : !!w.batch_tracked,
        adopted_from: say.seed.from,
        adopted_at: new Date().toISOString(),
        /* ⭐ THE SUPPLIER'S OWN WORDING, kept so the next delivery of this line is recognised rather than
           offered again. Same shape the counter writes when it matches a line by hand. */
        aliases: [
          {
            by: (say.seed.from && say.seed.from.name) || null,
            text: String(line.particulars || '').slice(0, 120),
            unit: (line && line.unit) || null,
            factor: null,
            at: new Date().toISOString()
          }
        ],
        /* ⚠️ AN OVERRIDE LEAVES A TRACE ON THE PRODUCT ITSELF, not only in a log. Somebody looking at a pharma
           line in a grocery's catalogue in a year should be able to see that a person decided that. */
        adopted_override: say.overridden ? say.vertical : undefined
      });
      Object.keys(item_data).forEach((item) => item_data[item] === undefined && delete item_data[item]);

      const r = await mintProduct({ query: queryFor(entity_id), withEntity, entity_id, schema_id, item_data, rid: req.id, note: 'adopted from a delivery' });
      if (r.error) {
        refused.push({ line: i, why: r.error });
        continue;
      }
      made.push({ line: i, item_id: r.item.item_id, name, missing: say.missing });
    }

    res.json({
      message: made.length + ' added to your catalogue',
      added: made,
      refused,
      says: made.length + ' added' + (refused.length ? ' · ' + refused.length + ' not' : '')
    });
  } catch (e) {
    problem(req, res, failed(e, req, 'Could not adopt'));
  }
});

router.openapi = { paths: contract.pathsOf(), schemas: {} }; // S9: the 2 routes (lib/adopt-contract.js)

module.exports = router;
