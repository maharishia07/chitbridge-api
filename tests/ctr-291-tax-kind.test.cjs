// @guard
'use strict';
/**
 * tests/ctr-291-tax-kind.test.cjs — CTR-291: why a line is taxed 0% (`tax_kind`) reaches every place that bills it.
 * OWNS      the proof that the counter's row, its re-check and POST /api/invoice/build carry the kind, and that the row and the re-check carry the SAME tax keys
 * CALLED BY scripts/guards.cjs
 * FLOW      item_data → lib/till-row taxFactsOf → routes/till row → lib/till-contract RECHECK_ITEM_KEYS · lib/services rateLines → computeTax → the invoice's _cb.kinds
 * CARD      13-commerce-counter-storefront-orders/README
 * The kinds are the shop pack's own words: AU gst_free, input_taxed · AE zero_rated, exempt · IN nil, exempt. Nobody said = null, never invented.
 * MIN fail-closed: lib/till-rate refuses a write when in doubt (no registration, no tax, nothing picked); the cases are in till-rate-repeat-press and till-rate-door.
 */
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const tillRow = require('../lib/till-row');
const { RECHECK_ITEM_KEYS } = require('../lib/till-contract');
const services = require('../lib/services');

let n = 0, failed = 0;
const ok = (name, check) => {
  try {
    check();
    n++;
    console.log('   ok   ' + name);
  } catch (e) {
    failed++;
    console.log('   FAIL ' + name + '\n          ' + String(e.message).split('\n')[0]);
  }
};

console.log('\nCTR-291 · the reason for 0% travels');
for (const kind of ['gst_free', 'input_taxed', 'zero_rated', 'exempt', 'nil']) {
  ok('the counter row says ' + kind, () => assert.strictEqual(tillRow.taxFactsOf({ gst_rate: 0, tax_kind: kind }).tax_kind, kind));
}
ok('a product with no kind: null, never invented', () => {
  assert.strictEqual(tillRow.taxFactsOf({ gst_rate: 0 }).tax_kind, null);
});
ok('a GST-free word left beside a 10% rate is not told', () => assert.strictEqual(tillRow.taxFactsOf({ gst_rate: 10, tax_kind: 'gst_free' }).tax_kind, null));

const taxKeys = Object.keys(tillRow.taxFactsOf({}));
ok('the re-check hands back every tax key the counter row is built from (' + taxKeys.join(' ') + ')', () => {
  assert.deepStrictEqual(taxKeys.filter((key) => RECHECK_ITEM_KEYS.indexOf(key) < 0), []);
  assert(taxKeys.indexOf('tax_kind') >= 0);
});
ok('the snapshot row names every one of them', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'till.js'), 'utf8');
  const row = route.slice(route.indexOf('function itemTaxAndCategory'), route.indexOf('category: categories.nameOf(data, catNames)'));
  assert.deepStrictEqual(taxKeys.filter((key) => row.indexOf(key + ': taxFacts.' + key) < 0), []);
});

