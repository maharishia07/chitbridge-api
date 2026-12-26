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
  const line = { entry_id: 'e1', entry_no: 'SV/1', code: '1300', account_name: 'Customers', party_id: 'p1', currency: 'AUD', dr_minor: 1000, cr_minor: 0, posting_date: '2026-07-20', event_type: 'sale_bill' };
  const names = new Map([['p1', { name: 'Harbour Cafe Pty Ltd', party_no: 'P-00001' }]]);
  const [entry] = day.entriesOf([line], names, null);
  assert.strictEqual(entry.lines[0].party_no, 'P-00001');
  assert.strictEqual(entry.lines[0].party_name, 'Harbour Cafe Pty Ltd');
  const [bare] = day.entriesOf([Object.assign({}, line, { party_id: null })], names, null);
  assert.strictEqual(bare.lines[0].party_no, null);
});
ok('P2-8: the checked count names its quarter, the pack\'s own label', () => {
  const named = practice.checkedPeriodOf({ country: 'AU', fy_start_month: 7, functional_currency: 'AUD' }, '2026-10-01');
  assert.deepStrictEqual(named, { start: '2026-10-01', end: '2026-12-31', label: 'FY27 Q2 (Oct–Dec 2026)', follows: 'quarter' });
  assert.deepStrictEqual(practice.checkedPeriodOf({ country: 'AU', fy_start_month: 7, functional_currency: 'AUD' }, '2026-07-01').label, 'FY27 Q1 (Jul–Sept 2026)');
  assert.strictEqual(practice.checkedPeriodOf(null, null), null);
  assert.deepStrictEqual(practice.checkedPeriodOf(null, '2026-10-01'), { start: '2026-10-01', end: null, label: null, follows: 'quarter' });
});
ok('P2-8: the practice row carries it beside n and of (shape reads checkedPeriodOf)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'books-practice.js'), 'utf8');
  assert.ok(/checked: \{ n: Number\(row\.entries_checked \|\| 0\), of: Number\(row\.entries_of \|\| 0\), period: row.checked_period !== undefined/.test(src));
});
ok('item8: with Q1 overdue the checked count FOLLOWS Q1, label and window from the one resolver', () => {
  const setting = { country: 'AU', fy_start_month: 7, functional_currency: 'AUD' };
  const month = (period, end, status) => ({ fiscal_year: 'FY27', period, end_date: end, status, before_books: false });
  const rows = [month(1, '2026-07-31', 'open'), month(2, '2026-08-31', 'open'), month(3, '2026-09-30', 'open'), month(4, '2026-10-31', 'open')];
  const follows = practice.checkedPeriodOf(setting, '2026-10-01', '2026-11-28', rows);
  assert.deepStrictEqual(follows, { start: '2026-07-01', end: '2026-09-30', label: 'FY27 Q1 (Jul–Sept 2026)', follows: 'overdue' });
  const overdue = practice.oldestOverdueOf(require('../lib/books').packOf(setting), '2026-11-28', rows);
  assert.strictEqual(follows.label, overdue.label, 'the count and the Due cell name the SAME period');
  assert.notStrictEqual(follows.start, '2026-10-01', 'not the calendar quarter');
  const locked = (reason) => rows.map((row) => Object.assign({}, row, row.period <= 3 ? { status: 'hard_locked', reason } : { status: 'open' }));
  assert.strictEqual(practice.checkedPeriodOf(setting, '2026-10-01', '2026-11-28', locked('Year close FY27')).follows, 'quarter', 'nothing overdue: the calendar quarter');
  assert.strictEqual(practice.checkedPeriodOf(setting, '2026-10-01', '2026-11-28', locked(null)).follows, 'overdue', 'ACC-648: locked by hand is not closed, Q1 stays overdue');
  const shaped = practice.shape({ setting, month_rows: rows, quarter_start: '2026-10-01', entries_checked: 2, entries_of: 3, checked_period: follows }, { granted_at: null, expires_at: null }, null, '2026-11-28', null);
  assert.strictEqual(shaped.checked.period.label, shaped.bas.overdue.label, 'the row: count label = overdue label');
});
ok('item8: the count window is the resolver window (addMarks reads period.start / period.end)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'books-practice-marks.js'), 'utf8'); /* the marks read moved here (FIRM LIST 3 Dec) */
  assert.ok(/from = period \? period\.start/.test(src) && /period\.end < today \? period\.end : today/.test(src));
});
console.log('\n' + passed + ' passed');
process.exit(0);ok('item8: with Q1 overdue the checked count FOLLOWS Q1, label and window from the one resolver', () => {
  const setting = { country: 'AU', fy_start_month: 7, functional_currency: 'AUD' };
  const month = (period, end, status) => ({ fiscal_year: 'FY27', period, end_date: end, status, before_books: false });
  const rows = [month(1, '2026-07-31', 'open'), month(2, '2026-08-31', 'open'), month(3, '2026-09-30', 'open'), month(4, '2026-10-31', 'open')];
  const follows = practice.checkedPeriodOf(setting, '2026-10-01', '2026-11-28', rows);
  assert.deepStrictEqual(follows, { start: '2026-07-01', end: '2026-09-30', label: 'FY27 Q1 (Jul–Sept 2026)', follows: 'overdue' });
  const overdue = practice.oldestOverdueOf(require('../lib/books').packOf(setting), '2026-11-28', rows);
  assert.strictEqual(follows.label, overdue.label, 'the count and the Due cell name the SAME period');
  assert.notStrictEqual(follows.start, '2026-10-01', 'not the calendar quarter');
  const closed = rows.map((row) => Object.assign({}, row, { status: row.period <= 3 ? 'hard_locked' : 'open' }));
  assert.strictEqual(practice.checkedPeriodOf(setting, '2026-10-01', '2026-11-28', closed).follows, 'quarter', 'nothing overdue: the calendar quarter');
  const shaped = practice.shape({ setting, month_rows: rows, quarter_start: '2026-10-01', entries_checked: 2, entries_of: 3, checked_period: follows }, { granted_at: null, expires_at: null }, null, '2026-11-28', null);
  assert.strictEqual(shaped.checked.period.label, shaped.bas.overdue.label, 'the row: count label = overdue label');
});
ok('item8: the count window is the resolver window (addMarks reads period.start / period.end)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'books-practice-marks.js'), 'utf8'); /* the marks read moved here (FIRM LIST 3 Dec) */
  assert.ok(/from = period \? period\.start/.test(src) && /period\.end < today \? period\.end : today/.test(src));
});

