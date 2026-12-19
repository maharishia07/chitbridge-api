// OWNS      the seller's live offers applied to a set of lines: the one function every path calls (storefront order and the send path), customer-only offers included
// FLOW      applyLiveOffers(entity, items, total, { withEntity, viewer }) ──▶ catalogue-view liveOffers ──▶ lib/offers-engine per line ──▶ { items, total, applied }
/**
 * offers-live.js — THE SELLER'S LIVE OFFERS, APPLIED TO A SET OF LINES — the one function every path calls.
 * CALLED BY routes/chits.js (sendOffers), routes/catalogue.js (storefront order)
 * CARD      07-offers-pricing-and-combos/offers-engine-public-service
 *
 * The owner, 2026-09-05: "how does it become a chit when it comes through WhatsApp? check there also — either the offer and tax
 * etc applied correctly." The storefront order path applied the live offers (routes/catalogue.js applyLiveOffers); the send
 * path (/chits/send — Compose, Record a sale, the WhatsApp capture) decorated the TAX and never the offers. This module is
 * that function, moved out of the route so the send path can call the same one: the seller's live offers (catalogue-view
 * liveOffers), the same engine (lib/offers-engine, vendored from app/offers.js), the same per-line result the storefront
 * gets — `offer { label, off }` on the line, `total` lowered, `price` kept (a chit is evidence).
 *
 *   applyLiveOffers(entity, items, total, { withEntity, viewer }) → { items, total, applied }   (viewer = the BUYER's identity_id, for customer-only offers)
 *     entity: the SELLER's identities row ({ identity_id, currency_code }); items: chit lines ({ item_id, sku, d?, price,
 *     quantity, total, kind }); lines that already carry `offer` or `discount` are left alone (a client that applied its own).
 */
'use strict';
const money = require('./money');
const log = require('./logger');
/**
 * shopZoneFor(offers, entityId, withEntity) → the shop's IANA zone for an offer window (CAT-247), else null (the engine then says UTC).
 * Read ONLY when some offer has a window (one trip for those shops, none for the rest); the same reader the follow-ups use
 * (crm-followups.zoneOfShop: timezone, else country) and the same country-to-zone map the books use (books-hooks.zoneOf).
 * Exported so every caller of CBOffers.evaluate / promise passes the SAME ctx.timezone.
 */
async function shopZoneFor(offers, entityId, withEntity) {
  if (!entityId || !(offers || []).some((offer) => offer && (offer.valid_from || offer.valid_to))) return null;
  try {
    const stated = await withEntity(entityId, (db) => require('./crm-followups').zoneOfShop(db, entityId));
    return stated ? require('./books-hooks').zoneOf(stated) : null;
  } catch (e) {
    log.fellBack("offers-live shopZoneFor: the shop's zone was not read - the offer window is judged on the UTC day", e);
    return null;
  }
}
/** the context a promise sentence is worded in: the moment, the SHOP's zone (CAT-247), its money and the viewer's groups; amounts print bare */
function promiseCtx(entity, groups, timezone) {
  return { now: new Date(), timezone, currency: entity.currency_code || null, customer_groups: groups, money: (amount) => String(amount) };
}
/**
 * the lines adopted from ANOTHER owner (a network's products), as { netKey: index -> the key the storefront and the offers use, fins: what the network's offers are asked for }.
 * A line of the shop's own, or one that is no governed finish, is not in either.
 */
