'use strict';
// @type: unit
// @guard
/**
 * tests/bank-rules-post-tax.test.cjs - the tax inside a line a rule posts, or the reason the line waits (lib/bank-rules-post-tax).
 * HAND FIGURES  AU 10% inside the price: 55.00 = 50.00 + 5.00; 82.50 = 75.00 + 7.50; 82.51 = 75.01 + 7.50; 55.55 = 50.50 + 5.05; 0.05 holds 0.0045, which is 0.00.
 *               NZ 15% inside: 200.00 holds 26.09 (26.0869...). AE 5% inside: 105.00 holds 5.00.
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const assert = require('assert');
const Country = require('../lib/country');
const { taxPlan } = require('../lib/bank-rules-post-tax');

const facts = (country, currency, extra) => Object.assign({ registration: 'regular', registeredOn: null, oldTax: false, pack: Country.packFor(country), currency }, extra);
const AU = facts('AU', 'AUD');
const line = (amount_minor, date) => ({ amount_minor, date: date || '2026-11-03' });
const plan = (amount, kind, book, date) => taxPlan(line(amount, date), { type: 'expense', class: 'bank_charges', tax_kind: kind }, book);

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('  ok  ' + name); };

t('AU taxable: the tax inside the price, to the cent, on either side of the invoice amount', () => {
  [[5500, 500], [8250, 750], [8251, 750], [5555, 505], [11000, 1000], [5, 0]].forEach(([gross, tax]) => assert.deepStrictEqual(plan(gross, 'taxable', AU), { tax_minor: tax }, String(gross)));
});
t('GST-free and input-taxed: the whole line, no tax', () => {
  assert.deepStrictEqual([plan(5500, 'gst_free', AU), plan(5500, 'input_taxed', AU)], [{ tax_minor: 0 }, { tax_minor: 0 }]);
});
t('registered with no tax kind, an unknown kind, a reverse or import kind: waits', () => {
  assert.deepStrictEqual([plan(5500, undefined, AU), plan(5500, 'nothing_of_the_pack', AU), plan(5500, 'reverse_charge', AU), plan(5500, 'import', AU)],
    [{ wait: 'RULE_WAIT_NO_TAX_KIND' }, { wait: 'RULE_WAIT_GST' }, { wait: 'RULE_WAIT_GST' }, { wait: 'RULE_WAIT_GST' }]);
});
t('a line before the day the registration began waits; that day and after post', () => {
  const since = facts('AU', 'AUD', { registeredOn: '2026-10-01' });
  assert.deepStrictEqual(plan(5500, 'taxable', since, '2026-09-30'), { wait: 'RULE_WAIT_GST' });
  assert.deepStrictEqual(plan(5500, 'taxable', since, '2026-10-01'), { tax_minor: 500 });
});
t('said not registered: the whole line, with or without a kind; with tax already on the books it waits', () => {
  const out = facts('AU', 'AUD', { registration: 'unregistered' });
  assert.deepStrictEqual([plan(5500, undefined, out), plan(5500, 'taxable', out)], [{ tax_minor: 0 }, { tax_minor: 0 }]);
  assert.deepStrictEqual(plan(5500, 'taxable', Object.assign({}, out, { oldTax: true })), { wait: 'RULE_WAIT_GST' });
});
t('nobody has said, or composition: waits, with or without a kind', () => {
  ['unknown', 'composition'].forEach((registration) => {
    const book = facts('AU', 'AUD', { registration });
    assert.deepStrictEqual([plan(5500, undefined, book), plan(5500, 'taxable', book)], [{ wait: 'RULE_WAIT_GST' }, { wait: 'RULE_WAIT_GST' }], registration);
  });
});
t('NZ keeps no credit back: up to 200.00 posts with its tax, above it waits for the invoice', () => {
  const NZ = facts('NZ', 'NZD');
  assert.deepStrictEqual(plan(20000, 'taxable', NZ), { tax_minor: 2609 });
  assert.deepStrictEqual(plan(20001, 'taxable', NZ), { wait: 'RULE_WAIT_TAX_INVOICE' });
});
t('AE asks a tax invoice at every amount and keeps no credit back: waits', () => {
  assert.deepStrictEqual(plan(10500, 'standard', facts('AE', 'AED')), { wait: 'RULE_WAIT_TAX_INVOICE' });
});
t('a country with several tax heads: waits', () => {
  assert.deepStrictEqual(plan(11800, 'gst_18', facts('IN', 'INR')), { wait: 'RULE_WAIT_GST' });
});
console.log(pass + ' checks passed');
