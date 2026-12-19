/* ADOPTED from chitbridge-engines v1.99.0 · pricing · sha256 b62ddd59cb029b216873d34e5f8ca88771fd8fc9bb2042818156c72c19f84e2b — DO NOT EDIT HERE. Change it in chitbridge-engines, release a version, then run tools/adopt.cjs. */
/* chitbridge-engines · pricing. Edited ONLY in chitbridge-engines/src/pricing.js; every platform adopts a released version of it. */
/*
 * OWNS      the pricing structure a product cites (fixed, tiered, range) and the unit price it yields at a quantity; it prices, it never charges.
 * CALLED BY the api (lib/services priceLine, lib/pricing-engine, routes/catalogue) and the web (cart, cap-definitions), each from the twin that adopts this tag; offers.js runs after it.
 * FLOW      product (item_data + its travelling pricing copy) + quantity + list price (+ currency) ──▶ unitPrice ──▶ { amount, kind, tier, why, violation } ──▶ offers ──▶ tax
 * CARD      07-offers-pricing-and-combos/pricing-structure-price-lists
 */
/* app/pricing.js — THE PRICING STRUCTURE A PRODUCT CITES, AND THE UNIT PRICE IT YIELDS AT A QUANTITY.
 *   (classic script, shared global scope · ONE file for every host, adopted from chitbridge-engines since v1.3.0)
 *
 * The owner, 2026-09-05: *"in catalogue setup I have fixed and tier pricing. how do I invoke the same in the catalogue
 * while setting up the price?"* — until today the structures were a REGISTER (Catalogue setup › Pricing) and the
 * product carried one scalar; nothing could cite a structure and nothing evaluated one.
 *
 * ── THE MODEL IS ODOO'S PRICELIST, REDUCED ─────────────────────────────────────────────────────
 * A pricing structure is a definition (kind 'pricing') with a sub-kind:
 *   fixed   — one declared amount (overrides the list price when set; else the list price IS the fixed price)
 *   tiered  — price breaks: from quantity q, each unit costs p. Below the first break the list price applies.
 *             A tier RE-PRICES the line; it is not a discount (that is an offer, offers.js, applied AFTER this).
 *   range   — a band the price must sit in; it constrains, it never re-prices. Outside → reported, never clamped.
 * The product CITES one (item_data.pricing_def) and carries a TRAVELLING COPY of what it means (pricing_kind,
 * pricing_tiers, pricing_amount, pricing_min/max, pricing_def_name) — exactly as a tax slab travels as gst_rate —
 * so a line priced from it is explainable months later without the definition.
 *
 * ── ⚠️⚠️ PURE. IT PRICES, IT NEVER CHARGES ──────────────────────────────────────────────────
 * unitPrice(item_data, qty, listPrice, currency?) → { amount, kind, tier, list, why, violation, name, qty_note? } (qty_note only when a GIVEN quantity was not above 0)
 * The same function answers on the product page, in the cart, on the storefront and on the server's order path.
 * ORDER OF EVALUATION on a line: pricing structure → offers → tax.
 */
