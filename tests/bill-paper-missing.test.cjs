'use strict';
/**
 * tests/bill-paper-missing.test.cjs — ACC-598: what a tax invoice lacks (lib/bill-paper `missing`) and what the Accounts paper then calls itself (lib/books-paper.judge).
 * No database. HAND cases per country; `held`, which writes a counter bill's title for good, answers as it did before `missing` existed.
 * CARD      15-tax-and-country-packs/invoice-front-door
 * @guard
 */
const assert = require('assert');
const { paperOf, missingOf, PARTICULARS } = require('../lib/bill-paper');
const { judge } = require('../lib/books-paper');

const TRN = '100000000000003';
const invoiceOf = (total, tax, seller, buyer) => ({ DocDtls: { No: 'T-1' }, SellerDtls: seller, BuyerDtls: buyer, ItemList: [{ GstRt: tax ? 10 : 0, PrdDesc: 'x' }], ValDtls: { AssVal: total - tax, TaxVal: tax, TotInvVal: total } });
const missing = (who, what) => ({ who, what });
let failed = 0;
const say = (name, run) => { try { run(); console.log('ok  ' + name); } catch (failure) { failed++; console.log('FAIL ' + name + ': ' + failure.message); } };
const asked = (country, currency, invoice) => {
  const verdict = paperOf({ country, currency, business_json: { purpose: 'invoice', invoice, customer: { name: invoice.BuyerDtls.LglNm, gstin: invoice.BuyerDtls.Gstin } } });
  return { missing: verdict.missing, title: judge(invoice, country, currency).title };
};

say('AE 1,050.00 to a private person: a shop without an address is told so and the paper is not a tax invoice', () => {
  const got = asked('AE', 'AED', invoiceOf(1050, 50, { LglNm: 'S', Gstin: TRN }, { LglNm: 'B' }));
  assert.deepStrictEqual(got.missing, [missing('seller', 'address')]);
  assert.strictEqual(got.title, 'Invoice');
});
say('AE 1,050.00 with the address: a tax invoice, nothing missing', () => {
  const got = asked('AE', 'AED', invoiceOf(1050, 50, { LglNm: 'S', Gstin: TRN, Addr1: 'a' }, { LglNm: 'B' }));
  assert.deepStrictEqual(got.missing, []);
  assert.strictEqual(got.title, 'Simplified Tax Invoice');
});
say('AE 10,500.00 to a registered buyer without an address: the buyer address is missing', () => {
  const got = asked('AE', 'AED', invoiceOf(10500, 500, { LglNm: 'S', Gstin: TRN, Addr1: 'a' }, { LglNm: 'B', Gstin: TRN }));
  assert.deepStrictEqual(got.missing, [missing('buyer', 'address')]);
  assert.strictEqual(got.title, 'Invoice');
});
say('AE full without a number is not a Tax Invoice (ER Art. 59(1)(d)); the simplified one may be; a typed number is enough', () => {
  const full = invoiceOf(10500, 500, { LglNm: 'S', Gstin: TRN, Addr1: 'a' }, { LglNm: 'B', Gstin: TRN, Addr1: 'b' });
  full.DocDtls.No = null;
  const got = asked('AE', 'AED', full);
  assert.deepStrictEqual(got.missing, [missing('seller', 'number')]);
  assert.strictEqual(got.title, 'Invoice');
  full.DocDtls.No = 'INV-77';
  assert.strictEqual(asked('AE', 'AED', full).title, 'Tax Invoice');
  const simple = invoiceOf(1050, 50, { LglNm: 'S', Gstin: TRN, Addr1: 'a' }, { LglNm: 'B' });
  simple.DocDtls.No = null;
  assert.deepStrictEqual(asked('AE', 'AED', simple).missing, []);
});
say('AU 110.00 without any address: Tax invoice, nothing missing', () => {
  const got = asked('AU', 'AUD', invoiceOf(110, 10, { LglNm: 'S', Gstin: '51824753556' }, { LglNm: 'B' }));
  assert.deepStrictEqual(got.missing, []);
  assert.strictEqual(got.title, 'Tax invoice');
});
say('NZ 1,150.00, buyer with a name and a phone: nothing missing', () => {
  const got = asked('NZ', 'NZD', invoiceOf(1150, 150, { LglNm: 'S', Gstin: '49091850' }, { LglNm: 'B', Ph: '1' }));
  assert.deepStrictEqual(got.missing, []);
  assert.strictEqual(got.title, 'Tax invoice');
});
say('a counter bill to nobody is held as before: AU and IN from their limit, AE and NZ not for a buyer with no tax number', () => {
  const held = (country, currency, total) => {
    const verdict = paperOf({ country, currency, business_json: { purpose: 'invoice', invoice: invoiceOf(total, total / 11, { LglNm: 'S' }, {}), customer: { name: 'Walk-in' } } });
    return verdict.held && verdict.held.reason;
  };
  assert.strictEqual(held('AU', 'AUD', 1100), 'buyer_identity');
  assert.strictEqual(held('AU', 'AUD', 110), null);
  assert.strictEqual(held('IN', 'INR', 66000), 'buyer_identity');
  assert.strictEqual(held('AE', 'AED', 11000), null);
  assert.strictEqual(held('NZ', 'NZD', 1150), null);
});
say('a pack that brings its needs as data is read instead of the table', () => {
  const invoice = invoiceOf(100, 10, {}, {});
  assert.deepStrictEqual(missingOf('AE', { kind: 'full', buyer_trn: true, seller_needs: ['name'], buyer_needs: ['state'] }, invoice), [missing('seller', 'name'), missing('buyer', 'state')]);
});
say('every line of the table carries its citation', () => {
  for (const [country, row] of Object.entries(PARTICULARS)) assert.ok(row.cite, country);
});

if (failed) { console.log(failed + ' failed'); process.exitCode = 1; } else console.log('all ok');
