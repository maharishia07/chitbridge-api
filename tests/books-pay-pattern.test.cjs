'use strict';
// @guard
/**
 * tests/books-pay-pattern.test.cjs — Journey 11/12: how a customer pays (lib/books-pay-pattern). Pure node on the engine, no database.
 * Hand-computed: invoice B1 due 10 Oct paid 20 Oct = 10 days late; B2 due 1 Nov paid 30 Oct = 2 days early (-2); B3 due 1 Dec, still open on 11 Dec = 10 days late (billBands).
 */
const assert = require('assert');
const E = require('../lib/books-engines');
const PP = require('../lib/books-pay-pattern');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (err) { console.error('  XX  ' + name + '\n' + (err && err.stack)); process.exitCode = 1; } };
const PARTY = 'p-rata', pack = E.packs().packFor('NZ');
let next = 0;
const base = { party_id: PARTY, side: 'receivable', currency: 'NZD' };
const bill = (ref, amount, doc, due) => E.itemOf(Object.assign({ item_id: ++next, ref_kind: 'bill', ref, against_ref: ref, amount_minor: amount, doc_date: doc, due_date: due, created_at: doc }, base));
const pay = (ref, amount, day) => E.itemOf(Object.assign({ item_id: ++next, ref_kind: 'advance', ref, against_ref: ref, amount_minor: -amount, doc_date: day, due_date: day, created_at: day }, base));
const half = (payRef, againstRef, minor, day) => E.itemOf(Object.assign({ item_id: ++next, ref_kind: 'allocation', ref: payRef, against_ref: againstRef, amount_minor: minor, doc_date: day, due_date: day, created_at: day }, base));
const alloc = (payRef, billRef, amount, day) => [half(payRef, billRef, -amount, day), half(payRef, payRef, amount, day)]; /* an allocation is two halves that pair off: the bill's and the payment's own */
const items = [bill('B1', 10000, '2026-09-10', '2026-10-10'), bill('B2', 20000, '2026-10-01', '2026-11-01'), bill('B3', 30000, '2026-11-01', '2026-12-01'),
  pay('P1', 10000, '2026-10-20'), ...alloc('P1', 'B1', 10000, '2026-10-20'), pay('P2', 20000, '2026-10-30'), ...alloc('P2', 'B2', 20000, '2026-10-30')];
const dues = E.dues(items, '2026-12-11', 'receivable', { pack, creditDaysOf: () => null });
const mine = PP.patternsOf(dues, { asOf: '2026-12-11', creditDaysOf: () => null, side: 'receivable', openByRef: dues.open.by_ref }).get(PARTY);
t('paid bills carry the days after due: B1 +10, B2 -2 (oldest paid first)', () => assert.deepStrictEqual(mine.paid.map((bill) => [bill.ref, bill.days_late]), [['B1', 10], ['B2', -2]]));
t('the open bill carries billBands own days late: B3 due 1 Dec, read 11 Dec = 10', () => assert.deepStrictEqual(mine.open.map((bill) => [bill.ref, bill.days_late]), [['B3', 10]]));
t('usual days = mean of +10 and -2 = 4, and the tone is on_time (worst open 10 is not above 4 + 14)', () => assert.deepStrictEqual([mine.usual_days, mine.tone], [4, 'on_time']));
t('tone: no paid bill = no_history; worst open 30 over a usual 4 = well_beyond; later half 5 days slower = drifting', () => {
  assert.strictEqual(PP.toneOf([], 40), 'no_history');
  assert.strictEqual(PP.toneOf([2, 6], 30), 'well_beyond');
  assert.strictEqual(PP.toneOf([0, 1, 6, 7], null), 'drifting');
  assert.strictEqual(PP.toneOf([0, 1, 0, 1], 3), 'on_time');
});
t('a bill covered only by a receipt on account (no dated allocation) has no payment day: it is in no pattern row', () => {
  const only = E.dues([bill('B9', 5000, '2026-10-01', '2026-10-10'), pay('P9', 5000, '2026-10-12')], '2026-12-11', 'receivable', { pack, creditDaysOf: () => null });
  const got = PP.patternsOf(only, { asOf: '2026-12-11', creditDaysOf: () => null, side: 'receivable', openByRef: only.open.by_ref }).get(PARTY);
  assert.deepStrictEqual([got ? got.paid.length : 0], [0]);
});
t('refusal path: the supplier side is never answered a pattern (a cost figure): books-party-bills and books-dues answer one only on the receivable side', () => {
  const fs = require('fs'), path = require('path');
  assert.ok(/sideWord !== 'receivable'\) return \{\}/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-party-bills.js'), 'utf8')), 'the bills page refuses a payable side');
  assert.ok(/role === 'debtors' \? PayPattern/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-dues.js'), 'utf8')), 'the dues list reads debtors only');
});
t('fail closed: a bill with no dated allocation (the engine view holds none) is never counted as paid, and an empty party is no_history, never on_time', () => {
  const closed = PP.patternOf([], []);
  assert.deepStrictEqual([closed.tone, closed.usual_days, closed.paid_count], ['no_history', null, 0]);
  const noView = { outstanding: dues.outstanding, open: { by_ref: dues.open.by_ref, view: { allocations: [] } } };
  const none = PP.patternsOf(noView, { asOf: '2026-12-11', creditDaysOf: () => null, side: 'receivable', openByRef: noView.open.by_ref }).get(PARTY);
  assert.strictEqual(none.paid.length, 0);
});
t('GUARD: /dues and the party bills page read the pattern through lib/books-pay-pattern only (no second days-late sum)', () => {
  const fs = require('fs'), path = require('path');
  ['books-dues.js', 'books-party-bills.js'].forEach((file) => assert.ok(/books-pay-pattern/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8')), file));
});
t('SIT 10 Dec (hand check): /dues?pattern=1 reads the settled bills too (every row, debtors only), so the Receivables box and the customer page say the same', () => {
  const fs = require('fs'), path = require('path'), lib = (file) => fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8');
  assert.ok(/ctx\.pattern && account\.role === 'debtors'\)/.test(lib('books-dues.js')), 'the dues side items ask for every row when a pattern is asked');
  assert.ok(/!everyRow/.test(lib('books-side-items.js')) && /everyRow\)/.test(lib('books-side-items.js')), 'the one chooser (books-side-items) takes everyRow');
});
t('SIT 10 Dec (hand check): the earlier returns skip a period that ended before the books began (no phantom overdue return)', () => {
  const text = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'books-cashflow-return.js'), 'utf8');
  assert.ok(/!require\('\.\/books-start'\)\.isBefore\(item\.end, booksStart\)/.test(text), 'earlierReturns filters by the books start');
});
console.log('  ' + pass + ' checks');
