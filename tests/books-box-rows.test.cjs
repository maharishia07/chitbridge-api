// @guard
'use strict';
/**
 * tests/books-box-rows.test.cjs — lib/books-box-rows.js (W-40): withRowLedgers lists the ledgers a return box was read from, and nothing else; returnAnswer copies the engine's figures.
 * OWNS      one case per rule (role match · already-listed skipped · name from row, else chart, else code · code kept as text · input not changed · the answer copies the engine's figures),
 *           the refusal path (a row of another role is refused, never listed) and fail-closed (no rows / no chart / no roles → the list as given, never a throw).
 * CALLED BY scripts/guards.cjs · CI. No database, no engine: pure functions.
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * ⭐ The module lists; it never sums. Nothing here computes a figure.
 * TRACE     docs/one-figure/bas-g1-drill.json
 * CARD      14-accounting/README
 */
const assert = require('assert');
const { withRowLedgers, returnAnswer, unsplitNote } = require('../lib/books-box-rows');

let fail = 0;
const ok = (name, check) => {
  try { check(); console.log('   ok   ' + name); } catch (error) { fail++; console.log('   FAIL ' + name + ' · ' + String(error.message).split('\n')[0]); }
};

const ROLES = ['sales_taxed_other'];
const listed = [{ code: '4000', name: 'Sales' }];
const chart = [{ code: '4290', name: 'Sundry income (chart)' }];
const taxed = (extra) => Object.assign({ code: '4290', role: 'sales_taxed_other' }, extra);

ok('rule: a row of a wanted role adds its ledger, after the listed ones', () => {
  assert.deepStrictEqual(withRowLedgers(listed, ROLES, [taxed({ name: 'Sundry income' })], chart), [{ code: '4000', name: 'Sales' }, { code: '4290', name: 'Sundry income' }]);
});

ok('rule: a listed code is not listed twice (a numeric code matches its text); a code on two rows is listed once', () => {
  assert.strictEqual(withRowLedgers(listed, ROLES, [taxed({ code: 4000 }), taxed(), taxed()], chart).length, 2);
});

ok('rule: the name is the row\'s, else the chart\'s, else the code', () => {
  const rows = [taxed(), taxed({ code: '4999' }), taxed({ code: '4500', name: 'From row' })];
  assert.deepStrictEqual(withRowLedgers([], ROLES, rows, chart).map((item) => item.name), ['Sundry income (chart)', '4999', 'From row']);
});

ok('rule: the code is kept as text', () => {
  assert.strictEqual(withRowLedgers([], ROLES, [taxed({ code: 4290 })], chart)[0].code, '4290');
});

ok('rule: the input list is copied, never edited', () => {
  const before = JSON.stringify(listed);
  withRowLedgers(listed, ROLES, [taxed()], chart);
  assert.strictEqual(JSON.stringify(listed), before);
});

ok('rule: the answer copies the engine\'s payable / refund / net / cite and the period\'s parts, and recomputes nothing', () => {
  const filed = { payable_minor: 5, refund_minor: 0, net_minor: 5, cite: 'c' };
  const out = returnAnswer({ form: 'BAS' }, { asked: 'a', periods: ['p'], period: 'q', stage: 's', boxes: ['b'], notes: ['n'], filed });
  assert.deepStrictEqual(out, { form: 'BAS', asked: 'a', periods: ['p'], period: 'q', stage: 's', boxes: ['b'], payable_minor: 5, refund_minor: 0, net_minor: 5, notes: ['n'], cite: 'c' });
});

ok('refusal path: a row of another role (or with no role) is refused, never listed', () => {
  assert.deepStrictEqual(withRowLedgers(listed, ROLES, [{ code: '5000', role: 'purchases', name: 'Purchases' }, { code: '4290' }], chart), listed);
  assert.deepStrictEqual(withRowLedgers(listed, [], [taxed()], chart), listed);
});

ok('fail-closed: no rows, null rows and chart → the list as given, never a throw', () => {
  assert.deepStrictEqual(withRowLedgers(listed, ROLES, undefined, chart), listed);
  assert.deepStrictEqual(withRowLedgers(listed, ROLES, null, null), listed);
});

ok('fail-closed: no chart and no name → the code stands as the name', () => {
  assert.deepStrictEqual(withRowLedgers([], ROLES, [taxed()], undefined), [{ code: '4290', name: '4290' }]);
});

ok('P1-CLOSE-1217 (rewalk N2): the boxes shown without their lines get ONE plain sentence naming every box, not the same sentence once per box', () => {
  assert.strictEqual(unsplitNote(['G1']), 'The breakdown by account does not add up to box G1, so it is not shown. The amount in each box is not changed by this.');
  const many = unsplitNote(['G1', '9']);
  assert.ok(/to boxes G1 and 9, so it is not shown/.test(many), many);
  assert.strictEqual(unsplitNote(['G1', 'G2', '9']).split('does not add up').length, 2, 'one sentence for three boxes');
});
process.exitCode = fail ? 1 : 0;
