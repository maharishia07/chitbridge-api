/**
 * tests/r6-quarter-signoff.test.cjs — Fable walk AU R6 (28 Nov 2026) P2-8 and P2-13, the api half.
 * HAND: P2-13 a Day book line names its party's own number from the SAME row as its name: P-00001 + "Harbour Cafe Pty Ltd" → party_no "P-00001"; no party → null.
 * HAND: P2-8 a client whose quarter began 2026-10-01 (FY starts July, AU) has its "checked" count NAMED: FY27 Q2 (Oct–Dec 2026), 2026-10-01 to 2026-12-31 — never the overdue Q1 (Jul–Sept) the Due cell says.
 *       A pack with no quarter table names its start and no label (the screen then says "this quarter").
 * Run: node tests/r6-quarter-signoff.test.cjs  (BOOKS_ENGINES_SRC = the engines src)
 */
'use strict';
const assert = require('assert');
const day = require('../lib/books-daybook');
const practice = require('../lib/books-practice');
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log('  ok   ' + name); };
ok('P2-13: a line carries the party number beside the name; no party → null', () => {
  const line = { entry_id: 'e1', entry_no: 'SV/1', code: '1300', account_name: 'Customers', party_id: 'p1', dr_minor: 1000, cr_minor: 0, posting_date: '2026-07-20', event_type: 'sale_bill' };
  const names = new Map([['p1', { name: 'Harbour Cafe Pty Ltd', party_no: 'P-00001' }]]);
  const [entry] = day.entriesOf([line], names, null);
  assert.strictEqual(entry.lines[0].party_no, 'P-00001');
  assert.strictEqual(entry.lines[0].party_name, 'Harbour Cafe Pty Ltd');
  const [bare] = day.entriesOf([Object.assign({}, line, { party_id: null })], names, null);
  assert.strictEqual(bare.lines[0].party_no, null);
});
ok('P2-8: the checked count names its quarter, the pack\'s own label', () => {
  const named = practice.checkedPeriodOf({ country: 'AU', fy_start_month: 7, functional_currency: 'AUD' }, '2026-10-01');
  assert.deepStrictEqual(named, { start: '2026-10-01', end: '2026-12-31', label: 'FY27 Q2 (Oct–Dec 2026)' });
  assert.deepStrictEqual(practice.checkedPeriodOf({ country: 'AU', fy_start_month: 7, functional_currency: 'AUD' }, '2026-07-01').label, 'FY27 Q1 (Jul–Sept 2026)');
  assert.strictEqual(practice.checkedPeriodOf(null, null), null);
  assert.deepStrictEqual(practice.checkedPeriodOf(null, '2026-10-01'), { start: '2026-10-01', end: null, label: null });
});
ok('P2-8: the practice row carries it beside n and of (shape reads checkedPeriodOf)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'books-practice.js'), 'utf8');
  assert.ok(/checked: \{ n: Number\(row\.entries_checked \|\| 0\), of: Number\(row\.entries_of \|\| 0\), period: checkedPeriodOf\(row\.setting, row\.quarter_start\)/.test(src));
});
console.log('\n' + passed + ' passed');
process.exit(0);
