/**
 * books-asset-sale.test.cjs - ACC-620: the rules of an asset sale's tax, its refusals, and fail-closed when nobody said whether the shop is registered.
 * Hand figures (the van): sold for A$11,000.55 tax included; cost 20,000.00, depreciation 12,000.00, written value 8,000.00; tax 1,000.05; net 10,000.50; profit 2,000.50.
 * Run: node tests/books-asset-sale.test.cjs
 * CARD      14-accounting/README
 */
'use strict';
// @guard
const assert = require('assert');

let said = 'registered';
const setup = require.resolve('../lib/country-setup');
require.cache[setup] = { id: setup, filename: setup, loaded: true, exports: { registrationOfShop: async () => said, registrationQuestion: () => {} } };
const sale = require('../lib/books-asset-sale');
const pack = { currency: 'AUD', asset_classes: [{ cost_role: 'vehicles', acc_role: 'acc_dep_vehicles' }], taxHeads: ['gst'], taxLedgers: { gst: { output: 'gst_collected', input: 'gst_paid' } } };

(async () => {
  /* rule: the reply says the tax and the profit over the written value */
  const van = { cost_minor: 2000000, accumulated_minor: 1200000, currency: 'AUD' };
  assert.deepStrictEqual(sale.answerOf(van, { net_minor: 1000050, tax_minor: 100005 }), { tax_minor: 100005, gain_minor: 200050 });
  assert.strictEqual(sale.answerOf(van, { net_minor: 700000, tax_minor: 0, note: 'x' }).gain_minor, -100000);

  /* rule: a return reads the sale at what it was for before tax, and nothing from the cost, depreciation and profit lines */
  const lines = [{ role: 'bank', dr_minor: 1100055, cr_minor: 0 }, { role: 'gst_collected', dr_minor: 0, cr_minor: 100005 }, { role: 'acc_dep_vehicles', dr_minor: 1200000, cr_minor: 0 }, { role: 'vehicles', dr_minor: 0, cr_minor: 2000000 }, { role: 'gain_on_disposal', dr_minor: 0, cr_minor: 200050 }];
  const shape = sale.shapeOf(pack, lines, '4900');
  assert.deepStrictEqual(shape.sale, { code: '4900', dr_minor: 0, cr_minor: 1000050 });
  assert.strictEqual(shape.aside.length, 3);
  assert.strictEqual(shape.taxed, true);

  /* rule: scrapped (nothing fetched) asks nothing */
  assert.deepStrictEqual(await sale.taxOfSale('E1', { country: 'AU', currency: 'AUD' }, {}, { fetched: 0 }), { net_minor: 0, tax_minor: 0 });
  /* a shop that said it is not registered: no tax, nothing asked */
  said = 'unregistered';
  assert.deepStrictEqual(await sale.taxOfSale('E1', { country: 'AU', currency: 'AUD' }, {}, { fetched: 500 }), { net_minor: 500, tax_minor: 0 });
  /* fail-closed: nobody said whether the shop is registered - refused with the question, nothing posted */
  said = 'unknown';
  await assert.rejects(sale.taxOfSale('E1', { country: 'AU', currency: 'AUD' }, {}, { fetched: 500 }));
  console.log('books-asset-sale: 8 checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