(function (root) {
  'use strict';
  /* ⭐ money.round — THE one rounder (C:devSPEC-money-one-reader.md), found wherever this copy runs: CBMoney in
     a page, lib/money.js on the server. Looked up PER CALL, because on the shop screen an engine can load before
     money.js does. ⚠️ The fallback is the SAME rule, only for a page where money.js failed to load — and
     tests/money-round.test.js holds every copy of it equal to money.round. */
  var MONEY_ = null;
  /** money.priceOf wherever this copy runs; the fallback is the same rule — absent is null, never 0 */
  function priceOf_(v) {
    var M = typeof CBMoney !== 'undefined' && CBMoney.priceOf ? CBMoney : MONEY_;
    if (M === null && typeof require === 'function') {
      try {
        M = MONEY_ = require('./money');
      } catch (_) {
        M = MONEY_ = false;
      }
    }
    if (M && M.priceOf) return M.priceOf(v);
    var text = v !== null && typeof v === 'object' && !Array.isArray(v) ? v.amount : v;
    if (typeof text === 'number') return isFinite(text) ? text : null;
    if (typeof text === 'string' && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text.trim())) return Number(text.trim());
    return null;
  }
  /** currencyCode = the ISO currency the amount is in, when the caller knows it (CUR-10): money.round then rounds to ITS grain; absent keeps today's 2 places (the counted shim) */
  function roundMoney_(n, currencyCode) {
    var M = typeof CBMoney !== 'undefined' && CBMoney.round ? CBMoney : MONEY_;
    if (M === null && typeof require === 'function') {
      try {
        M = MONEY_ = require('./money');
      } catch (_) {
        M = MONEY_ = false;
      }
    }
    if (M && M.round) return M.round(n, currencyCode);
    var x = Number(n);
    if (!isFinite(x)) return x;
    var c = Math.round(Number((Math.abs(x) * 100).toPrecision(15))) / 100;
    return x < 0 && c !== 0 ? -c : c;
  }
  var KEY = 'pricing_def';
  var KINDS = ['fixed', 'tiered', 'range'];
  /** a number read from a stored value; absent, blank, a boolean or a list is null, NEVER 0 (CAT-250: Number('') and Number(null) are 0, so a blank amount priced the item at 0) */
  function num(v) {
    if (typeof v === 'string') {
      if (v.trim() === '') return null;
    } else if (typeof v !== 'number') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  function R2(n, currencyCode) {
    return roundMoney_(Number(n) || 0, currencyCode);
  }
  function tiersOf(d) {
    var t = d && d.pricing_tiers;
    return (Array.isArray(t) ? t : [])
      .map(function (x) {
        return { qty: num(x && x.qty), price: num(x && x.price) };
      })
      .filter(function (x) {
        return x.qty !== null && x.qty > 0 && x.price !== null && x.price >= 0;
      })
      .sort(function (first, second) {
        return first.qty - second.qty;
      });
  }
  /** the travelling copy for a definition — what the product will carry (null clears it) */
  function copyOf(def) {
    if (!def)
      return { pricing_def: null, pricing_def_name: null, pricing_kind: null, pricing_tiers: null, pricing_amount: null, pricing_min: null, pricing_max: null };
    var r = def.rules && typeof def.rules === 'object' ? def.rules : {};
    return {
      pricing_def: String(def.definition_id || def.id || ''),
      pricing_def_name: def.name || null,
      pricing_kind: def.sub_kind || null,
      pricing_tiers: Array.isArray(r.tiers) && r.tiers.length ? r.tiers : null,
      pricing_amount: num(r.amount),
      pricing_min: num(r.min),
      pricing_max: num(r.max)
    };
  }
  function setOn(item_data, def) {
    var c = copyOf(def);
    Object.keys(c).forEach(function (item) {
      item_data[item] = c[item];
    });
    return item_data;
  }
  /** CUR-10: the currency a price is in: the one the caller states, else the one the definition carries, else none (money.round then keeps its 2 places) */
  function currencyOf_(definition, stated) {
    return stated || definition.currency || undefined;
  }
  /** unitPrice(item_data, qty, listPrice) — the price of ONE unit at that quantity, and why. Key qty_note: string, only when a GIVEN qty was 0, negative or unreadable (priced as one unit); written here; read by no caller yet (the api's services.priceLine and the till's cart ignore it, so a caller that wants to say "priced as one unit" reads it from here) */
  function unitPrice(d, qty, listPrice, currency) {
    d = d || {};
    var q = num(qty),
      qtyNote = null;
    /* CAT-250: no quantity given is one unit (the documented default); a quantity that was GIVEN but is 0, negative or unreadable is still priced as one unit, and says so in qty_note */
    if (q === null || q <= 0) {
      if (qty !== undefined && qty !== null && qty !== '') qtyNote = 'quantity ' + String(qty) + ' is not a quantity above 0 — priced as 1 unit';
      q = 1;
    }
    /* ⚠️ ONE READER (CBMoney, /engine/money.js). Guarded because pricing is an ENGINE and may be loaded alone —
       but it is never loaded alone in this product, and a missing money engine is reported by the counter. */
    /* ⭐ THE ONE PRICE READER (SPEC-money-one-reader.md step 3 · D3). The server copy (lib/pricing-engine.js) has no
       CBMoney, so its fallback read a missing price with Number(null) = 0 — and POST /api/pricing/price, a paid API,
       answered unit_price 0 "list price" for a product nobody had priced. priceOf_ answers null for "no price". */
    var list = listPrice === null || listPrice === undefined || listPrice === '' ? null : num(listPrice); // unset is unknown, not 0 (CAT-258)
    if (list === null) list = priceOf_(d.price);
    var kind = d.pricing_kind || null;
    var out = {
      amount: list,
      kind: kind,
      tier: null,
      list: list,
      why: kind ? '' : list === null ? 'no price set' : 'list price',
      violation: null,
      name: d.pricing_def_name || null
    };
    if (qtyNote) out.qty_note = qtyNote;
    if (kind === 'fixed') {
      if (num(d.pricing_amount) !== null) {
        out.amount = num(d.pricing_amount);
        out.why = 'fixed at ' + out.amount;
      } else out.why = 'fixed — the list price';
      return out;
    }
    if (kind === 'tiered') {
      var ts = tiersOf(d),
        hit = null;
      for (var index = 0; index < ts.length; index++) if (q >= ts[index].qty) hit = ts[index];
      if (hit) {
        out.amount = R2(hit.price, currencyOf_(d, currency));
        out.tier = hit;
        out.why = 'tier from ' + hit.qty + ' → ' + hit.price + ' each';
      } else out.why = ts.length ? 'below the first break (' + ts[0].qty + ') — list price' : 'no breaks declared — list price';
      return out;
    }
    if (kind === 'range') {
      var lo = num(d.pricing_min),
        hi = num(d.pricing_max);
      if (list !== null && ((lo !== null && list < lo) || (hi !== null && list > hi)))
        out.violation = 'the list price ' + list + ' is outside the band ' + (lo === null ? '' : lo) + '–' + (hi === null ? '' : hi);
      out.why = 'band ' + (lo === null ? '' : lo) + '–' + (hi === null ? '' : hi) + (out.violation ? ' — VIOLATED' : ' — the list price sits in it');
      return out;
    }
    return out;
  }
  /** one line for a screen: "Tiered · 3 breaks" / "Fixed" / "Band 900–1,100" / "List price" */
  function describe(d) {
    d = d || {};
    var k = d.pricing_kind;
    if (k === 'tiered') return (d.pricing_def_name || 'Tiered') + ' · ' + tiersOf(d).length + ' break' + (tiersOf(d).length === 1 ? '' : 's');
    if (k === 'fixed') return (d.pricing_def_name || 'Fixed') + (num(d.pricing_amount) !== null ? ' · ' + d.pricing_amount : '');
    if (k === 'range')
      return (d.pricing_def_name || 'Band') + ' · ' + (d.pricing_min == null ? '' : d.pricing_min) + '–' + (d.pricing_max == null ? '' : d.pricing_max);
    return 'List price';
  }
  /** the bands a tiered structure yields, for a table: [{ from, to, price }] — the first band is the list price, or null when none is set (unknown, never 0) */
  function bands(d, listPrice) {
    var ts = tiersOf(d || {});
    var list = listPrice === null || listPrice === undefined || listPrice === '' ? null : num(listPrice); // null/'' is unknown, not 0 (CAT-258)
    var out = [];
    if (!ts.length) return out;
    if (ts[0].qty > 1) out.push({ from: 1, to: ts[0].qty - 1, price: list });
    for (var index = 0; index < ts.length; index++)
      out.push({ from: ts[index].qty, to: index + 1 < ts.length ? ts[index + 1].qty - 1 : null, price: ts[index].price });
    return out;
  }
  root.CBPricing = { KEY: KEY, kinds: KINDS, copyOf: copyOf, setOn: setOn, unitPrice: unitPrice, describe: describe, bands: bands, tiersOf: tiersOf };
})(typeof window !== 'undefined' ? window : this);
