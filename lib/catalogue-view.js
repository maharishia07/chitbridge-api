'use strict';
/* OWNS one catalogue read for every principal (public storefront, B2B, network) and the shop's pack words it carries (tax id word, UPI only where the pack has it)
 * CALLED BY lib/network-offers, offer-clash, offers-live, services; routes/catalogue, chits, integrations, network-design, offers, relationships
 * FLOW identity row + items -> the principal's access -> cost strip -> lines[] -> pack words (UPI id kept only when the pack carries UPI) -> the view
 * CARD storefront-and-catalogue/catalogue */
/**
 * catalogue-view.js — ONE catalogue read, many principals (SPEC-one-path-many-principals).
 *
 * OWNS      what one principal (storefront visitor · B2B buyer · network member) may see of one shop's catalogue, and the shop's terms
 *           that ride with it (units, whether the shelf price includes tax — policy.flagOf with the shop's country).
 * CALLED BY routes/catalogue.js · routes/chits.js · routes/offers.js · routes/relationships.js · routes/integrations.js · routes/network-design.js ·
 *           lib/services.js · lib/network-offers.js · lib/offers-live.js · lib/offer-clash.js
 * FLOW      principal + shop → access (storefront_access / relationship / network) → the visible products → the view (prices, units, terms)
 * CARD      06-catalogue-pim/catalogue-read
 *
 * Athi, 2026-07-29: "there is no difference between a storefront or a B2B relationship. In storefront you carry the
 * customer user id; in B2B you carry the other store name; the same applies to network, with the access level
 * permission. So all paths remain the same."
 *
 * He is right, and the live supplier hop proved the cost of not doing it: Alpha Timbers saw NOTHING from its supplier
 * while the identical catalogue was fully visible on the public storefront — not governance, just two pieces of code
 * answering the same question, one of them years behind.
 *
 * ── ACCESS, and why v1 stops where it does ──────────────────────────────────────────────────────────────────────
 * `buildPublicView()` returns exactly what the ANONYMOUS storefront returns. Every caller — a customer on the public
 * storefront, an entity browsing its supplier, a network peer — gets the same payload.
 *
 * That is deliberate, and it is NOT laziness. Two facts constrain it:
 *   1. `GET /api/catalogue/:bridge_id` is PUBLIC and unauthenticated, so everything this returns is already
 *      world-readable. Serving it to a logged-in entity therefore adds ZERO exposure.
 *   2. Adding a supplier is UNILATERAL — `POST /api/relationships/suppliers` inserts a supplier_list row with no
 *      consent from the supplier. So "we are related" is SELF-ASSERTED and cannot authorise anything beyond public.
 *
 * ⚠️ An earlier draft of the spec claimed a relationship check was "strictly stronger" than the existing publish gate.
 * That was WRONG for exactly reason 2. A `related` tier that shows MORE than public needs BILATERAL consent, which
 * supplier_list does not model. Do not add one until it does.
 */
const itemstatus = require('./itemstatus');
const log = require('./logger');
const availability = require('./availability');
const sellablePrice = require('./sellable-price'); // CAT-324: when a stored price cannot be sold — one rule for the order, the till and the shop window
/* ⭐ the catalogue declares, a row overrides — an outward reader sees the RESOLVED value. */
const defaults = require('./defaults');
const policy = require('./policy');
const { boundRead } = require('./bound-read'); /* SEC-198: the identities read runs under its own id's binding */

/**
 * The shop's declared face (b112). Never trusted from the request.
 *
 * ⚠️ THE WHOLE FACE, ONCE. This used to return only the order contract and throw the rest away, so the grouping
 * declaration further down read `catalogue_face` a SECOND time — while the comment beside it said "reading the
 * face twice would be a query for nothing". It was right, and it was describing the code it sat in. Now the row
 * is read once and every reader takes what it needs from it: the order contract, the identity declaration, and
 * the catalogue-level DEFAULTS a row may inherit.
 */
async function getFace({ entity_id, withEntity }) {
  try {
    /* ⭐ ONE network round trip when the db module offers it (readBatch); the injected withEntity stays the fallback,
       so a caller that passes a transaction client of its own is unchanged. Read on every product page open. */
    const sql = `SELECT face FROM catalogue_face WHERE entity_id = $1`;
    let faceResult = null;
    try {
      const db = require('../db');
      if (typeof db.readBatch === 'function') faceResult = (await db.readBatch(entity_id, null, [{ text: sql, params: [entity_id] }]))[0];
    } catch (e) {
      log.fellBack('catalogue-view: the helper failed — answered with nothing', e);
      faceResult = null;
    }
    if (!faceResult) faceResult = await withEntity(entity_id, (db) => db.query(sql, [entity_id]));
    return (faceResult.rows[0] && faceResult.rows[0].face) || {};
  } catch (e) {
    log.fellBack('catalogue-view: the read failed — answered with an empty set', e);
    return {};
  }
}

/** The order contract, from a face already in hand. */
function orderInputOf(face, orderInput) {
  const f = face || {};
  return orderInput.resolve(f.order_input || (f.method ? { preset: f.method } : null));
}

/**
 * Is this owner's catalogue exposed at all? (b114)
 *
 * Athi's model: a public catalogue is open to the world — a visitor may be a person, another store, or a network
 * peer, and the requester's TYPE is irrelevant; only the owner's setting is. A private entity is closed to all of them.
 *
 * Before b114 there was no such setting: availability was `hasSchema || finishes.length`, so ADOPTING a catalogue
 * silently published your storefront. Publishing is now an explicit act.
 *
 * SELF-HEALING: if the column is not applied yet, return null and the caller keeps the pre-b114 behaviour exactly —
 * so code and migration can land in either order.
 */
/**
 * sameNetwork(query, aBridge, bBridge) → are these two entities under one network?
 *
 * `cb_entity.path` is an ltree, so a network is a TREE and membership is a shared root. One query, whatever the
 * depth — Athi's O(1) rule: a per-ancestor walk would be a query per level.
 *
 * ⭐ TOP-CORRECT (2026-10-14): the root alone was not enough — suspend changes cb_edge.state and never the path, so a
 * suspended member kept reading the `network` tier. The answer is lib/network-membership.sameNetwork: one root AND both
 * in standing (no suspended governance edge on either side or its ancestors). Returns false on anything unresolvable.
 */
const sameNetwork = (query, aBridge, bBridge) => require('./network-membership').sameNetwork(query, aBridge, bBridge);