function networkFinishes(items, shopId) {
  const netKey = {};
  const fins = [];
  items.forEach((item, index) => {
    const owner = item && item.kind === 'finish' && item.governed && item.governed.owner_entity_id;
    if (!owner || String(owner) === String(shopId)) return;
    const d = item.d || {};
    const nl = require('./network-offers');
    netKey[index] = nl.lineKey(item.source, { sku: d.sku, name: item.finish || item.name });
    fins.push({ source: item.source, owner_entity_id: owner, items: [{ name: item.finish || item.name, sku: d.sku || null }] });
  });
  return { netKey, fins };
}
/** [REVIEWS3 GF-cat-01 M5 / EL M5] the line loop mutates items in place; a later throw must not leave discounted lines beside the pre-offer total, so a copy of each line is kept (null when items is no list) */
function snapshotLines(items) {
  return Array.isArray(items) ? items.map((it) => (it && typeof it === 'object' ? { ...it } : it)) : null;
}
/** the failure step of applyLiveOffers: say it, then put every line back as it was (keys the loop added are removed) */
function restoreLines(items, before, failure) {
  log.fellBack('offers-live applyLiveOffers: failed — the order is priced without offers', failure);
  if (!before) return;
  before.forEach((orig, i) => {
    const it = items[i];
    if (!it || typeof it !== 'object' || !orig || typeof orig !== 'object') return;
    for (const k of Object.keys(it)) if (!(k in orig)) delete it[k];
    Object.assign(it, orig);
  });
}
/** the seller's live offers applied to a set of lines → { items, total, applied[] }; a failure prices the lines without offers (the segment is read only when an offer is aimed at a group) */
async function applyLiveOffers(entity, items, total, deps) {
  const before = snapshotLines(items);
  try {
    const withEntity = (deps && deps.withEntity) || require('../db').withEntity;
    const catalogueView = require('./catalogue-view');
    const eng = require('./offers-engine').CBOffers;
    if (!entity || !entity.identity_id) return { items, total, applied: [] };
    /* the buyer's standing with the seller (deps.viewer = their identity_id) — read beside the offers, one batch; a counter sale or a capture has no viewer */
    const cg = require('./customer-groups');
    const allOffers = await catalogueView.liveOffers({ entity_id: entity.identity_id, withEntity, all: true });
    const groups = await cg.groupsFor(allOffers, { seller_id: entity.identity_id, viewer_id: (deps && deps.viewer) || null, withEntity }); /* the segment is read only when an offer is aimed at a group (CRM-34 send time) */
    const offers = cg.offersFor(allOffers, groups);
    /**
     * ⭐⭐ AND THE NETWORK'S, ON THE NETWORK'S PRODUCTS (2026-09-17). A member store's storefront now shows the offers its brand
     * released and the store took (catalogue-view → network-offers.forFinishes); the order must charge the same. Only lines
     * adopted from ANOTHER owner ask, keyed exactly as the storefront keyed them, so the promise and the invoice agree.
     */
    const { netKey, fins } = networkFinishes(items, entity.identity_id);
    if (fins.length) {
      const net = await require('./network-offers')
        .forFinishes(entity.identity_id, fins)
        .catch(log.orElse("live offers: the brand networks' offers were not read — the order is priced with the store's own offers only", []));
      offers.push(...net);
    }
    if (!offers.length || !eng || !eng.evaluate || !eng.perLine) return { items, total, applied: [] };
    const lines = [];
    items.forEach((item, index) => {
      if (!item || item.kind === 'payload' || !Number.isFinite(Number(item.price)) || !(Number(item.quantity) > 0)) return;
      if (item.offer || (item.discount != null && Number(item.discount) > 0)) return; /* already carries one — never twice */
      const d = item.d || item.item_data || {};
      /* a network line has no item id of its own — it carries the key the storefront and the offers use, and its category NAME */
      const cats = eng.lineCategories({ categories: d.categories, category: netKey[index] ? d.category : null }); /* CBOffers.lineCategories is the ONE reader (engines #131): it drops blanks and repeats; an own line stays on categories[] alone (its single `category` is not added), a network line adds its name */
      lines.push({
        key: String(index),
        item_id: netKey[index] || item.item_id || (item.ref && item.ref.item_id) || null,
        sku: item.sku || d.sku || d.code || (item.ref && item.ref.code) || null,
        excluded: Array.isArray(d.offers_excluded) ? d.offers_excluded.map(String) : [],
        categories: cats,
        qty: Number(item.quantity),
        unitPrice: Number(item.price)
      });
    });
    if (!lines.length) return { items, total, applied: [] };
    const timezone = await shopZoneFor(offers, entity.identity_id, withEntity); /* CAT-247: a date-only window runs on the SHOP's calendar day */
    const ev = eng.evaluate({ lines, offers, ctx: { now: new Date(), timezone, currency: entity.currency_code || null, customer_groups: groups } });
    const per = eng.perLine(ev, lines) || {};
    let newTotal = 0;
    const applied = [];
    items.forEach((item, index) => {
      const p = per[String(index)];
      if (p && p.off > 0) {
        const base = Number.isFinite(Number(item.total)) ? Number(item.total) : Number(item.price) * Number(item.quantity);
        /* the PROMISE text the cart's badge printed ("10% off") rides the line beside the offer's name ("Flat 10%") — the order page says the same words as the cart ([PAR-03]) */
        var promise = null;
        try {
          var src = offers.find(function (entry) {
            return String(entry.id) === String(p.offer_id);
          });
          promise =
            src && eng.promise
              ? eng.promise(src, promiseCtx(entity, groups, timezone))
              : null;
        } catch (e) {
          log.fellBack('offers-live applyLiveOffers: failed — answered with nothing', e);
          promise = null;
        }
        /* ⭐ ALL THE OFFERS ON THE LINE (2026-09-06, a customer-only 10% on top of a Flat 10%): perLine SUMS the amounts but keeps the LAST
           label, so the order page said "Tier1 10% −₹40" where the cart said two rows. `parts` carries each offer with its own amount and
           promise; label/promise join them for a single-badge reader. */
        var parts = (ev.adjustments || [])
          .filter(function (entry) {
            return entry.scope === 'line' && String(entry.target) === String(index) && Math.abs(Number(entry.amount) || 0) > 0;
          })
          .map(function (entry) {
            var nestedSrc = offers.find(function (element) {
              return String(element.id) === String(entry.offer_id);
            });
            var pr = null;
            try {
              pr =
                nestedSrc && eng.promise
                  ? eng.promise(nestedSrc, promiseCtx(entity, groups, timezone))
                  : null;
            } catch (e) {
              log.fellBack('offers-live applyLiveOffers: failed — carried on without it', e);
            }
            return {
              offer_id: entry.offer_id || null,
              label: entry.label || (nestedSrc && nestedSrc.label) || 'offer',
              off: money.round2(Math.abs(Number(entry.amount) || 0)),
              promise: pr || undefined,
              scope: 'line'
            };
          });
        if (parts.length > 1) {
          item.offer = {
            offer_id: parts[0].offer_id,
            label: parts
              .map(function (x) {
                return x.label;
              })
              .join(' + '),
            off: money.round2(p.off),
            promise: parts
              .map(function (x) {
                return x.promise || x.label;
              })
              .join(' + '),
            parts: parts
          };
        } else item.offer = { offer_id: p.offer_id || null, label: p.label || 'offer', off: money.round2(p.off), promise: promise || undefined };
        item.discount = money.round2(p.off);
        item.total = money.round2(base - p.off);
        applied.push({ scope: 'line', label: item.offer.label, amount: item.offer.off, item_id: item.item_id || null });
      }
      if (Number.isFinite(Number(item.total))) newTotal += Number(item.total);
    });
    /* ⭐ CART-SCOPE OFFERS LAND ON THE LINES (Athi, 2026-09-06: "the discount showcased in the cart, but not applied when the order placed").
       A "10% off the basket" used to lower only the returned total — the chit's lines never carried it, so the order page, the invoice and
       the Tally voucher all said the pre-offer money. Now each cart-scope adjustment is prorated across the priced lines by their net (the
       rule the live cart already uses for tax), recorded on each line as a part with scope 'cart' (`offer.line_off` keeps the line-only
       share for the row's price), and listed once in `applied` — the summary keeps that as the record. */
    /* ⭐ THE ENGINE ALLOCATED THE BASKET OFFERS (decision 1, 2026-09-06: industry standard — percent on percent; a basket offer on the subtotal
       after line offers, split by running net). `ev.cart_shares[key]` is each line's share per basket offer; `ev.line_net[key]` its worth after
       everything. The line records every part; `line_off` keeps the row's own share (decision 3: the row shows line offers only). */
    const cartAdj = (ev.adjustments || []).filter((item) => item.scope !== 'line' && item.scope !== 'note' && Math.abs(Number(item.amount) || 0) > 0);
    if (cartAdj.length) {
      items.forEach((item, index) => {
        const shares = (ev.cart_shares && ev.cart_shares[String(index)]) || [];
        if (!shares.length) return;
        const cur = item.offer || null;
        const parts =
          cur && Array.isArray(cur.parts)
            ? cur.parts.slice()
            : cur
              ? [{ offer_id: cur.offer_id || null, label: cur.label, off: Number(cur.off) || 0, promise: cur.promise, scope: 'line' }]
              : [];
        shares.forEach((entry) => {
          var src = offers.find(function (element) {
            return String(element.id) === String(entry.offer_id);
          });
          var pr = null;
          try {
            pr =
              src && eng.promise
                ? eng.promise(src, promiseCtx(entity, groups, timezone))
                : null;
          } catch (e) {
            log.fellBack('offers-live applyLiveOffers: failed — carried on without it', e);
          }
          parts.push({
            offer_id: entry.offer_id || null,
            label: entry.label || 'offer',
            off: money.round2(Math.abs(Number(entry.amount) || 0)),
            scope: 'cart',
            promise: pr || undefined
          });
        });
        const sum = money.round2(parts.reduce((amount, entry) => amount + (Number(entry.off) || 0), 0)),
          lineOff = money.round2(parts.filter((entry) => entry.scope !== 'cart').reduce((amount, entry) => amount + (Number(entry.off) || 0), 0));
        item.offer = {
          offer_id: parts[0].offer_id,
          label: parts.map((entry) => entry.label).join(' + '),
          off: sum,
          line_off: lineOff,
          promise: parts.map((entry) => entry.promise || entry.label).join(' + '),
          parts
        };
        item.discount = sum;
        item.total = money.round2(Number(item.price) * Number(item.quantity) - sum);
      });
      cartAdj.forEach((item) =>
        applied.push({
          scope: item.scope || 'cart',
          label: item.label || item.kind,
          amount: money.round2(Math.abs(Number(item.amount) || 0)),
          offer_id: item.offer_id || null,
          prorated: true
        })
      );
      newTotal = 0;
      items.forEach((item) => {
        if (Number.isFinite(Number(item.total))) newTotal += Number(item.total);
      });
    }
    return { items, total: money.round2(Math.max(0, newTotal)), applied };
  } catch (e) {
    restoreLines(items, before, e);
    return { items, total, applied: [] };
  }
}
/**
 * ⭐⭐⭐ [REV-02] "a bill the customer has paid is re-priced at today's offers when it syncs." `applyLiveOffers`
 * already leaves a line alone once it carries `.offer` — the gap was a line with NONE, which a later, unrelated
 * offer attaches itself to as if it had never been priced. `business_json.billed_at` is the tell: only
 * till.html/till.js ever set it (a real, already-printed counter bill or credit note), so its caller — a chit's
 * send route — checks THIS before deciding whether to call applyLiveOffers at all, not per line. Pulled out here,
 * beside the function it gates, so the rule has one name and one test instead of living as an inline `!!` at the
 * call site.
 */
function alreadyBilled(business_json) {
  return !!(business_json && business_json.billed_at);
}
/**
 * ⭐ [R58, walk 24 Oct] THE SHOP'S SALES OFFERS NEVER TOUCH A DOCUMENT IT DID NOT SELL ON. A goods receipt (a supplier's
 * bill recorded at the counter's Receive, sent to self) makes the shop the BUYER: the supplier's figures stand, and the
 * shop's own "₹300 → ₹30 back" cut a ₹2,940 bill to ₹2,910. A despatch note re-states goods an order already priced.
 * The same tests lib/stock-from-chit.js movementsFor uses to tell a purchase and a despatch from a sale.
 */
function isSalesDocument(purpose, business_json) {
  const doc = business_json && business_json.doc;
  return !(['receipt', 'delivery_note'].includes(String(purpose || '')) || doc === 'receipt' || doc === 'despatch');
}
module.exports = { applyLiveOffers, shopZoneFor, alreadyBilled, isSalesDocument };
