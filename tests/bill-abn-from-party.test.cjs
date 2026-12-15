#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/bill-abn-from-party.test.cjs — ACC-517: a typed supplier bill takes the supplier's tax number from ONE source, the supplier's own stored tax id
 * (lib/books-manual-bill-tax.supplierNumberOf), so the owner is not asked for an ABN the party already holds. Typed wins; a stored number that fails the pack's check is not used (the bill asks);
 * a refusal that is a question keeps its `needs` key in the 400 (lib/books-contract), so the form opens the hidden box.
 * OWNS      the offline guard of the supplier-number fill.   CALLED BY scripts/guards.cjs.   CARD 14-accounting
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const PARTY = '11111111-1111-4111-8111-111111111111';
let stored = [];
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { withEntity: async (entity, fn) => fn({ query: async () => ({ rows: stored.map((item) => Object.assign({ party_id: PARTY }, item)) }) }), trySavepoint: async (db, fn) => fn() } };
const tax = require('../lib/books-manual-bill-tax');
const AU = { s: { country: 'AU' }, entity: 'shop', cur: 'AUD' };
const bill = (extra) => Object.assign({ lines: [{ name: 'Printing', qty: 1, unit_price: 220, gst_rate: 10 }], price_includes_tax: true, date: '2026-10-20', supplier_name: 'Print Shop', place_of_supply: 'AU' }, extra);
const claim = { taxed: true, what: 'the bill', taxWhy: 'claim', purpose: 'expense' };
const asks = (fn) => { try { fn(); } catch (e) { return e; } return null; };
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('  ok   ' + name); };
(async () => {
  await ok('the supplier holds an ABN, none typed: the number is the stored one and an A$220 bill is not asked for it', async () => {
    stored = [{ scheme: 'ABN', value: '12 345 679 016' }];
    const number = await tax.supplierNumberOf(AU, { supplier: PARTY });
    assert.strictEqual(number, '12345679016'); /* the stored number comes back as the pack writes it: spaces out */
    assert.strictEqual(asks(() => tax.taxedInvoice(AU, bill({ supplier_gstin: number }), 'AUD', claim)), null);
  });
  await ok('the same helper serves the plain expense door: body.party_id too', async () => {
    assert.strictEqual(await tax.supplierNumberOf(AU, { party_id: PARTY }), '12345679016');
  });
  await ok('a typed number wins over the stored one', async () => {
    assert.strictEqual(await tax.supplierNumberOf(AU, { supplier: PARTY, supplier_gstin: ' 98765432122 ' }), '98765432122');
  });
  await ok('ACC-517 walk 18: a typed ABN is the same number spaced or not (both sample ABNs, no real identity) and the bill takes each', async () => {
    for (const [spaced, plain] of [['12 345 679 016', '12345679016'], ['98 765 432 122', '98765432122']]) {
      for (const typed of [spaced, plain, ' ' + spaced + ' ', spaced.replace(/ /g, '-')]) {
        assert.strictEqual(await tax.supplierNumberOf(AU, { supplier: PARTY, supplier_gstin: typed }), plain, 'the one form for ' + JSON.stringify(typed));
        assert.strictEqual(asks(() => tax.taxedInvoice(AU, bill({ supplier_gstin: typed }), 'AUD', claim)), null, 'saves ' + JSON.stringify(typed));
        assert.strictEqual(asks(() => tax.billHeads(AU, bill({ supplier_gstin: typed }), 'AUD')), null, 'the expense door saves ' + JSON.stringify(typed));
      }
    }
    const bad = asks(() => tax.taxedInvoice(AU, bill({ supplier_gstin: '12 345 678 901' }), 'AUD', claim));
    assert.ok(bad && /not right/.test(bad.message), 'a spaced number that fails the check is still refused');
  });
  await ok('a supplier with no stored number is still asked, with the field named', async () => {
    stored = [];
    assert.strictEqual(await tax.supplierNumberOf(AU, { supplier: PARTY }), undefined);
    const e = asks(() => tax.taxedInvoice(AU, bill({}), 'AUD', claim));
    assert.ok(e && e.needs === 'supplier_gstin' && /supplier's ABN is needed/.test(e.message));
  });
  await ok('a stored number that fails the ABN check is not used: the bill asks', async () => {
    stored = [{ scheme: 'ABN', value: '12345678901' }];
    assert.strictEqual(await tax.supplierNumberOf(AU, { supplier: PARTY }), undefined);
  });
  await ok('the narration says the number came from the supplier record, only when it did', async () => {
    assert.strictEqual(tax.recordNote(AU, { supplier: PARTY }, '12 345 679 016'), ' (ABN from the supplier record)');
    assert.strictEqual(tax.recordNote(AU, { supplier: PARTY, supplier_gstin: '12 345 679 016' }, '12 345 679 016'), '');
    assert.strictEqual(tax.recordNote(AU, { supplier: PARTY }, undefined), '');
  });
  await ok('no party picked: nothing is read, nothing is filled', async () => {
    assert.strictEqual(await tax.supplierNumberOf(AU, {}), undefined);
  });
  await ok('the 400 of a question keeps `needs`; a plain 400 does not grow it', async () => {
    const { refusalOf } = require('../lib/books-contract');
    const asked = Object.assign(new Error('Type it.'), { code: 'BOOKS_BAD_REQUEST', status: 400, needs: 'supplier_gstin' });
    assert.strictEqual(refusalOf(asked, {}).legacy.needs, 'supplier_gstin');
    assert.strictEqual(refusalOf(Object.assign(new Error('x'), { code: 'BOOKS_BAD_REQUEST' }), {}).legacy.needs, undefined);
  });
  console.log(pass + ' passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