/** NET-53: is this shop closed? The ONE test: gateOfRow (a closed shop is private to everyone) and the network search (a closed shop is not searched in its network) both ask it. */
const isClosed = (row) => !!row && row.business_status === 'closed';
/**
 * gateOfRow(row, visibilityCap) → { visibility } when the row decides, or { network: true, bridge_id } when only "is the reader in this shop's network?" is left.
 * PURE: row = the identities gate columns (catalogue_visibility, plan, params_override, bridge_id, business_status). The ONE definition of the narrowest-wins rule:
 * closed overrides everything and lands above the cap; no cap injected closes (never opens); a cap of private closes network and public alike.
 */
function gateOfRow(row, visibilityCap) {
  const visibility = row.catalogue_visibility;
  const chosen = ['public', 'private', 'network'].includes(visibility) ? visibility : null;
  if (isClosed(row)) return { visibility: 'private' };
  if (!visibilityCap) return { visibility: chosen === 'network' ? 'private' : chosen }; // not injected → closed, never open
  const visibilityLimit = visibilityCap.capOf({ plan: row.plan, paramsOverride: row.params_override || {} });
  // The cap bounds how OPEN, so it closes `network` as surely as `public`.
  if (visibilityLimit.max === 'private' && chosen !== 'private') return { visibility: 'private' };
  // NETWORK: resolved against THIS reader by the caller. A member of the same network sees it exactly as public; everyone else sees private.
  if (chosen === 'network') return { network: true, bridge_id: row.bridge_id };
  return { visibility: chosen };
}
/**
 * ── THREE TIERS ────────────────────────────────────────────────────────────────────────────────────────────────
 * Athi, 2026-08-06: *"if there are internal departments where the entity is protected, those catalogues will not be
 * visible outside — but the entities WITHIN the network can see those. They are like their warehouse."*
 *
 *     public   anyone with the link, and it appears on the network storefront
 *     network  members of the same network only — the warehouse
 *     private  nobody but the owner
 *
 * ⚠️ THIS IS THE FIRST TIME THIS FUNCTION HAS CARED WHO IS ASKING, and that is not a small change. The header of
 * this file records why v1 deliberately returned the same payload to everyone: a supplier link is UNILATERAL, so
 * "we are related" is self-asserted and cannot authorise anything beyond public — "a `related` tier that shows MORE
 * than public needs BILATERAL consent, which supplier_list does not model. Do not add one until it does."
 *
 * A NETWORK is that bilateral relationship. Membership is placed by whoever governs the network and is visible to
 * both sides; it is not something one party asserts about another. So this satisfies the precondition rather than
 * breaking the rule — and the rule stands unchanged for supplier links, which still see exactly public.
 *
 * `viewer` is the reading entity's bridge_id, or null for the anonymous storefront. Absent viewer → public only.
 */
async function catalogueVisibility({ entity_id, query, visibilityCap, viewer }) {
  try {
    // One query, more columns — the cap must be applied at READ, not only at write.
    //
    // ⚠️ THE CASE THAT MATTERS: an entity that published itself and was capped AFTERWARDS. Its stored flag still
    // says `public`, so a write-time check alone would leave the catalogue served to the world while the operator
    // believes it is closed. Athi, 2026-08-06: "how do we protect a private catalogue — say it is done from the
    // networking side?" A guard that only runs when someone presses save is not protection.
    const identityResult = await boundRead(query, entity_id, 'SELECT catalogue_visibility, plan, params_override, bridge_id, business_status FROM identities WHERE identity_id = $1', [entity_id]);
    const row = identityResult.rows[0];
    if (!row) return null;

    /**
     * ⭐⭐ CLOSED IS A THIRD INPUT TO THE SAME NARROWEST-WINS RULE. Athi, 2026-08-20, describing the three
     * states as a corner shop's day:
     *
     *     open    door open, come in, order
     *     away    door open, nobody at the counter, leave your order
     *     closed  SHUTTER DOWN — nothing to see
     *
     * ⚠️⚠️ AND THE CODE DID CLOSE TO THE OPPOSITE. `business_status = 'closed'` refused ORDERS
     * (routes/catalogue.js:569,620) and left the catalogue FULLY VISIBLE. So a shopkeeper who set "closed"
     * expecting the door shut was still showing their entire catalogue to the world — they had only stopped
     * taking money for it. That is not a cosmetic mismatch: it is a privacy expectation quietly broken by the
     * one control a person reaches for to stop exactly that.
     *
     * ⭐ NO NEW MECHANISM. Closed is not a fourth visibility tier, it is a TEMPORARY OVERRIDE of whichever
     * tier was chosen — so it enters the existing resolution rather than sitting beside it, and it inherits
     * everything that already works. It also lands ABOVE the cap check on purpose: closed is absolute, and a
     * network-provisioned node cannot be opened by its operator while its own shutter is down.
     *
     * ⚠️ IT OVERRIDES, IT NEVER OVERWRITES. `catalogue_visibility` is untouched, so reopening restores the
     * choice with nobody needing to do anything. Athi: *"otherwise everyone connected has to remove if one
     * store is not going to be useful at all."* A shutter, not a demolition.
     *
     * ⚠️ AND IT CLOSES TO THE NETWORK TOO — Athi: *"network + closed, not visible to network also."* That
     * falls out for free, because `private` already excludes network members.
     */
    /* the decision itself is gateOfRow (pure, one definition: the bulk read of NET-98 hands it the same row); only the same-network question needs a read */
    const gate = gateOfRow(row, visibilityCap);
    if (gate.network) return (await sameNetwork(query, viewer, gate.bridge_id)) ? 'public' : 'private';
    return gate.visibility;
  } catch (e) {
    /* [REVIEWS3 GF-cat-01 M1 / EL M1] FAIL CLOSED: only "the b114 column is not there yet" (Postgres 42703) keeps the pre-b114 open answer; a timeout or any
       other fault on the gate read must never serve a closed or private catalogue to an anonymous caller. */
    log.fellBack('catalogue-view: the gate read failed', e);
    return e && (e.code === '42703' || /column .* does not exist/i.test(String(e.message))) ? null : 'private';
  }
}

/**
 * liveOffers — the offers a customer may be promised: LIVE, and not customer-group scoped. ONE reader for the
 * storefront payload AND the order path (routes/catalogue.js applies them to a shop order with the same engine).
 * No offers table, or the migration not run → [] — a catalogue without offers is the ordinary case, never a failure.
 */
