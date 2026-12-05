'use strict';
// @type: unit
/**
 * setupfacts-one-number.test.cjs - W-04 (walk 5 Dec 2026): ONE business fact, the tax number, ONE reader (tax-facts.taxNumberOf / displayTaxNumberOf).
 * FINDING   country setup read the setup answer's copy before the column Your business writes; Trade ready read the vault row first.
 * OWNS      the proof that a stale copy never beats the column, a cleared column stays cleared, the vault never decides registration, and no reader goes back to the old order.
 * CALLED BY scripts/guards.cjs
 * CARD      28-platform-and-operations/country-setup
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const { taxNumberOf, displayTaxNumberOf, taxFactsOf } = require('../lib/tax-facts');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8');
let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('  ok  ' + name); };
t('the column is the number; blanks are none', () => {
  assert.strictEqual(taxNumberOf(' 12345679016 '), '12345679016');
  assert.strictEqual(taxNumberOf(''), null);
  assert.strictEqual(taxNumberOf(null), null);
});
t('a cleared column stays cleared: no stale copy brings the number (or the registration) back', () => {
  assert.strictEqual(taxNumberOf(null, '29ABCDE1234F1Z5'), null);
  assert.strictEqual(taxFactsOf(null, taxNumberOf(null), {}, true).registered, null);
});
t('display: column first, vault only as the fallback; the vault never reaches the registered decision', () => {
  assert.strictEqual(displayTaxNumberOf('51824753556', 'OLD'), '51824753556');
  assert.strictEqual(displayTaxNumberOf(null, 'BADABN'), 'BADABN');
  assert.strictEqual(taxNumberOf(null), null);
});
t('guard: no reader takes the setup copy or the vault tag before the column', () => {
  for (const f of ['country-setup.js', 'default-tax-rate.js']) assert.ok(!/(said|answered)\.number\s*\|\|/.test(src(f)), f + ' reads the copy first');
  assert.ok(!/tag\.gstin \|\|/.test(src('entity-header.js')) && !/tag\.gstin \|\|/.test(src('profile.js')), 'a reader takes the vault tag first');
  assert.ok(/taxNumberOf\(id && id\.gstn\)/.test(src('country-setup.js')), 'heldSetup reads through the one helper');
});
console.log(passed + ' passed');
