'use strict';
// @guard
/**
 * tests/books-tb-periods.test.cjs — requirement 17: the trial balance's last N months, quarters, half years or years as columns (lib/books-tb-series periodsAsked, readPeriods).
 * No database: the day reads are stand-ins, so this holds WHICH days are read, per country year, and that each column is that day's own read. The figures themselves are proved on a server.
 */
const assert = require('./support/counted-assert.cjs');
const Books = require('../lib/books');
const tbSeries = require('../lib/books-tb-series');

/* country → the start of its financial year, shown by the first quarter column of six that end on asOf */
const COUNTRIES = [
  { country: 'AU', asOf: '2026-10-27', first: ['2025-07-01', '2025-09-30'], last: ['2026-10-01', '2026-10-27'] },
  { country: 'IN', asOf: '2026-07-27', first: ['2025-04-01', '2025-06-30'], last: ['2026-07-01', '2026-07-27'] },
  { country: 'NZ', asOf: '2026-07-27', first: ['2025-04-01', '2025-06-30'], last: ['2026-07-01', '2026-07-27'] },
  { country: 'AE', asOf: '2026-04-27', first: ['2025-01-01', '2025-03-31'], last: ['2026-04-01', '2026-04-27'] }
];
const ask = (country, query) => ({ query, books: { country } });

for (const item of COUNTRIES) {
  const spans = tbSeries.periodsAsked(Books, ask(item.country, { count: '6', by: 'quarter' }), item.asOf);
  assert.strictEqual(spans.length, 6, item.country);
  assert.deepStrictEqual([spans[0].from, spans[0].to], item.first, item.country + ' first column');
  assert.deepStrictEqual([spans[5].from, spans[5].to], item.last, item.country + ' last column');
  assert.strictEqual(spans[5].partial, true, item.country + ': the running quarter says so');
}

/* half years and years follow the shop's own year; year on year is the same quarter a year earlier */
const halves = tbSeries.periodsAsked(Books, ask('AU', { count: '2', by: 'half' }), '2026-06-30');
assert.deepStrictEqual(halves.map((span) => span.to), ['2025-12-31', '2026-06-30']);
const years = tbSeries.periodsAsked(Books, ask('AU', { count: '3', by: 'year' }), '2026-06-30');
assert.deepStrictEqual(years.map((span) => span.to), ['2024-06-30', '2025-06-30', '2026-06-30']);
const yoy = tbSeries.periodsAsked(Books, ask('AU', { count: '2', by: 'quarter', every: 'year' }), '2026-09-30');
assert.deepStrictEqual(yoy.map((span) => span.to), ['2025-09-30', '2026-09-30']);

assert.strictEqual(tbSeries.periodsAsked(Books, ask('AU', {}), '2026-06-30'), null, 'no count: the trial balance as before');
assert.strictEqual(tbSeries.periodsAsked(Books, undefined, '2026-06-30'), null);
assert.throws(() => tbSeries.periodsAsked(Books, ask('AU', { count: '4' }), '2026-06-30'), (err) => err.status === 422);
assert.throws(() => tbSeries.periodsAsked(Books, ask('AU', { count: '4', by: 'month', from: '2026-01-01' }), '2026-06-30'), (err) => err.status === 422);

/* each column is that day's own read; a period that ends before the books start is not read and has no figures */
async function columns() {
  const read = [];
  const bank = { '2025-09-30': 1200000, '2025-12-31': 1400000 }; /* minor units */
  const standIn = Object.assign({}, Books, {
    lineRows: async () => [],
    trialBalance: async (handle, entity, day) => {
      read.push(day);
      return { rows: [{ code: '1500', debit_minor: bank[day], credit_minor: 0 }], total_dr_minor: bank[day], total_cr_minor: bank[day], balanced: true };
    }
  });
  const spans = tbSeries.periodsAsked(Books, ask('AU', { count: '3', by: 'quarter' }), '2025-12-31');
  const out = await tbSeries.readPeriods(standIn, {}, 'entity', { spans, booksStart: '2025-07-01', shared: { pack: Books.packOf({ country: 'AU' }) }, currency: 'AUD', nowRows: [{ code: '1500' }] });
  assert.deepStrictEqual(read, ['2025-09-30', '2025-12-31'], 'the quarter before the books is not read');
  assert.deepStrictEqual(out.months.get('1500'), [null, 1200000, 1400000]);
  assert.strictEqual(out.series[0].before_books, true);
  assert.deepStrictEqual([out.series[1].from, out.series[1].as_at], ['2025-07-01', '2025-09-30']);
  const none = await tbSeries.readPeriods(standIn, {}, 'entity', { spans, booksStart: '2026-07-01', shared: { pack: Books.packOf({ country: 'AU' }) }, currency: 'AUD', nowRows: [] });
  assert.ok(none.series.every((entry) => entry.before_books), 'all before the books: nothing read, nothing shown as 0');
}

columns()
  .then(() => console.log('books-tb-periods: ok'))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