/* POST /api/invoice/build: the line is rated from the product (rateLines) and priced by the engine (computeTax) */
const AU = { Country: 'AU', Gstin: '12345679016', RegType: 'regular', LglNm: 'Demo grocer' };
const product = { item_id: 'f1', item_data: { name: 'Apples', price: 4, gst_rate: 0, tax_kind: 'gst_free' } };
const shelfAnswer = { shelf: { items: [product], slabs: [], categories: [], face: {}, zone: { country: 'AU' } }, productOf: () => product.item_data, idOf: () => 'f1' };
const invoiceOf = (lines) => services.computeTax({ seller: AU, buyer: {}, lines: services.rateLines(lines, shelfAnswer), priceIncludesTax: true });
const line = (extra) => Object.assign({ key: '0', item_id: 'f1', name: 'Apples', qty: 1, unit_price: 4, listPrice: 4, discount: 0, categories: [], excluded: [] }, extra);
ok('invoice build: the product\'s GST-free is on the invoice', () => {
  const inv = invoiceOf([line({})]);
  assert.strictEqual(Number(inv.ValDtls.TotInvVal), 4);
  assert.match(JSON.stringify(inv._cb && inv._cb.kinds), /gst_free/);
});
ok('invoice build: a caller\'s 10% on a GST-free product stays 10%', () => {
  const inv = invoiceOf([line({ gst_rate: 10, unit_price: 11, listPrice: 11 })]);
  assert.strictEqual(Number(inv.ItemList[0].GstRt), 10);
  assert.doesNotMatch(JSON.stringify((inv._cb && inv._cb.kinds) || []), /gst_free/);
});
ok('invoice build: a line with no reason anywhere names none', () => {
  const bare = { shelf: { items: [{ item_id: 'f2', item_data: { name: 'Plain', price: 4, gst_rate: 0 } }], slabs: [], categories: [], face: {}, zone: { country: 'AU' } }, productOf: () => ({ name: 'Plain', price: 4, gst_rate: 0 }), idOf: () => 'f2' };
  const inv = services.computeTax({ seller: AU, buyer: {}, lines: services.rateLines([line({ item_id: 'f2', name: 'Plain' })], bare), priceIncludesTax: true });
  assert.doesNotMatch(JSON.stringify((inv._cb && inv._cb.kinds) || []), /gst_free|input_taxed/);
});

/* POST /api/till/rate with a reason: the words and the patch */
const rate = require('../lib/till-rate');
ok('the body takes a reason or a slab, never neither', () => {
  assert.strictEqual(rate.rateBodyOf({ body: { item_id: 'a', kind: 'gst_free' } }).missing, null);
  assert.strictEqual(rate.rateBodyOf({ body: { item_id: 'a' } }).missing, 'slab_id required');
});
ok('the answer says the pack\'s word', () => {
  const a = rate.rateAnswer({ kind: 'gst_free', kindName: 'GST-free', name: 'Apples', changed: true });
  assert.strictEqual(a.words, 'Apples is now GST-free.');
  assert.strictEqual(a.rate, 0);
  assert.strictEqual(a.slab_id, null);
});
ok('the snapshot says its row shape', () => {
  assert.strictEqual(tillRow.ROW_SHAPE, 2);
  assert(fs.readFileSync(path.join(__dirname, '..', 'routes', 'till.js'), 'utf8').includes("row_shape: require('../lib/till-row').ROW_SHAPE"));
});

/* POST /api/tax/compute: the tax shelf is read for a 0% line only when the seller charges tax */
const { needsShelf } = require('../lib/shelf-need');
const zero = [{ gst_rate: 0, listPrice: 10 }];
const unregistered = { Country: 'AU', RegType: 'unregistered' };
ok('a registered seller, one 0% line with a price: the shelf is read for its reason', () => assert.strictEqual(needsShelf(zero, AU), true));
ok('an unregistered seller, one 0% line with rate and price: nothing is read', () => assert.strictEqual(needsShelf(zero, unregistered), false));
ok('an unregistered seller, a line with no price: the shelf is read, as before', () => assert.strictEqual(needsShelf([{ gst_rate: 0 }], unregistered), true));
/* chargesTax is three-valued: null = nobody said the registration. It reads none here, like not charging; the route has already asked (409, askedShopOf) before this for the shop itself */
ok('a seller whose registration nobody said: nothing is read for a priced 0% line', () => assert.strictEqual(services.needsShelf(zero, { Country: 'AU', RegType: 'unknown' }), false));
ok('a rated line with a price reads nothing',() => assert.strictEqual(services.needsShelf([{ gst_rate: 10, listPrice: 11 }], AU), false));

console.log('\n  ' + n + ' ok, ' + failed + ' failed');
process.exitCode = failed ? 1 : 0;
