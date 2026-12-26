'use strict';
// @guard
/**
 * books-credit-calendar.test.cjs - lib/books-credit-calendar.js: each open customer bill on its due day, its age band, and the day and month totals the pages show.
 * Unit per rule · the refusal path (who gets no calendar) · fail closed (a settled bill and an unknown party) · pure, the real engines, no database. Run: node tests/books-credit-calendar.test.cjs
 * CARD 21-compliance-attestation-and-trade/README
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
const Engines = require(path.join(API, 'lib', 'books-engines'));
const Calendar = require(path.join(API, 'lib', 'books-credit-calendar'));

let passed = 0, failed = 0;
function ok(name, run) {
  try { run(); passed++; console.log('  ok   ' + name); } catch (err) { failed++; console.log('  FAIL ' + name + ' - ' + err.message); }
}

/* Hand case, as at 26 Dec 2026, terms 30 days, amounts in minor units.
 *   A p1 10000 due 12 Nov (44 days late: 31-60)      G p2 100 due 12 Nov (the same day, another customer)
 *   E p1  5000 due 01 Oct (86 days late: over 60)    F p1 700 due 16 Dec (10 days late: 0-30)
 *   B p1 20000 due 26 Dec (today: 0-30, not late)    C p1 30000 due 05 Jan (not yet due, within 30 days)
 *   D p1 40000 due 01 Mar (later than 30 days)       all open = 105800; late = A + E + F + G = 4 bills, 15800 */
const AS_OF = '2026-12-26';
const bill = (party, ref, minor, due) => ({ party, side: 'receivable', ref_kind: 'bill', ref, against_ref: ref, amount_minor: minor, currency: 'AUD', date: '2026-09-01', due_date: due });
const docsOf = (items) => { const by = Engines.receivables().outstanding(items).by_ref; return Object.keys(by).map((ref) => by[ref]); };
const docs = docsOf([bill('p1', 'A', 10000, '2026-11-12'), bill('p2', 'G', 100, '2026-11-12'), bill('p1', 'E', 5000, '2026-10-01'), bill('p1', 'F', 700, '2026-12-16'),
  bill('p1', 'B', 20000, AS_OF), bill('p1', 'C', 30000, '2027-01-05'), bill('p1', 'D', 40000, '2027-03-01')]);
const names = new Map([['p1', { name: 'Quartz Line Pty', nickname: 'Quartz' }]]);
const answer = Calendar.calendarOf(docs, AS_OF, () => 30, 'AUD', names);
const one = (amount) => answer.bills.find((found) => found.amount_minor === amount);

ok('unit-per-rule: every open bill due up to 30 days ahead stands on its own due day, earliest first; a later one is in one figure', () => {
  assert.strictEqual(answer.until, '2027-01-25');
  assert.deepStrictEqual(answer.bills.map((found) => found.due), ['2026-10-01', '2026-11-12', '2026-11-12', '2026-12-16', '2026-12-26', '2027-01-05']);
  assert.deepStrictEqual(answer.later, { count: 1, amount_minor: 40000 });
  assert.strictEqual(answer.total_minor, 105800);
});
ok('unit-per-rule: late is past the due day; a bill due today is not late', () => {
  assert.deepStrictEqual(answer.late, { count: 4, amount_minor: 15800 });
  assert.strictEqual(one(20000).late, false);
});
ok('unit-per-rule: each bill says its own age band; a bill not yet due says none', () => {
  assert.deepStrictEqual([5000, 10000, 700, 20000, 30000].map((amount) => one(amount).age), ['over_60', '31_60', 'up_to_30', 'up_to_30', null]);
});
ok('unit-per-rule: day and month totals for all late bills and for each age; the 0-30 totals hold today\'s bill, the late totals do not', () => {
  assert.deepStrictEqual(answer.sums, {
    late: { '2026-10-01': 5000, '2026-10': 5000, '2026-11-12': 10100, '2026-11': 10100, '2026-12-16': 700, '2026-12': 700 },
    over_60: { '2026-10-01': 5000, '2026-10': 5000 },
    '31_60': { '2026-11-12': 10100, '2026-11': 10100 },
    up_to_30: { '2026-12-16': 700, '2026-12-26': 20000, '2026-12': 20700 }
  });
});
ok('unit-per-rule: the shown name is the nickname', () => assert.strictEqual(one(5000).name, 'Quartz'));
ok('fail closed: a party with no name kept says none; a settled bill is on no day and in no total', () => {
  assert.strictEqual(one(100).name, null);
  const settled = Calendar.calendarOf([Object.assign({}, docs[0], { outstanding_minor: 0 })], AS_OF, () => 30, 'AUD', names);
  assert.deepStrictEqual([settled.bills, settled.total_minor, settled.sums.late], [[], 0, {}]);
});
ok('refusal path: no calendar without by_day, without the finance view, or on the supplier side', () => {
  assert.strictEqual(Calendar.asks({ by_day: '1', side: 'customer' }, true), true);
  assert.strictEqual(Calendar.asks({ by_day: '1', side: 'customer' }, false), false);
  assert.strictEqual(Calendar.asks({ by_day: '1', side: 'supplier' }, true), false);
  assert.strictEqual(Calendar.asks({ side: 'customer' }, true), false);
  assert.strictEqual(Calendar.forDues(false, {}, AS_OF, names), undefined);
});
ok('GUARD: the Dues read is the one that asks for the calendar', () => {
  assert.ok(/books-credit-calendar/.test(fs.readFileSync(path.join(API, 'lib', 'books-dues.js'), 'utf8')), 'books-dues no longer asks the calendar');
});
console.log('books-credit-calendar: ' + passed + ' passed, ' + failed + ' failed');
process.exitCode = failed ? 1 : 0;
