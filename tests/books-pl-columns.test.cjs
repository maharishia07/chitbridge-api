/**
 * books-pl-columns.test.cjs — P-14: the P&L split into months / quarters (lib/books-pl-columns). Pure: no database.
 * Holds: the spans tile the range with no gap and no overlap (AU 1 Jul, NZ 1 Apr, a mid-month start), a quarter is three of the pack's own months, the columns of a line add up to its head, and a bad word is refused.
 */
'use strict';
// @guard
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const assert = require('assert');
const PC = require('../lib/books-pl-columns');
const packs = require('../lib/books-engines').packs();
const { addDays } = require('../lib/books-engines');
let pass = 0;
const t = (name, fn) => { fn(); pass++; };
const tiles = (spans, from, to) => spans[0].from === from && spans[spans.length - 1].to === to && spans.every((s, n) => n === 0 || s.from === addDays(spans[n - 1].to, 1));
for (const [country, fyStart] of [['AU', '2026-07-01'], ['NZ', '2026-04-01']]) {
  const pack = packs.packFor(country);
  t(country + ' months from the year start to 5 Dec tile and the last is a part month', () => {
    const spans = PC.spansOf(packs, pack, fyStart, '2026-12-05', 'month');
    assert(tiles(spans, fyStart, '2026-12-05'));
    assert.strictEqual(spans.length, country === 'AU' ? 6 : 9);
    assert.strictEqual(spans[spans.length - 1].to, '2026-12-05');
  });
  t(country + ' quarters are three of the pack months (first quarter ends 3 months after the start)', () => {
    const spans = PC.spansOf(packs, pack, fyStart, '2027-03-31', 'quarter');
    assert(tiles(spans, fyStart, '2027-03-31'));
    assert.strictEqual(spans[0].to, country === 'AU' ? '2026-09-30' : '2026-06-30');
  });
}
t('a range starting mid-month keeps its part month first', () => {
  const spans = PC.spansOf(packs, packs.packFor('AU'), '2026-08-15', '2026-10-10', 'month');
  assert.deepStrictEqual(spans.map((s) => [s.from, s.to]), [['2026-08-15', '2026-08-31'], ['2026-09-01', '2026-09-30'], ['2026-10-01', '2026-10-10']]);
});
t('the columns of a ledger add up to its head figure and a ledger a column does not hold is 0', () => {
  const read = (code, amount) => ({ income: [{ accounts: [{ code, amount_minor: amount }] }], expenses: [] });
  const columns = [{ read: read('4000', 700) }, { read: { income: [], expenses: [] } }, { read: read('4000', 250) }];
  const by = [{ label: 'Sales', accounts: [{ code: '4000' }, { code: '4010' }] }];
  PC.annotateLines(by, columns, 'income', (lines) => [].concat(...lines.map((h) => h.accounts)), 'AUD');
  assert.deepStrictEqual(by[0].accounts[0].columns_minor, [700, 0, 250]);
  assert.deepStrictEqual(by[0].columns_minor, [700, 0, 250]);
  assert.deepStrictEqual(by[0].accounts[1].columns_minor, [0, 0, 0]);
});
t('byKindOf: none asked = null, month and quarter pass, any other word is false', () => {
  assert.deepStrictEqual([undefined, 'month', 'quarter', 'week'].map(PC.byKindOf), [null, 'month', 'quarter', false]);
});
console.log('books-pl-columns: ' + pass + ' passed');
