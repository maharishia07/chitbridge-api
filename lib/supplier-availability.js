'use strict';
/* lib/supplier-availability.js — does a supplier stock a word: one supplier's state, asked here or where the seller lives
 * OWNER     cb-crm
 * RISK      plain
 * OWNS      "does this supplier stock it": one supplier's state for a word — has · miss · nocat (it shows no catalogue: we cannot tell) · err (we could not read or ask). OPS-55, NET-80.
 * CALLED BY routes/relationships.js GET /suppliers/availability (the list of suppliers and the pool of 6 stay there)
 * FLOW      a catalogue here → lib/catalogue-view buildPublicView (the visitor's view) · none here → lib/remote-catalogue forPage (asked where the seller lives) → productMatches → one row
 * CARD      11-crm-and-marketing/relationships-routes
 */
const catalogueView = require('./catalogue-view');
const { productMatches } = require('./business-search'); /* NET-39: the ONE product matcher */
const { safeErr } = require('./respond');

const HITS_PER_SUPPLIER = 6;

const baseOf = (supplier) => ({
  supplier_list_id: supplier.supplier_list_id,
  supplier_entity_id: supplier.supplier_entity_id,
  bridge_id: supplier.bridge_id,
  display_name: supplier.display_name,
  nickname: supplier.nickname,
  preferred: supplier.preferred,
  currency: supplier.currency_code || null
});

/** the seller's identity in the columns both reads take */
const sellerOf = (supplier) => ({
  identity_id: supplier.supplier_entity_id,
  display_name: supplier.display_name,
  bridge_id: supplier.bridge_id,
  currency_code: supplier.currency_code,
  business_status: supplier.business_status
});

const codeOf = (fields) => fields.code || fields.sku || fields.hsn || null;
/** one matching item as the row lists it */
function hitOf(item) {
  const fields = (item && item.item_data) || item || {};
  return { item_id: item.item_id || null, name: fields.name || fields.product || 'item', unit: fields.unit || 'unit', price: fields.price == null ? null : fields.price, code: codeOf(fields) };
}

/** one shape for a catalogue read here or answered from another installation; the money is the seller's own (view.shop.currency_code) */
function rowFrom(supplier, view, text) {
  const hits = (view.items || []).filter((item) => productMatches(item, text));
  return Object.assign(baseOf(supplier), {
    state: hits.length ? 'has' : 'miss',
    currency: (view.shop && view.shop.currency_code) || supplier.currency_code || null,
    total_items: (view.items || []).length,
    hits: hits.slice(0, HITS_PER_SUPPLIER).map(hitOf),
    more: Math.max(0, hits.length - HITS_PER_SUPPLIER)
  });
}

const cannotTell = (supplier) => Object.assign(baseOf(supplier), { state: 'nocat', hits: [] });
const unread = (supplier, words) => Object.assign(baseOf(supplier), { state: 'err', hits: [], error: words });

/** no catalogue here: the row of a seller on another installation is empty, so it is asked where it lives; "could not ask" is never "no catalogue" */
async function fromElsewhere(supplier, text, askElsewhere) {
  const far = await askElsewhere(sellerOf(supplier));
  if (far.view) return rowFrom(supplier, far.view, text);
  return far.unasked ? unread(supplier, far.unasked) : cannotTell(supplier);
}

/** a catalogue here. ⚠️ `available:false` is NOT `miss`: the shop is not showing, which is "cannot tell", never "does not stock it" */
async function fromHere(supplier, text, deps) {
  const view = await catalogueView.buildPublicView(Object.assign({ entity: sellerOf(supplier) }, deps));
  return view.available ? rowFrom(supplier, view, text) : cannotTell(supplier);
}

/**
 * readerFor(text, deps) → read(supplier row) → the row of the answer. One reader per request: it carries the page's time limit for sellers elsewhere.
 * @param deps what buildPublicView takes (query, withEntity, …, viewer)
 */
function readerFor(text, deps) {
  const askElsewhere = require('./remote-catalogue').forPage();
  return async (supplier) => {
    try {
      return await (supplier.has_catalogue ? fromHere(supplier, text, deps) : fromElsewhere(supplier, text, askElsewhere));
    } catch (failure) {
      /* ⚠️ One unreadable supplier must not fail the whole answer — the other forty are still worth having. */
      return unread(supplier, safeErr(failure));
    }
  };
}

module.exports = { readerFor };
