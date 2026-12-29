/**
 * books-pl-compare.test.cjs — requirements 14-16 (27 Dec): the P&L's last N periods with the change between them (lib/books-pl-compare, lastSpans). Pure: no database.
 * HAND (AU, year from 1 July): the last 4 quarters to 27 Dec 2026 are Jan-Mar, Apr-Jun, Jul-Sep 2026 and Oct to 27 Dec, the last one partial.
 * Three columns in cents: sales 100000 · 150000 · 30000, rent 40000 · 200000 · 10000, profit 60000 · -50000 · 20000.
 *   B against A: sales +50000 (+5000 bp), rent +160000 (+40000 bp), profit -110000 and no percent (it crossed nil). C is partial: no change, with the reason.
 */
'use strict';
// @guard
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const assert = require('assert');
const PC = require('../lib/books-pl-columns');
const Compare = require('../lib/books-pl-compare');
const packs = require('../lib/books-engines').packs();
let pass = 0;
const t = async (name, fn) => { await fn(); pass++; };
const au = packs.packFor('AU');
const pairs = (spans) => spans.map((s) => [s.from, s.to, !!s.partial]);
const flat = (heads) => [].concat(...(heads || []).map((h) => h.accounts));
const head = (line, code, amount) => ({ line, amount_minor: amount, accounts: [{ code, name: line, amount_minor: amount }] });
const pl = (sales, rent) => ({ total_income_minor: sales, total_expenses_minor: rent, profit_minor: sales - rent, income: [head('Sales', '4000', sales)], expenses: rent ? [head('Rent', '6010', rent)] : [] });
const spans = [{ from: '2026-04-01', to: '2026-06-30' }, { from: '2026-07-01', to: '2026-09-30' }, { from: '2026-10-01', to: '2026-12-27', partial: true }];
const books = (reads) => ({ profitAndLossMonths: async (h, e, asked) => asked.map((span) => reads[span.from]), packOf: () => au });
const READS = { '2026-04-01': pl(100000, 40000), '2026-07-01': pl(150000, 200000), '2026-10-01': pl(30000, 10000) };

(async () => {
  await t('quarters, half years and years: whole periods of the pack, over several years, the running one partial', () => {
    assert.deepStrictEqual(pairs(PC.lastSpans(packs, au, { by: 'quarter', count: 4, last: '2026-12-27' })),
      [['2026-01-01', '2026-03-31', false], ['2026-04-01', '2026-06-30', false], ['2026-07-01', '2026-09-30', false], ['2026-10-01', '2026-12-27', true]]);
    assert.deepStrictEqual(pairs(PC.lastSpans(packs, au, { by: 'half', count: 2, last: '2026-12-31' })), [['2026-01-01', '2026-06-30', false], ['2026-07-01', '2026-12-31', false]]);
    assert.deepStrictEqual(pairs(PC.lastSpans(packs, au, { by: 'year', count: 3, last: '2026-12-27' })),
      [['2024-07-01', '2025-06-30', false], ['2025-07-01', '2026-06-30', false], ['2026-07-01', '2026-12-27', true]]);
    assert.deepStrictEqual(pairs(PC.lastSpans(packs, packs.packFor('NZ'), { by: 'half', count: 1, last: '2026-09-30' })), [['2026-04-01', '2026-09-30', false]]);
  });
  await t('year on year: that same quarter in each of the last years', () => {
    assert.deepStrictEqual(pairs(PC.lastSpans(packs, au, { by: 'quarter', count: 3, last: '2026-09-30', every: 'year' })),
      [['2024-07-01', '2024-09-30', false], ['2025-07-01', '2025-09-30', false], ['2026-07-01', '2026-09-30', false]]);
  });
  await t('the change between columns is the server\'s; none across a part period; no percent across nil; a ledger only a column holds is listed', async () => {
    const columns = await Compare.readLast(books(READS), null, {}, spans, null);
    const answer = { by_line: { income: [head('Sales', '4000', 30000)], expense: [] } };
    const totals = Compare.finishLast(answer, columns, { annotateLines: PC.annotateLines, flat, currency: 'AUD' });
    assert.deepStrictEqual(totals.map((c) => c.income_change_minor), [null, 50000, null]);
    assert.deepStrictEqual(totals.map((c) => c.income_change_bp), [null, 5000, null]);
    assert.deepStrictEqual(totals.map((c) => c.expense_change_bp), [null, 40000, null]);
    assert.deepStrictEqual(totals.map((c) => c.profit_change_minor), [null, -110000, null]);
    assert.deepStrictEqual(totals.map((c) => c.profit_change_bp), [null, null, null]);
    assert.strictEqual(totals[1].expense_share_bp, 13333);
    assert.ok(/part of a period/.test(totals[2].change_why) && totals[2].partial === true && !('read' in totals[2]));
    const rent = answer.by_line.expense[0].accounts[0];
    assert.deepStrictEqual([rent.amount_minor, rent.columns_minor, rent.columns_change_minor], [0, [40000, 200000, 10000], [null, 160000, null]]);
  });
  await t('a period before the books has no figure, never 0; one they began inside is partial', async () => {
    const columns = await Compare.readLast(books(READS), null, {}, spans, '2026-07-15');
    const answer = { by_line: { income: [head('Sales', '4000', 30000)], expense: [] } };
    const totals = Compare.finishLast(answer, columns, { annotateLines: PC.annotateLines, flat, currency: 'AUD' });
    assert.deepStrictEqual([totals[0].before_books, totals[0].income_minor, totals[1].partial], [true, null, true]);
    assert.deepStrictEqual(answer.by_line.income[0].accounts[0].columns_minor, [null, 150000, 30000]);
    assert.deepStrictEqual(totals.map((c) => c.income_change_minor), [null, null, null]);
  });
  await t('refusals are 422 in words; not asked is today\'s answer', () => {
    const ask = (query) => Compare.lastAsk(books({}), { query, books: {} }, '2026-12-27');
    assert.strictEqual(ask({ by: 'quarter' }), null);
    assert.strictEqual(ask({ count: '4' }).refuse.code, 'BY_NEEDED');
    assert.strictEqual(ask({ count: '4', by: 'quarter', from: '2026-07-01' }).refuse.status, 422);
    assert.strictEqual(ask({ count: '2', by: 'month', last: '2027-05-01' }).to, '2026-12-27');
  });
  await t('your own dates over two years, without a count, are still refused (BY_ONE_YEAR)', () => {
    const asked = PC.askOf(books({}), { query: { by: 'quarter' }, books: {} }, { from: '2025-07-01', to: '2026-12-27' }, null);
    assert.strictEqual(asked.refuse.code, 'BY_ONE_YEAR');
  });
  console.log('books-pl-compare: ' + pass + ' passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
