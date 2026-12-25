'use strict';
/**
 * lib/till-rate.js — CTR: what POST /api/till/rate writes on one product: a slab of the shop, or a 0% reason of the shop's pack.
 * OWNS      the body it reads, the one transaction, the answer's words
 * CALLED BY routes/till.js (POST /rate)
 * FLOW      body → shop's tax facts → the slab or the reason → catalogue-write.patchItems
 * OWNER     cb-counter
 * RISK      money
 * CARD      13-commerce-counter-storefront-orders/README
 */
const catwrite = require('./catalogue-write');
const taxSlab = require('./tax-slab');
const taxShelf = require('./tax-shelf');
const taxPacks = require('./tax-packs');
const countrySetup = require('./country-setup');

/** the reason's words as the shop's pack says them (no list here) */
function wordOfKind(country, kind) {
  const row = ((require('./country').packFor(country) || {}).tax || {}).supplyKinds; /* the pack supply-kind.js reads */
  const said = row && row[kind];
  return (said && (said.short || said.name)) || kind;
}
/** {item_id, kind} has no slab: it travels as '' so the schema's required slab_id (the frozen answer of an empty body) stays as it was */
function reasonHasNoSlab(req, _res, next) {
  if (req.body && req.body.kind && req.body.slab_id === undefined) req.body.slab_id = '';
  next();
}
/** why the reason may not be written, or null: the product writers' own rule (a 0% row of this country's pack), said without the caller's value */
const kindRefused = async (entity_id, kind) => ((await catwrite.kindRefusal(entity_id, { gst_rate: 0, tax_kind: kind })) ? 'That reason is not one of this country’s 0% reasons.' : null);
/** the merge-patch of a reason: 0%, the reason, no slab citation (a cited slab would answer instead of the product) and no cess (with no slab the product's own is read) */
function kindPatchOf(item_data, kind) {
  const before = item_data || {};
  if (before.tax_kind === kind && Number(before.gst_rate) === 0 && !before.tax_slab && !Number(before.cess_rate)) return {};
  return { gst_rate: 0, tax_kind: kind, tax_slab: null, tax_slab_name: null, cess_rate: null };
}

/** the merge-patch setOn makes on this product: every key it changed; a key it removed travels as null (jsonb || keeps every other key) */
function slabPatchOf(item_data, slab) {
  const before = Object.assign({}, item_data || {});
  const after = taxSlab.setOn(Object.assign({}, before), slab);
  const patch = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) if (after[key] !== before[key] && !(after[key] === undefined && before[key] === null)) patch[key] = after[key] === undefined ? null : after[key];
  return patch;
}
/**
 * the shop's tax facts in ONE read → { word, charges, ask }: the pack's word for its tax, and whether a sale of this shop carries it (tax-shelf.chargesTax:
 * true · false · null = nobody said the registration, with `ask` the question, CTR-170). `registration` = country-setup.registrationOfShop's answer, read before the transaction.
 */
async function shopTaxFacts(db, entity_id, registration) {
  const shop = (await db.query('SELECT gstn, country, policy_flags FROM identities WHERE identity_id = $1', [entity_id])).rows[0] || {};
  const flags = shop.policy_flags || {};
  const charges = taxShelf.chargesTax({ gstin: shop.gstn, reg_type: countrySetup.registrationWord(registration, flags.gst_registration) }, taxPacks.packFor(shop.country));
  return { country: shop.country, word: taxShelf.taxWordOf(shop.country), charges, ask: charges === null ? countrySetup.registrationAsk(shop.country) : null };
}
/** the slab the owner picked, if the shop's shelf (own + governed) holds it */
const slabOnShelf = (shelf, slab_id) => (shelf && shelf.slabs instanceof Map && shelf.slabs.get(slab_id)) || null;
/** the body, read once: { item_id, slab_id, kind, missing } — a slab of the shop, or a 0% reason of the pack; `missing` is the sentence for a blank one, else null */
function rateBodyOf(req) {
  const body = req.body || {};
  const item_id = String(body.item_id || ''),
    slab_id = String(body.slab_id || ''),
    kind = slab_id ? '' : String(body.kind || '').trim().toLowerCase().replace(/-/g, '_'); /* one spelling, as supply-kind reads it */
  return { item_id, slab_id, kind, missing: !item_id ? 'item_id required' : !slab_id && !kind ? 'slab_id required' : null };
}
/** the body and its refusal: rateBodyOf plus `bad`, the sentence for a blank id or a reason outside the pack, else null */
async function rateAsked(entity_id, req) {
  const asked = rateBodyOf(req);
  const bad = asked.missing || (asked.kind ? await kindRefused(entity_id, asked.kind) : null);
  return Object.assign(asked, { bad });
}
/** why this shop may not set it, or null: nobody said its registration, it charges no tax, or neither a slab nor a reason was chosen */
function refusalOf(facts, chosen) {
  if (facts.charges === null) return { refused: 'unknown', word: facts.word, ask: facts.ask };
  if (!facts.charges) return { refused: 'no_tax', word: facts.word };
  return chosen ? null : { refused: 'no_slab', word: facts.word };
}
/** the door's one transaction: the shop's tax facts, the slab, the product, the write — or WHICH refusal the handler answers ('unknown' · 'no_tax' · 'no_slab' · 'no_item'; the statuses stay in the handler, S15) */
async function setRateOnce(db, entity_id, shelf, asked, registration) {
  const { item_id, slab_id, kind } = asked;
  const facts = await shopTaxFacts(db, entity_id, registration);
  const slab = kind ? null : slabOnShelf(shelf, slab_id);
  const stop = refusalOf(facts, kind || slab);
  if (stop) return stop;
  const current = await db.query('SELECT item_data FROM catalogue_items WHERE entity_id = $1 AND item_id = $2 AND is_active = true', [entity_id, item_id]);
  if (!current.rows.length) return { refused: 'no_item', word: facts.word };
  const item_data = current.rows[0].item_data || {};
  const patch = kind ? kindPatchOf(item_data, kind) : slabPatchOf(item_data, slab);
  const changed = Object.keys(patch).length > 0;
  if (changed) await catwrite.patchItems(db, entity_id, [{ item_id, merge: patch }]);
  return { changed, name: item_data.name || null, slab, kind, kindName: kind ? wordOfKind(facts.country, kind) : null, word: facts.word };
}
/** the 200's two worked parts: the rate (null when the slab names none) and the words a counter shows */
function rateAnswer(out) {
  if (out.kind) {
    const now = out.changed ? ' is now ' : ' is already ';
    return { slab_id: null, rate: 0, kind: out.kind, words: (out.name || 'The product') + now + out.kindName + '.' };
  }
  const slabWords = out.slab.name || out.word + ' ' + out.slab.rate + '%';
  const rate = out.slab.rate == null ? null : out.slab.rate;
  return { slab_id: out.slab.id, rate, words: (out.name || 'The product') + (out.changed ? ' now carries ' : ' already carries ') + slabWords + '.' };
}

module.exports = { reasonHasNoSlab, rateBodyOf, rateAsked, setRateOnce, rateAnswer };
