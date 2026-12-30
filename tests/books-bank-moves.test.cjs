/**
 * tests/books-bank-moves.test.cjs — the bank's four lines per period, from the trial balance's own figures.
 * OWNER cb-reports
 */
'use strict';
// @guard
const assert = require('assert');
const series = require('../lib/books-tb-series');
const { columnsOf } = require('../lib/books-bank-moves');

const moved = (openingDr, openingCr, dr, cr) => ({ opening_dr_minor: openingDr, opening_cr_minor: openingCr, period_dr_minor: dr, period_cr_minor: cr });
const figures = { '2025-07-01': new Map([['1010', moved(0, 0, 1000, 400)]]), '2025-10-01': new Map([['1010', moved(600, 0, 0, 900)]]), '2026-10-01': new Map() };
const asked = [];
series.periodOf = async (Books, handle, entity, { from }) => {
  asked.push(from);
  return { figures: figures[from] };
};
const chart = [{ code: '1010', name: 'Bank', role: 'bank', is_group: false }, { code: '4000', name: 'Sales', role: 'sales', is_group: false }];
const Books = { ledgerCtx: async () => ({ chart }) };
const spans = [{ from: '2025-04-01', to: '2025-06-30' }, { from: '2025-07-01', to: '2025-09-30' }, { from: '2025-10-01', to: '2025-12-31' }, { from: '2026-10-01', to: '2026-12-31', partial: true }];

(async () => {
  const answer = await columnsOf(Books, {}, 'shop', { spans, booksStart: '2025-07-01', currency: 'AUD' });
  assert.deepStrictEqual(asked, ['2025-07-01', '2025-10-01', '2026-10-01'], 'a period before the books is never read');
  assert.deepStrictEqual(answer.accounts.map((account) => account.code), ['1010'], 'bank ledgers only');
  const lines = Object.fromEntries(answer.accounts[0].lines.map((line) => [line.key, line]));
  assert.deepStrictEqual(lines.opening.figures_minor, [null, 0, 600, 0]);
  assert.deepStrictEqual(lines.in.figures_minor, [null, 1000, 0, 0]);
  assert.deepStrictEqual(lines.out.figures_minor, [null, 400, 900, 0]);
  assert.deepStrictEqual(lines.closing.figures_minor, [null, 600, -300, 0], 'an overdrawn bank reads below zero');
  assert.deepStrictEqual(lines.closing.change_minor, [null, null, -900, null], 'no change beside a period before the books, or for one still running');
  assert.strictEqual(answer.columns[0].before_books, true);
  assert.ok(answer.columns[3].change_why, 'the running period says why it has no change');
  series.periodOf = async () => {
    throw new Error('database unavailable');
  };
  await assert.rejects(columnsOf(Books, {}, 'shop', { spans, booksStart: '2025-07-01', currency: 'AUD' }), /unavailable/, 'a read that is down fails closed: no half table');
  console.log('ok books-bank-moves');
})().catch((failure) => {
  console.error(failure);
  process.exitCode = 1;
});