/** ⭐ ONE MAPPING from a stored offer row to what the engine reads — liveOffers and the network's pinned versions both use it */
function offerFromRow(d) {
  const rules = d.rules && typeof d.rules === 'object' ? d.rules : {};
  const alias = rules.alias != null ? String(rules.alias).trim() : '';
  const o = Object.assign({}, rules, { id: d.definition_id, label: alias || d.name, kind: d.sub_kind });
  delete o.alias;
  return o;
}
/** offersOfRows(rows) → the offers the engine reads, from the stored definition rows (PURE; liveOffers and the bulk read share it) */
function offersOfRows(rows) {
  return (rows || []).map(offerFromRow).filter((item) => item.kind);
}
/** the seller's live offers for a viewer: all of them (all: true), or those the viewer's groups reach (the groups read only when an offer is aimed at one) */
async function liveOffers({ entity_id, withEntity, viewer, groups, all }) {
  try {
    const offerRows = await withEntity(entity_id, (db) =>
      db.query(
        `SELECT d.definition_id, d.name, d.sub_kind, v.rules
         FROM definition d
         LEFT JOIN definition_version v
           ON v.definition_id = d.definition_id AND v.version = d.current_version
        WHERE d.entity_id = $1 AND d.kind = 'offer' AND d.status = 'live'
        ORDER BY d.name`,
        [entity_id]
      )
    );
    /* ⭐ THE ALIAS IS THE ONLY NAME THAT LEAVES THE SHOP (Athi, 2026-09-06 19:2x: "inside he may have tier1, tier2, tier3, but outside everyone
       sees it as tier1 only"): rules.alias ("Shown to customers as") replaces the offer's name on every customer-facing surface — the
       storefront, the Suppliers screen, the list tag, the recorded line. The internal name stays in Offers. */
    const offers = offersOfRows(offerRows.rows);
    if (all) return offers; /* the caller filters with groups it read in the same round trip (buildPublicView) */
    /* ⭐ CUSTOMER-ONLY OFFERS (Athi, 2026-09-06: "each customer gets a personalised discount… through the Suppliers menu"): an offer
       "Only for" a group or one customer reaches a viewer the SELLER's customer list places there (lib/customer-groups). No viewer — the public storefront — sees none of them: a promise to a stranger is a broken commitment, not a missed one. */
    const customerGroups = require('./customer-groups');
    const groupList = Array.isArray(groups) ? groups : await customerGroups.groupsFor(offers, { seller_id: entity_id, viewer_id: viewer, withEntity });
    return customerGroups.offersFor(offers, groupList);
  } catch (e) {
    log.fellBack('catalogue-view: the read failed — answered with none', e);
    return [];
  }
}
/** CAT-241: an ADOPTED source's items join the public answer here (finishes, lines, offers and summary all read them): a clone with the buying side
 *  dropped through the ONE strip (cost.dropCostKeys, lib/cost.js COST_KEYS); the clone leaves the shared resolve() result untouched for its other readers */
function publicItemsOf(items) {
  return Array.isArray(items) ? require('./cost').dropCostKeys(structuredClone(items)) : items;
}
/** categoriesOfRows(rows) → the live categories for the crumb above a product: id, name, parent (PURE) */
function categoriesOfRows(rows) {
  return (rows || []).map((item) => ({ id: item.definition_id, name: item.name, parent: (item.rules && item.rules.parent) || null }));
}
/**
 * hideUnsellable(finishes) → how many adopted lines were taken off the shop window because they carry no sellable price (none, or a negative one — CAT-324).
 * Mutates each finish's items in place (hidden, never deleted); the count is the owner's `unpriced_hidden`.
 */
function hideUnsellable(finishes) {
  let hidden = 0;
  for (const finish of finishes) {
    const keep = [];
    for (const it of finish.items || []) {
      const commercials = (it && it.commercials) || {};
      const rawPrice = commercials.price != null && commercials.price !== '' ? commercials.price : commercials.price_per_litre;
      /* ⭐ THE ONE PRICE READER (SPEC-money-one-reader.md), then the one sellable rule (CAT-324: a negative price is no price) */
      if (sellablePrice.soldAt(require('./money').priceOf(rawPrice)) !== null) keep.push(it);
      else hidden++;
    }
    finish.items = keep;
  }
  return hidden;
}

/* SEC-75: the OWNER's preview reads their OWN (maybe private) schema bound to the owner (db.queryFor); the public branch stays the plain query (public + active rows only, by the policy). */
const schemaReader = (asOwner, shopId, query) => (asOwner ? require('../db').queryFor(shopId) : query);

/** [REVIEWS3 GF-cat-01 M2] a failed switch read must never let cost out: the strip that has no switch runs anyway (the failure is logged, the cost keys of every line are dropped) */
function dropCostRegardless(items, failure) {
  log.fellBack('catalogue-view: the helper failed — cost dropped regardless', failure);
  for (const it of items) if (it && it.item_data) require('./cost').dropCostKeys(it.item_data);
}
/** the tax a slab resolution shows a viewer, or null. CAT-363: a rate that has not begun (`pending`) is the seller's own until its day, so it shows nothing; TAX-EXPLICIT: nor does an unreadable cess (both are refused at send) */
function shownTax(resolved, shopScheme) {
  return resolved && resolved.rate != null && !resolved.pending && !resolved.cess_unreadable ? { rate: resolved.rate, cess: resolved.cess /* the slab reader's own figure: 0 when the rate states no cess */, name: resolved.name || null, scheme: shopScheme || resolved.scheme } : null; /* AE2-F-01: the shop's pack word, never a literal default */
}

/**
 * The one catalogue read. Returns { available:false } when the owner has published nothing, else the full payload.
 * Dependencies are injected so this stays a pure module and both routes share ONE implementation.
 */
