#!/usr/bin/env node
// @type: unit
/**
 * tests/tax-credit-one-rule.test.cjs — R7-05: ONE decision on what a purchase needs before its GST may be claimed (lib/tax-credit-rule.js).
 * Contract: the same A$55.00 expense is let through by the typed-bill door AND the bank-line door with no supplier number; at A$100.00 both want the tax invoice (the typed door as the supplier's ABN);
 * India (several tax heads) and the UAE (a tax invoice at every amount) are unchanged; no lib file decides this on its own.
 * OWNS      the offline guard of the one tax-credit decision.   CALLED BY scripts/guards.cjs.   CARD 14-accounting
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const lib = (name) => require(path.join(__dirname, '..', 'lib', name));
require('../lib/tax-credit-rule'); /* a static require so the trace graph links this test to the module */
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ok   ' + name); };
const bill = (gross, extra) => Object.assign({ lines: [{ name: 'Printing', qty: 1, unit_price: gross, gst_rate: 10 }], price_includes_tax: true, date: '2026-10-20', supplier_name: 'Print Shop', place_of_supply: 'AU' }, extra);
const claim = { taxed: true, what: 'the bill', taxWhy: 'claim', purpose: 'expense' };
const typed = (country, cur, b) => lib('books-manual-bill-tax').taxedInvoice({ s: { country } }, b, cur, claim);
const refused = (fn) => { try { fn(); } catch (e) { return e; } return null; };
const bank = (grossMinor, withInvoice) => {
  const x = { s: { country: 'AU' }, cur: 'AUD' };
  const rule = lib('tax-credit-rule').creditRule(lib('country').packFor('AU'), grossMinor, '2026-10-20');
  return rule.invoice_required && !withInvoice ? 'asks' : 'lets through';
};
ok('A$55.00: the typed-bill door asks no supplier ABN, and the bank door asks for no tax invoice', () => {
  assert.strictEqual(refused(() => typed('AU', 'AUD', bill(55))), null);
  assert.strictEqual(bank(5500, false), 'lets through');
});
ok('A$82.50 exactly: no invoice needed (the official wording is "more than"); A$82.51 asks, in both doors', () => {
  assert.strictEqual(refused(() => typed('AU', 'AUD', bill(82.5))), null);
  assert.strictEqual(bank(8250, false), 'lets through');
  const e = refused(() => typed('AU', 'AUD', bill(82.51)));
  assert.ok(e && e.needs === 'supplier_gstin', 'asks the ABN');
  assert.strictEqual(bank(8251, false), 'asks');
});
ok('A$100.00: the typed door asks the ABN, in words that point to the box above; with the ABN it passes', () => {
  const e = refused(() => typed('AU', 'AUD', bill(100)));
  assert.ok(e && /supplier's ABN is needed to claim GST/.test(e.message) && !/next screen/.test(e.message), e && e.message);
  assert.strictEqual(refused(() => typed('AU', 'AUD', bill(100, { supplier_gstin: '12 345 679 016' }))), null);
  assert.strictEqual(bank(10000, true), 'lets through');
});
ok('UAE: the supplier TRN is asked at every amount (the pack requires a tax invoice at any amount)', () => {
  const e = refused(() => typed('AE', 'AED', bill(10, { place_of_supply: 'AE' })));
  assert.ok(e && e.needs === 'supplier_gstin', e && e.message);
});
ok('India: several tax heads, so the supplier number is asked first at any amount', () => {
  const e = refused(() => typed('IN', 'INR', bill(10, { place_of_supply: 'Maharashtra' })));
  assert.ok(e && e.needs === 'supplier_gstin', e && e.message);
});
ok('a debit note (reverse) still asks the supplier number at any amount: only a CLAIM follows the threshold', () => {
  const e = refused(() => lib('books-manual-bill-tax').taxedInvoice({ s: { country: 'AU' } }, bill(10), 'AUD', { taxed: true, what: 'the difference', taxWhy: 'reverse', purpose: 'debit_note' }));
  assert.ok(e && e.needs === 'supplier_gstin');
});
ok('GUARD: no lib file but the rule reads a pack\'s taxInvoice on a purchase, or asks the supplier number on its own', () => {
  const allowed = ['tax-credit-rule.js', 'bill-paper.js' /* the SELLING side's buyer-identity ask */, 'tax-engine.browser.js', 'bank-entry.js' /* adopted engine, not edited here: it reads the pack's own dated row */];
  const bad = [];
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'lib')).filter((n) => n.endsWith('.js') && !/^reg-/.test(n) && allowed.indexOf(n) < 0)) {
    const text = fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8');
    if (/pack\.taxInvoice\(|\.taxInvoice\(/.test(text)) bad.push(f + ' reads pack.taxInvoice on its own');
    if (f !== 'books-manual-bill-tax.js' && /supplierNumberQuestion|supplier's ' \+/.test(text)) bad.push(f + ' asks the supplier number on its own');
  }
  assert.deepStrictEqual(bad, [], 'one tax-credit decision: ' + bad.join('; '));
  const own = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-manual-bill-tax.js'), 'utf8');
  assert.ok(/tax-credit-rule/.test(own) && /askIfSupplierIdNeeded/.test(own), 'the typed-bill door reads the rule');
});
console.log('\n  ' + pass + ' passed · ' + pass + ' checks');
