'use strict';
// @guard
/**
 * books-dues-late.test.cjs - lib/books-dues-late.js is the ONE place that says who is late on a list, how much and in which band:
 * a case per rule, the refusal path, the fail-closed cases, and the guard that the Dues list and Risk & Compliance both keep asking it. Pure.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Late = require(path.join(__dirname, '..', 'lib', 'books-dues-late'));
const Dues = require(path.join(__dirname, '..', 'lib', 'books-dues'));

let passed = 0, failed = 0;
function ok(name, run) {
  try { run(); passed++; console.log('  ok   ' + name); } catch (err) { failed++; console.log('  FAIL ' + name + ' - ' + err.message); }
}
const row = (id, minor, worst, side = 'customer') => ({ party_id: id, side, needs: { overdue_minor: minor }, follow_up: { worst, [worst]: minor } }); /* the bucket holds the money: a list of an age reads it */
const both = { party_id: 'B', side: 'both', sides: { customer: { needs: { overdue_minor: 500 } }, supplier: { needs: { overdue_minor: 900 } } } };

ok('rule: a both-sides party answers with that list\'s own half, never the two added', () => {
  assert.strictEqual(Late.overdueOn(both, 'customer'), 500);
  assert.strictEqual(Late.overdueOn(both, 'supplier'), 900);
  assert.strictEqual(Late.onList(row('a', 1, 'd0_30'), 'supplier'), null);
});
ok('rule: a customer who is also a supplier keeps the customer half\'s age after the two are netted, whichever list was read first', () => {
  const { mergeSides } = require(path.join(__dirname, '..', 'lib', 'books-dues-rows'));
  const half = (side, minor, worst) => ({ party_id: 'B', side, balance_minor: minor, disputed_minor: 0, advance_minor: 0, oldest_due: null, buckets: {}, needs: { overdue_minor: minor }, follow_up: { worst } });
  const customer = () => half('customer', 50000, 'd0_30'), supplier = () => half('supplier', 90000, 'd61_90'); /* 10 days late, 70 days late */
  for (const [into, other] of [[customer(), supplier()], [supplier(), customer()]]) {
    mergeSides(into, other, null, false, 'AUD');
    assert.strictEqual(Late.lateBandOf(into), 'up_to_30');
    assert.deepStrictEqual(Late.lateTotals([into], 'customer', 'AUD'), { count: 1, amount_minor: 50000 });
  }
});
ok('rule: a party\'s days are those of its oldest late bill; a bill not yet due gives none', () => {
  const { lateByParty } = require(path.join(__dirname, '..', 'lib', 'books-bill-bands'));
  const bill = (ref, party) => ({ ref, party });
  const bands = { a: { due_date: '2026-11-14', days_late: 42, overdue: true }, b: { due_date: '2026-11-05', days_late: 51, overdue: true }, c: { due_date: '2027-01-05', days_late: null, overdue: false } };
  const found = lateByParty([bill('a', 'P'), bill('b', 'P'), bill('c', 'Q')], bands);
  assert.deepStrictEqual([found.get('P').oldest_days, found.get('Q').oldest_days], [51, null]);
});
ok('rule: a bill due today has no days late; one due five days ago has five', () => {
  const { withDaysLate } = require(path.join(__dirname, '..', 'lib', 'dues-list-read'));
  const due = (id, minor, oldest_due) => Object.assign(row(id, minor, 'd0_30'), { oldest_due });
  assert.deepStrictEqual(withDaysLate([due('today', 0, '2026-12-26'), due('late', 100, '2026-12-21')], '2026-12-26', 'AUD').map((one) => one.days_late), [null, 5]);
});
ok('rule: the late parties, the most late money first; the count and total over all of them', () => {
  const rows = [row('a', 100, 'd0_30'), row('b', 300, 'd31_60'), row('c', 0, 'd0_30')];
  assert.deepStrictEqual(Late.lateRows(rows, 'customer').map((one) => one.party_id), ['b', 'a']);
  assert.deepStrictEqual(Late.lateTotals(rows, 'customer', 'AUD'), { count: 2, amount_minor: 400 });
});
ok('rule: the band is that of the oldest late bill', () => {
  assert.deepStrictEqual(['d90_plus', 'd61_90', 'd31_60', 'd0_30'].map((worst) => Late.lateBandOf(row('a', 1, worst))), ['over_60', 'over_60', '31_60', 'up_to_30']);
});
ok('rule: ?late= keeps the band asked, any keeps every late one, no ?late leaves the rows', () => {
  const rows = [row('a', 1, 'd0_30'), row('b', 1, 'd90_plus'), row('c', 0, 'd90_plus')];
  assert.deepStrictEqual(Late.lateOnly(rows, 'over_60').map((one) => one.party_id), ['b']);
  assert.deepStrictEqual(Late.lateOnly(rows, 'any').map((one) => one.party_id), ['a', 'b']);
  assert.strictEqual(Late.lateOnly(rows).length, 3);
});
ok('refusal path: a side that is neither, and the late filter without the finance view', () => {
  assert.strictEqual(Late.askRefusal(null, {}, true), 'Pick customer or supplier.');
  assert.strictEqual(Late.askRefusal(['debtors'], { late: 'any' }, false), 'The late filter needs the finance view.');
  assert.strictEqual(Late.askRefusal(['debtors'], { late: 'any' }, true), null);
  assert.strictEqual(Late.askRefusal(['creditors'], { late: 'any', side: 'supplier' }, true), 'The late filter is for customers.');
});
ok('fail closed: a seat without costs gets no count or total; a row with nothing about lateness is not late', () => {
  assert.deepStrictEqual(Late.lateHead([row('a', 1, 'd0_30')], { late: 'any' }, 'AUD', true), { late_count: null, late_total_minor: null, age_count: null, age_total_minor: null });
  assert.strictEqual(Late.lateBandOf({ party_id: 'x', side: 'customer' }), null);
});
ok('GUARD: the Dues list and Risk & Compliance ask this one place and work out no lateness of their own', () => {
  const code = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  for (const name of ['lateRows', 'lateTotals', 'lateBandOf', 'lateHead', 'onList']) assert.strictEqual(Dues[name], Late[name], 'books-dues gives on another ' + name);
  assert.ok(/require\('\.\/books-dues-late'\)/.test(code('lib/books-dues.js')), 'books-dues no longer reads books-dues-late');
  assert.ok(/rows: lateRows\(rows, 'customer'\)/.test(code('lib/books-dues.js')), 'Home and the To do (lateOfCustomers) no longer ask the one rule for late');
  assert.ok(/Dues\.lateTotals\(/.test(code('lib/risk-view.js')) && /Dues\.lateRows\(/.test(code('lib/risk-view.js')), 'risk-view no longer asks the Dues engine');
  assert.ok(/Dues\.lateHead\(/.test(code('routes/books.js')), 'the Dues route no longer says its late head through the Dues engine');
});
console.log('books-dues-late: ' + passed + ' passed, ' + failed + ' failed');
process.exitCode = failed ? 1 : 0;