async function buildPublicView({
  entity,
  query,
  withEntity,
  catalogueBuild,
  orderInput,
  identity,
  catalogueRead,
  container,
  visibilityCap,
  viewer,
  viewer_id,
  asOwner
}) {
  // The gate comes FIRST: a private catalogue must cost nothing and reveal nothing — not a schema, not an item
  // count, not a timing difference worth measuring. Identical shape to "this owner has published nothing".
  const visibility = await catalogueVisibility({ entity_id: entity.identity_id, query, visibilityCap, viewer });
  /* the OWNER previewing their own shop passes the gate; the answer carries the real visibility so the page can say so */
  if (visibility === 'private' && !asOwner) return { available: false, reason: 'private' };

  /**
   * ⭐⭐ EVERYTHING AFTER THE GATE STARTS TOGETHER (2026-09-07, measured: this page cost 15 database trips and 1.5–1.8 s, and it is the
   * first thing a customer sees). None of these reads depends on another — the schema, the face, the items, the policy, the adoptions,
   * the storefront mode — and awaiting them in a line paid the distance to the database once per read.
   * ⚠️ THE GATE ABOVE STAYS ALONE (a private shop is refused before any of its rows is read); applyDue is CHAINED to the items (a parked price change lands before the read that shows prices).
   */
  const readSchema = schemaReader(asOwner, entity.identity_id, query); /* sweep:public */
  const _pSchema = readSchema(
    `SELECT schema_id, schema_name FROM entity_schemas
     WHERE entity_id = $1 AND status = 'active' AND is_default = true${asOwner ? '' : " AND visibility = 'public'"} LIMIT 1`,
    [entity.identity_id]
  ).then(async (reply) => {
    const rows = reply.rows.length
      ? (
          await readSchema(
            `SELECT field_key, field_name, field_type, required, min_value, display_order
             FROM schema_fields WHERE schema_id = $1 ORDER BY display_order`,
            [reply.rows[0].schema_id]
          )
        ).rows
      : [];
    return { sch: reply, fields: rows };
  });
  const _pFaceEarly = getFace({ entity_id: entity.identity_id, withEntity });
  const _pItems = require('./schedule')
    .applyDue(entity.identity_id)
    .catch(log.orElse('catalogue-view: the helper failed — carried on without it')) /* a schedule that cannot run must never stop a shop from opening */
    .then(() =>
      withEntity(asOwner ? entity.identity_id : null, (db) =>
        db.query(
          `SELECT item_id, item_data, created_at FROM catalogue_items
       WHERE entity_id = $1 AND is_active = true ORDER BY created_at DESC, item_id`,
          [entity.identity_id]
        )
      )
    );
  /* ⚠️ these three were already parallel (2026-09-05); they simply start earlier now, with the rest */
  const _pPolicy = policy.get(entity.identity_id).catch(log.orElse('catalogue-view: failed — answered with an empty set', {}));
  const _pAdo = withEntity(entity.identity_id, (db) =>
    db.query(`SELECT source_key, commercials FROM catalogue_adoption WHERE entity_id = $1 AND visible = true`, [entity.identity_id])
  ).catch(log.orElse('catalogue-view: the read failed — answered with none', { rows: [] }));
  const _pSf = boundRead(query, entity.identity_id, 'SELECT storefront_access, policy_flags, country FROM identities WHERE identity_id = $1', [entity.identity_id]).catch(
    log.orElse('catalogue-view: the read failed — answered with none', { rows: [] })
  );
  /* ⭐ THE ONE STOCK READER (T1-INV) starts with the wave: the shop's own ledger, read once for the whole shelf. Used only when no connector owns the shop's
     stock stream (availability.sourceOf); a ledger not yet migrated (b214) is unknown stock, said in the log. R104: a dish made to order is left out (counted_only, lib/stocked) — UNKNOWN to a shopper, never 0, so qty_zero_hides cannot hide it and it never reads "sold out" from a count of sales. */
  const _pLedger = require('./schema')
    .hasTable('stock_balance')
    .then((reply) => (reply ? require('./stock-store').onHand(entity.identity_id, withEntity, { counted_only: true }) : null))
    .catch((e) => {
      require('./logger').warn('storefront.stock-ledger', { entity_id: entity.identity_id, err: String(e && e.message).slice(0, 160) });
      return null;
    });

  const { sch: schemaRows, fields } = await _pSchema;
  const hasSchema = schemaRows.rows.length > 0;

  // ── ITEMS ARE NOT GATED ON THE SCHEMA ─────────────────────────────────────────────────────────────────────
  // Found live 2026-08-05: Athi added a product to Gamma Exports, the app said "Product added ✓", the row was
  // written correctly and stamped USD — and the storefront showed NOTHING. Because this query sat inside
  // `if (hasSchema)`, and Gamma has no active default PUBLIC schema (it publishes a blueprint instead), items
  // were silently dropped from the public view.
  //
  // A schema describes the FIELDS used to render a form. It has no business deciding whether products are
  // visible. The publish gate is b114 `catalogue_visibility`, checked above and BEFORE anything else — so moving
  // this out exposes nothing new: a private catalogue already returned {available:false} and never reached here.
  //
  // The failure shape is the one that keeps recurring today: something succeeds, reports success, and the
  // outcome is absent. No error, no hint, and the owner has no way to tell.
  //
  // withEntity(null) = no tenant context, so the visibility-aware RLS policy still governs what comes back.
  /* ⭐ ONE READ of the face, at the top, for every reader below it: the order contract, the grouping identity,
     and the catalogue-level defaults a row may inherit. */
  const _face = await _pFaceEarly;
  const _oiEarly = orderInputOf(_face, orderInput);
  const items = (await _pItems).rows;

  /**
   * ⭐⭐ AN UNAVAILABLE PRODUCT IS NOT SHOWN TO A SHOPPER — Athi, 2026-09-01: *"if stock unavailable is set, then
   * it should not appear at all for the customer to select. It is a temp retirement. Only available stock should
   * be visible."*
   *
   * ⚠️ THE STATUS MODEL WAS BUILT AND ALMOST NOBODY HONOURED IT. `available · unavailable · redundant · retired`
   * has existed since the flag was added, with `isMatchable()` to answer this exact question — and it was called
   * from ONE place, the message matcher. The storefront listed every item whatever its status, so marking
   * something out of stock changed what the owner saw and nothing the customer did.
   *
   * ⭐ HIDDEN AND COUNTED, the same shape as `unpriced_hidden` directly above: a shopper is simply not shown a
   * product that cannot be bought, and the OWNER is told how many are not showing — otherwise "where did my
   * items go" has no answer on the screen that caused it.
   */
  /* The opt-in flag, read once for this shop rather than per row — Athi's O(1) rule applies to constants as
     much as to loops, and this is a constant for the whole page. Fails CLOSED to 'off', which is the default
     and today's behaviour, so an unreadable policy can never hide somebody's catalogue. */
  /* the policy flag, the adopted catalogues and the storefront mode were started with the wave above (2026-09-07) */
  let qtyZeroHides = false,
    stockSource = 'ledger';
  try {
    const visibilityPolicy = await _pPolicy;
    qtyZeroHides = visibilityPolicy.qty_zero_hides === 'on';
    stockSource = availability.sourceOf(visibilityPolicy);
  } catch (e) {
    log.fellBack('catalogue-view: failed — carried on without it', e);
  }
  /* ⭐⭐ ONE STOCK TRUTH (T1-INV, 2026-10-14): a shop whose stock no connector owns shows its OWN ledger's figure — the shopper used to
     see nothing although every sale moved a balance. A connector shop keeps its stamped figure. Filled BEFORE the filter below, so
     `qty_zero_hides` acts on the same number the shopper sees. Read model only — nothing is written back. */
  const ledger = stockSource === 'ledger' ? await _pLedger : null;
  if (ledger) {
    const nowIso = new Date().toISOString();
    for (const r of items) r.item_data = availability.withLedger(r.item_data, ledger[String(r.item_id)], nowIso);
  }
  let unavailable_hidden = 0,
    qty_zero_hidden = 0;
  {
    const keep = [];
    for (const r of items) {
      /* ⚠️ isOfferable, NOT isMatchable — and this line shipped wrong once. MATCHABLE deliberately INCLUDES
         `unavailable` so the message matcher can still resolve an out-of-stock tomato; gating the SHOPPER's list
         on it meant out-of-stock products went on being listed and ordered, which is the opposite of what was
         asked. Two questions, two predicates — see lib/itemstatus.js. */
      const itemData = r.item_data || {};
      /* ⭐ AND THE OPT-IN: a business that DOES keep counts may say a counted zero means "not offered"
         (policy `qty_zero_hides`). Off by default and it never stamps a status — the product returns the instant
         the count does. ⚠️ countedZero, not `!qty`: an absent feed is unknown, not empty. */
      /* ⚠️ COUNTED APART, like `unpriced_hidden` beside them. "I marked this out of stock" and "the feed says
         zero" are different problems with different fixes, and one number for both would send the owner to the
         wrong screen. */
      if (!itemstatus.isOfferable(itemData)) {
        unavailable_hidden++;
        continue;
      }
      if (qtyZeroHides && availability.countedZero(itemData)) {
        qty_zero_hidden++;
        continue;
      }
      keep.push(r);
    }
    items.length = 0;
    Array.prototype.push.apply(items, keep);
  }

  /**
   * ⭐⭐ WHAT A ROW DID NOT SAY, THE CATALOGUE ANSWERS — and a BUYER is the reader who most needs it.
   *
   * A product that inherits its unit from the catalogue stores nothing in `unit`, which is correct: the row stays
   * silent so that changing the catalogue default still reaches it. But an outward reader — a shopper, a B2B
   * buyer browsing their supplier, a network peer — is not reading a declaration, they are looking at something
   * they might order, and "₹180 per (blank)" is not a price anyone can act on.
   *
   * ⚠️ RESOLVED HERE, AFTER THE AVAILABILITY FILTER, AND NOT WHERE THE ROWS WERE READ. `items` is MUTATED IN
   * PLACE just above (length = 0, then push), so anything computed from it earlier would be a list that still
   * contained the products this filter just hid — correct-looking output built from the wrong rows.
   *
   * ⚠️ AND THIS IS THE READ MODEL, NOT THE RECORD. Nothing is written back: the stored row must keep meaning "I
   * did not say", or the inheritance is severed the first time anybody reads the catalogue.
   */
  for (const r of items) r.item_data = defaults.effective(r.item_data, _face);

  // The adopted REFERENCE catalogue — where published/adopted TEMPLATES live. This is what the B2B view was missing.
  const finishes = [];
  try {
    const adoptedResult = await _pAdo;
    /* the adoptions resolve together, not one after another */
    const resolvedAll = await Promise.all(
      adoptedResult.rows.map((row) =>
        catalogueBuild
          .resolve(row.source_key, row.commercials || {}, { entity_id: entity.identity_id })
          .catch(log.orElse('catalogue-view: failed — answered with nothing', null))
      )
    );
    for (let count = 0; count < adoptedResult.rows.length; count++) {
      const row = adoptedResult.rows[count],
        resolved = resolvedAll[count];
      if (resolved)
        finishes.push({
          source: row.source_key,
          title: resolved.title,
          collection: resolved.collection,
          items: publicItemsOf(resolved.items),
          owner_entity_id: resolved.owner_entity_id || null,
          experience: resolved.experience || {},
          formatting: resolved.formatting || {}
        });
    }
  } catch (e) {
    log.fellBack('catalogue-view: failed — carried on without it', e); /* no reference catalogue for this owner */
  }

  /**
   * ── A PRODUCT WITH NO PRICE IS NOT FOR SALE ──────────────────────────────────────────────────────────────────
   * Athi, 2026-08-06: *"it quickly adopts, no confirmation messages etc. I have added price for two items, but not
   * for others."*
   *
   * Reproduced: adopt six finishes, price two, and the storefront listed all SIX. The four unpriced ones showed a
   * dash, and an order on any of them was refused at confirm with "Price is not set". So the shop advertised four
   * products it could not sell, and neither the shopper nor the owner was told.
   *
   * The same failure shape as the rest of this week: it looks finished and is not.
   *
   * ⚠️ ONLY WHEN THE SHOP SHOWS PRICES. An enquiry or form catalogue (pipeline `payload`) has no prices by design,
   * and hiding its items would empty the shop. The rule is "monetary shop, unpriced line" — not "no price".
   *
   * Hidden, never deleted: the adoption is intact and the moment a price is set the item returns. The count travels
   * in the payload so the OWNER can be told what is not showing; a shopper is simply not shown a dead product.
   */
  let unpriced_hidden = 0;
  if (_oiEarly.showsPrice !== false && (_oiEarly.pipeline || 'commerce') !== 'payload') {
    unpriced_hidden = hideUnsellable(finishes);
  }

  if (!hasSchema && !finishes.length) return { available: false };

  let storefront_access = 'browse',
    upi_id = null,
    entityFlags = {},
    country = null;
  try {
    const flagsResult = await _pSf;
    if (flagsResult.rows[0] && flagsResult.rows[0].storefront_access) storefront_access = flagsResult.rows[0].storefront_access;
    /* ⭐ THE UPI ID (payment loop, level 1): the profile map's copy of it rides the same identities row — no extra trip; a
       storefront shows a QR on "Order placed" only when the store has one on record. Only the id travels, nothing else. */
    try {
      const policyFlags = (flagsResult.rows[0] && flagsResult.rows[0].policy_flags) || {};
      entityFlags = policyFlags;
      upi_id = require('./profile').upiOf(policyFlags); /* ⭐ one definition of a valid payee address — see lib/profile.isUpiId */
    } catch (e) {
      log.fellBack('catalogue-view: the helper failed — carried on without it', e);
    }
    /* CX4 (S1/S2): the shop's COUNTRY rides the same row (no extra trip). Its pack decides: UPI is India's payment mode (pack.chart.paymentModes.upi) —
       a shop whose pack has none sends no upi_id, so the storefront shows no UPI block; the tax-id word (GSTIN · ABN · TRN) is the pack's own. */
    country = flagsResult.rows[0] && flagsResult.rows[0].country ? String(flagsResult.rows[0].country).toUpperCase() : null;
    const countryPack = country ? require('./regulation').packFor(country) : null;
    if (!(countryPack && countryPack.chart && countryPack.chart.paymentModes && countryPack.chart.paymentModes.upi))
      upi_id = null; /* N2: no country, no pack, or a pack without UPI - no UPI id travels */
  } catch (e) {
    dropCostRegardless(items, e);
  }

  /**
   * ⭐⭐⭐ [REV-04] THE COST STRIP, MOVED HERE — BEFORE lines[] IS BUILT, NOT AFTER (external code review,
   * 2026-09-25, §4: "cost price reaches the anonymous storefront"). catalogueRead.lines()'s ownedLine() copies
   * every key of item_data — cost included — into line.fields, by value, at the moment it runs. The exposure
   * strip further down in this function (still there, on `items` itself — this is additive, not a
   * replacement) runs 90+ lines later: it clears item_data.cost on the ORIGINAL item, but allLines' own copy
   * had already been taken, cost and all, and nothing about stripping `items` afterward reaches a copy that
   * was made before the strip ran. Proved against the real modules, in the real order, before this fix:
   *   items[0].item_data.cost = undefined   (the later strip worked, on `items`)
   *   lines[0].fields.cost    = {"value":380,...}   (allLines never heard about it)
   * Running the SAME exposureOf()/apply() pair here, before `items` is ever handed to catalogueRead.lines(),
   * means a line's `fields` can never hold a key the item itself is not allowed to show — there is no copy
   * left to leak from. [[feedback-search-before-you-build]]
   */
  try {
    const exposure = require('./exposure');
    for (const it of items) exposure.apply(it, exposure.exposureOf(entityFlags, it.item_data));
  } catch (e) {
    dropCostRegardless(items, e);
  }

  // Resolved once, above, for the unpriced rule. Reading the face twice would be a query for nothing — and Athi's
  // O(1) rule applies to constants as much as to loops.
  const earlyOffers = _oiEarly;

  // THE ONE READ — owned rows and adopted rows, together, with provenance. `finishes` above is the same content
  // in its display shape; this is the same content in its CATALOGUE shape, so the four capabilities (template,
  // import, variants, export) can stop reading one table and start reading the catalogue.
  let allLines = [];
  try {
    if (catalogueRead) {
      const srcs = finishes.map((item) => ({ source_key: item.source, title: item.title, owner_entity_id: item.owner_entity_id, items: item.items }));

      // THE POINTER, resolved in ONE batch.
      //
      // Athi: "we always refer the container which holds the image — if the version changes, that will be directly
      // reflecting. But in the chit we hold the image reference." container.js already said exactly that; nothing
      // read it, so the catalogue served `catalogue_source.items` — a stored snapshot — and moving the pointer
      // changed nothing anyone could see.
      //
      // resolveMany, not resolveContainer per item: the latter is two queries each, so a 300-line catalogue would
      // be 600 round trips on a public, unauthenticated endpoint.
      let containers = {};
      if (container && container.resolveMany) {
        const ids = [];
        for (const s of srcs) {
          for (const it of s.items || []) {
            if (it && it.name) ids.push(container.itemContainerId(s.source_key, it.name));
          }
        }
        containers = await container.resolveMany(ids);
      }

      allLines = catalogueRead.lines({
        owned: items,
        sources: srcs,
        me: entity.identity_id,
        containers,
        containerIdFor: container ? container.itemContainerId : null
      }).map((line) => (catalogueRead.publicLine ? catalogueRead.publicLine(line, require('./cost').dropCostKeys) : line)); /* P2WAVE-SEC EL-catalogue-01#L100: cost keys off every referenced line (catalogue-read publicLine) */
    }
  } catch (e) {
    log.fellBack('catalogue-view: failed — answered with none', e);
    allLines = [];
  }

  // Which lines belong to which product. The declaration lives on the same face as order_input.
  let groups = [];
  try {
    if (!identity) throw new Error('identity not injected');
    const ident = identity.resolve(_face); /* read once at the top — see getFace */
    if (ident.variants) {
      // ⚠️ LINES WITHIN A PRODUCT GO IN THE ORDER THEY WERE LISTED, not newest-first.
      //
      // The items query is `created_at DESC`, which is right for a product LIST — newest first — and wrong for the
      // sizes of one product. A sheet listing 1L, 4L, 10L came back to the shopper as 10L, 4L, 1L. `identity.group`
      // preserves whatever order it is given; the order it was being given came from the storage clock, which is
      // the jsonb column-order bug wearing a different hat.
      //
      // Groups still appear newest-product-first (the list order a merchant expects); only the lines inside one are
      // put back into the order they entered the catalogue, which for an import is the order of their file.
      const list = items.slice().sort((first, second) => new Date(first.created_at) - new Date(second.created_at));
      groups = identity
        .group(
          list.map((item) => Object.assign({ _item_id: item.item_id, _at: new Date(item.created_at).getTime() }, item.item_data)),
          ident
        )
        .map((g) => ({
          group: g.group,
          label: g.label,
          options: g.options,
          _newest: Math.max(...g.lines.map((l) => l.item._at || 0)),
          lines: g.lines.map((l) => ({ item_id: l.item._item_id, identity: l.identity, variant: l.variant }))
        }));
      // Grouping from the ASC copy puts the LINES right; it also puts the GROUPS oldest-first, which is not the
      // order a product list is read in. Restore newest-product-first by the newest line each group holds, so the
      // two orders are decided independently instead of one being a side effect of the other.
      groups.sort((first, second) => second._newest - first._newest);
      groups.forEach((item) => {
        delete item._newest;
      });
    }
  } catch (e) {
    log.fellBack(
      'catalogue-view: failed — carried on without it',
      e
    ); /* no face, or no identity declared — the catalogue is a flat list, as it has always been */
  }

  /**
   * ── ⭐⭐ THE OFFERS TRAVEL WITH THE CATALOGUE ─────────────────────────────────────────────────────────────────
   *
   * Athi, 2026-09-02: *"discount and offers need to be expressed i guess, otherwise people may not know"*, and
   * *"in b2b, that is the way, the products are being pushed."*
   *
   * ⚠️⚠️ THIS READ HAS NEVER SENT THEM, so a discount was invisible to every buyer. `CBOffers.evaluate` runs on a
   * CART, in the signed-in app — the storefront, the B2B supplier view and a network peer were never given the
   * offers at all, and so could not have shown one if they had wanted to. A seller whose method of pushing
   * product IS the discount had that method switched off.
   *
   * ⭐ ONE READ, THREE SURFACES. buildPublicView already serves all three, so carrying offers here lights up the
   * storefront, the supplier view and the peer view together — the same reason the line read lives here.
   *
   * ⚠️ ONLY WHAT CAN BE HONESTLY ADVERTISED TO THIS VIEWER. An offer scoped to a customer_group cannot be
   * promised to an anonymous shopper — it would appear on the row and be declined at checkout, which is a broken
   * commitment rather than a missed one. Athi, 2026-09-03: *"we cannot establish relationship per entity… as long
   * as the offer is given, it has to be visible everywhere"* — so a group-scoped offer is simply not public, and
   * the extra a seller chooses to give one customer stays a business act rather than a published rule.
   *
   * ⚠️ LIVE ONLY. A draft offer is one you are still writing; a retired one was withdrawn. Neither is a promise.
   */
  /* ⚠️ THREE INDEPENDENT READS, ONE ROUND TRIP EACH ACROSS THE PACIFIC (sfo ↔ Mumbai ≈ 1.2 s a trip). Offers, the tax
     shelf and the categories were awaited one after another — ~3.6 s of a ~9 s storefront open (2026-09-05, 30 products,
     and the same for 2). They do not depend on each other, so they go together. The region is still the real fix. */
  const taxShelf = require('./tax-shelf'),
    taxSlab = require('./tax-slab'),
    customerGroups = require('./customer-groups');
  /* ⭐ PRESENCE, MEASURED (Athi, 2026-09-06: "if the connector is not responding, can we set the shop as away so the customer does not think
     the outcome is immediate?"). The owner's Open/Closed/Away stays THEIR word; this is the kit's last heartbeat, read in the same
     parallel batch (no extra trip). The storefront turns it into one sentence when the books have been silent for 20 minutes. */
  const [offersAll, shelf, categoryRows, presence, viewerGroups, networkOffers] = await Promise.all([
    liveOffers({ entity_id: entity.identity_id, withEntity, all: true }),
    taxShelf
      .readShelf(entity.identity_id, {
        withEntity,
        query,
        regionLayer: require('./regional').regionLayer,
        getFace: (eid) => getFace({ entity_id: eid, withEntity })
      })
      .catch(log.orElse('catalogue-view: the read failed — answered with nothing', null)),
    withEntity(entity.identity_id, (db) =>
      db.query(
        `SELECT d.definition_id, d.name, v.rules FROM definition d
         LEFT JOIN definition_version v ON v.definition_id = d.definition_id AND v.version = d.current_version
        WHERE d.entity_id = $1 AND d.kind = 'category' AND d.status = 'live' ORDER BY d.name`,
        [entity.identity_id]
      )
    ).catch(log.orElse('catalogue-view: the read failed — answered with none', { rows: [] })),
    boundRead(query, entity.identity_id,
      `SELECT MAX(last_seen) AS last_seen, COUNT(*)::int AS n FROM identities WHERE parent_entity_id = $1 AND identity_type = 'actor' AND connector_type IS NOT NULL AND break_status = 'active'`,
      [entity.identity_id]
    )
      .then((reply) => reply.rows[0] || null)
      .catch(
        log.orElse('catalogue-view: the read failed — answered with nothing', null)
      ) /* ⚠️ a double comma here once made an EMPTY SLOT — the groups landed in a 6th position nobody read (2026-09-06, found by [OFF-03]) */,
    customerGroups.groupsOf({ seller_id: entity.identity_id, viewer_id: viewer_id || null, withEntity }),
    /* ⭐⭐ THE NETWORK'S OFFERS, ON A MEMBER STORE'S STOREFRONT (2026-09-17). The counter already honoured what the brand released
       and the store took; the storefront showed the same products without them. Same reader (lib/network-offers), the store's
       own choices from the flags this read already holds; each adopted item gets the line_id the offers are aimed at. */
    require('./network-offers')
      .forFinishes(entity.identity_id, finishes, { choices: (entityFlags && entityFlags.network_choices) || {} })
      .catch(log.orElse("storefront: the brand networks' offers were not read — shown with the store's own offers only", []))
  ]);
  /* ⭐ only what can be honestly advertised to THIS viewer (customer-groups.offersFor): public offers for everyone, customer-only ones for the customers the seller named */
  const offers = customerGroups.offersFor(offersAll, viewerGroups).concat(networkOffers || []);
  /* ⭐ THE TAX A CUSTOMER WILL PAY, per item (Athi, 2026-09-04: "it is not showing the tax to be applied") — same shelf and
     resolver as the order path, so the basket's GST equals the invoice's. No shelf → no tax field, nothing else changes. */
  let taxOf = () => null;
  if (shelf)
    taxOf = (item_data) => {
      try {
        const r = taxSlab.resolve({ item_data, face: shelf.face, slabs: shelf.slabs, categories: shelf.categories, asOf: require('./shop-clock').today(shelf.zone) }); /* M3: the shop's day */
        return shownTax(r, require('./tax-lines').shopSchemeOf(shelf));
      } catch (e) {
        log.fellBack('catalogue-view taxOf: failed — answered with nothing', e);
        return null;
      }
    };
  /* the live CATEGORIES, for the crumb a customer sees above a product (name + parent walk) */
  const categories = categoriesOfRows(categoryRows.rows);

  /* each item carries the tax it resolves to (rate · cess · name); nothing else about the item changes */
  try {
    for (const it of items) {
      const taxInfo = taxOf(it.item_data || {});
      if (taxInfo) it.tax = taxInfo;
    }
  } catch (e) {
    log.fellBack('catalogue-view: failed — carried on without it', e);
  }
  /* ⭐ WHAT A CUSTOMER MAY SEE, per item (lib/exposure.js): the business's defaults, the item's own switches — applied HERE, the one
     projection every surface reads, so the storefront, the Suppliers screen and the API obey without knowing the rule.
     ⚠️ [REV-04] KEPT DELIBERATELY, EVEN THOUGH allLines' OWN copy is now stripped earlier (see the comment there) —
     `items` itself still carries taxOf()'s output (it.tax, set two lines above) and anything else appended to it
     between here and the earlier strip, so this stays as the guard for THIS array. apply() is idempotent; running
     it twice on an already-stripped item changes nothing. */
  try {
    const exposure = require('./exposure');
    for (const it of items) exposure.apply(it, exposure.exposureOf(entityFlags, it.item_data));
  } catch (e) {
    dropCostRegardless(items, e);
  }
  return {
    available: true,
    visibility,
    categories,
    shop: {
      bridge_id: entity.bridge_id,
      display_name: entity.display_name,
      currency_code: entity.currency_code,
      /* CART-REG1 (T1-ORD): a shop nobody gave money says so in the ONE sentence (country-setup.MONEY_UNSTATED, code NO_MONEY — the till snapshot's
         shape); the cart prints bare amounts beside it, never INR by name. docs/FIELDS.md */
      money_why: entity.currency_code ? null : { code: 'NO_MONEY', why: require('./country-setup').MONEY_UNSTATED },
      gstn: entity.gstn,
      is_verified: entity.is_verified,
      logo_url: entity.logo_url,
      address: entity.address,
      business_status: entity.business_status || 'open',
      storefront_access,
      upi_id,
      /* CX4 (S1): the shop's country (identities.country) and its pack's word for the tax id beside `gstn` (the generic registration column) — docs/FIELDS.md */
      country,
      tax_id_word: require('./profile').taxIdWordOf(country || ''),
      /**
       * ⭐⭐ WHAT EACH UNIT ALLOWS, so the cart can obey it without a second call. Per unit:
       * { decimals, tol, min_qty } — may this be halved, how far above a whole number still counts as that
       * whole number, and the quantity from which that applies.
       * ⚠️ IT TRAVELS WITH THE CATALOGUE ON PURPOSE. A buyer browsing a supplier's catalogue must obey the
       * SELLER's rules, not their own — the same reason the seller's trade rides on a chit rather than being
       * looked up (a receiver cannot read a supplier's profile, and correctly so).
       * ⚠️ Absent means undeclared, not 'no decimals': the cart falls back to the unit's kind.
       */
      unit_rules: (entityFlags && entityFlags.unit_rules) || {},
      /* ⭐ WX-O2C (2026-10-13): whether the shelf's prices INCLUDE tax (lib/policy price_includes_tax, the shop's default 'yes') — the cart's money
         block splits the tax OUT of the price instead of adding it on top, the same answer tax-lines.invoiceFor gives when the order is priced.
         Found on the real stack: a ₹209 basket showed "GST ₹10.45 · Total incl. tax ₹219.45" while the server priced the order at ₹209. */
      price_includes_tax: require('./policy').flagOf(entityFlags, 'price_includes_tax', country) !== 'no',
      /* S2 — the showcase template the shop chose (policy_flags; already read above — no extra trip); null = the page as before */
      showcase: {
        template: (entityFlags && entityFlags.showcase_template) || null,
        sections: entityFlags && Array.isArray(entityFlags.showcase_sections) ? entityFlags.showcase_sections : []
      },
      /* the reader's standing with this seller (customer-groups): the cart's engine needs it to honour a customer-only offer's condition; [] for a stranger */
      viewer_groups: viewerGroups,
      /* the books' presence: { last_seen, silent_minutes } when a connector exists, else null — the storefront's 'away' sentence reads silent_minutes */
      connector:
        presence && presence.n > 0
          ? {
              last_seen: presence.last_seen,
              silent_minutes: presence.last_seen ? Math.round((Date.now() - new Date(presence.last_seen).getTime()) / 60000) : null
            }
          : null,
      // the DECLARED contract: what this catalogue receives, and which pipeline a submission runs through
      order_input: {
        preset: earlyOffers.preset,
        pipeline: earlyOffers.pipeline,
        showsPrice: earlyOffers.showsPrice,
        negotiable: earlyOffers.negotiable,
        schema: earlyOffers.schema,
        documents: earlyOffers.documents
      },
      order_method: earlyOffers.preset
    },
    schema: hasSchema ? schemaRows.rows[0] : null,
    fields,
    /* ⭐ The live offers, so a ROW can say what it promises before anything is in a basket. See
       CBOffers.forLine / promise on the client — the terms travel, the arithmetic stays where the cart is. */
    offers,
    items,
    // ── THE ONE READ ─────────────────────────────────────────────────────────────────────────────────────────
    // Athi: "all the paths come to the same source. Here it is the catalogue. It cannot be two different items."
    //
    // `items` and `finishes` stay exactly as they were — every existing caller keeps working, and the storefront
    // still renders its two sections. `lines` is the SAME catalogue read once: owned rows and adopted rows in one
    // list, each carrying where it came from, who owns it, and which of its FIELDS the reader may change.
    //
    // Two stores, one read. Merging the tables would give every retailer a private copy of a shared source, which
    // is the one thing the blueprint exists not to do.
    lines: allLines,
    // How many adopted lines are hidden because they carry no price. For the OWNER, never for the shopper.
    unpriced_hidden,
    /* ⚠️ Named apart from unpriced_hidden: "no price yet" and "out of stock" are different problems
       with different fixes, and one number would tell the owner neither. */
    unavailable_hidden,
    /* Counted apart from unavailable_hidden: "I marked this out of stock" and "the feed says zero" are
       different problems with different fixes. Only ever non-zero when the owner turned qty_zero_hides on. */
    qty_zero_hidden,
    catalogue_summary: catalogueRead ? catalogueRead.summary(allLines) : null,
    // VARIANTS — one product, several purchasable lines.
    //
    // Additive by design: `items` is unchanged, so every existing caller keeps working and the ORDER PATH is
    // untouched — an order is still placed against a line, which is what every one of the 7 presets expects.
    // `groups` only says which lines belong together and what distinguishes them, referencing lines by item_id
    // rather than repeating them. A storefront that ignores it renders exactly what it renders today.
    //
    // Empty when the owner has not declared a group field, which is most of them.
    groups,
    finishes,
    _oi: earlyOffers // routes may need the resolved declaration itself; not serialised by callers
  };
}

/** Back-compatible: the contract alone, for callers that do not need the whole face. */
async function getOrderInput({ entity_id, withEntity, orderInput }) {
  return orderInputOf(await getFace({ entity_id, withEntity }), orderInput);
}

module.exports = { hideUnsellable, isClosed, gateOfRow, offersOfRows, categoriesOfRows, offerFromRow, liveOffers, buildPublicView, getFace, orderInputOf, getOrderInput, catalogueVisibility, publicItemsOf };
