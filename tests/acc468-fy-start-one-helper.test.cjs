// @guard
/**
 * tests/acc468-fy-start-one-helper.test.cjs — ACC-468: ONE financial-year start per shop (DECISIONS 2026-12-06).
 * Proves: the resolver order (books setting, else registration, else pack, never a default); setting 7 + governance 4 → the books follow 7;
 * an NZ shop's 4010 year to date at 5 Dec 2026 starts 1 Apr 2026 whichever reader asks (ledger fyStart, report period, packOf), a month-1 shop 1 Jan, and the
 * hand-computed sum from that day is the carried total; the day arithmetic that now stands on accounts-packs fyRange gives the old answer for every month,
 * so a locked or lodged range (books-period-lock reads fiscalYearOf on the same pack) does not move.
 */
'use strict';
const assert = require('assert');
const { fyMonthOf } = require('../lib/books-fy-month');
const Books = require('../lib/books');
const ReportPeriod = require('../lib/books-report-period');
const Daybook = require('../lib/books-daybook');
const Regulation = require('../lib/regulation');

/* 1 · the order (fail-closed: no month stated anywhere → null, the caller refuses) */
const NZ = Regulation.packFor('NZ'), AE = Regulation.packFor('AE');
assert.strictEqual(fyMonthOf({ pack: NZ }), 4, 'NZ pack alone: 1 April');
assert.strictEqual(fyMonthOf({ country: 'AE', governance: { fy_start_month: 4, setup_source: { fy_country: 'AE' } }, pack: AE }), 4, 'a registration answer stamped for this country beats the pack');
assert.strictEqual(fyMonthOf({ country: 'AU', governance: { fy_start_month: 4, setup_source: { fy_country: 'IN' } }, pack: Regulation.packFor('AU') }), 7, 'an answer stamped for another country falls to the pack');
assert.strictEqual(fyMonthOf({ country: 'AU', governance: { fy_start_month: 4, setup_source: {} }, pack: Regulation.packFor('AU') }), 4, 'an unstamped answer (saved before the stamp) counts, as it always did');
const { stampedMonthOf, stampedSource } = require('../lib/books-fy-month');
assert.deepStrictEqual(stampedSource({ tax: 'typed' }, 'IN', 4), { tax: 'typed' }, 'a month equal to the country pack month is saved with no stamp (the save reads as before)');
assert.deepStrictEqual(stampedSource({ tax: 'typed' }, 'AU', 1), { tax: 'typed', fy_country: 'AU' }, 'a CHOSEN month is stamped with its country');
assert.strictEqual(stampedMonthOf({ fy_start_month: 4, setup_source: {} }, 'AU'), null, 'enable() lays an unstamped month never (CS2: the pack stands)');
assert.strictEqual(stampedMonthOf({ fy_start_month: 4, setup_source: { fy_country: 'IN' } }, 'AU'), null, '…nor one stamped for another country');
assert.strictEqual(stampedMonthOf({ fy_start_month: 1, setup_source: { fy_country: 'AU' } }, 'AU'), 1, '…but one stamped for this country');
assert.strictEqual(fyMonthOf({ country: 'AU', governance: { fy_start_month: 1, setup_source: { fy_country: 'AU' } }, pack: Regulation.packFor('AU') }), 1, 'stamped AU on an AU shop: the registration month counts');
assert.strictEqual(fyMonthOf({ governance: { fy_start_month: 4, fy_country: 'AE' }, pack: AE }), 4, 'no country given: a month stamped for any country is read as held');
assert.strictEqual(fyMonthOf({ country: 'NZ', setting: { fy_start_month: 7 }, governance: { fy_start_month: 4, fy_country: 'NZ' }, pack: NZ }), 7, 'setting 7, governance 4 → the books follow 7');
assert.strictEqual(fyMonthOf({ setting: { fy_start_month: null }, governance: {}, pack: null }), null, 'nobody says → null, never a default');
assert.strictEqual(fyMonthOf({ setting: { fy_start_month: 13 } }), null, 'out of range is not a month');
assert.strictEqual(Books.packOf({ country: 'NZ', fy_start_month: 7 }).fy_start_month, 7, 'books.packOf follows the books setting');
assert.strictEqual(Books.packOf({ country: 'NZ' }).fy_start_month, 4, 'books.packOf: no month on the setting → the pack');

/* 2 · the NZ 4010 business run, hand-computed: income lines (minor units) through 2026 */
const lines = [['2026-01-10', 10000], ['2026-02-20', 20000], ['2026-03-31', 30000], ['2026-04-01', 40000], ['2026-07-15', 50000], ['2026-12-05', 60000], ['2026-12-06', 70000]];
const sumFrom = (from, to) => lines.filter(([d]) => d >= from && d <= to).reduce((n, [, m]) => n + m, 0);
const today = '2026-12-05';
for (const [month, start, expected] of [[4, '2026-04-01', 150000], [1, '2026-01-01', 210000]]) {
  const req = { books: { country: 'NZ', fy_start_month: month } };
  assert.strictEqual(Daybook.fyStart(req, today), start, 'ledger and TB open at ' + start);
  assert.strictEqual(ReportPeriod.periodOf({ preset: 'ytd' }, today, month).from, start, 'P&L year to date opens at ' + start);
  assert.strictEqual(ReportPeriod.fyStartOf(today, month), start, 'the report-period helper opens at ' + start);
  assert.strictEqual(sumFrom(start, today), expected, '4010 year to date from ' + start + ' = hand sum ' + expected);
}

/* 3 · fyStartOf stands on accounts-packs fyRange and gives the old arithmetic's answer for every month and day */
const old = (day, m) => (Number(day.slice(5, 7)) >= m ? Number(day.slice(0, 4)) : Number(day.slice(0, 4)) - 1) + '-' + String(m).padStart(2, '0') + '-01';
let checked = 0;
for (let m = 1; m <= 12; m++) {
  for (const day of ['2025-12-31', '2026-01-01', '2026-03-31', '2026-04-01', '2026-06-30', '2026-07-01', '2026-12-05']) {
    assert.strictEqual(ReportPeriod.fyStartOf(day, m), old(day, m), day + ' month ' + m);
    checked++;
  }
}
/* the stamp is the resolver's, never an API word: the answer's `source` keeps the field words only (response shape unchanged) */
const { setupSourceOf_ } = require('../lib/country-setup');
assert.deepStrictEqual(setupSourceOf_({ setup_source: { fy_start_month: 'typed', fy_country: 'AE' } }), { fy_start_month: 'typed' }, 'fy_country is stripped from source');
assert.deepStrictEqual(setupSourceOf_({ setup_source: { fy_country: 'AE' } }), {}, 'a row with only the stamp answers {} as a row with no words did');
assert.deepStrictEqual(setupSourceOf_(null), {}, 'no governance row answers {}');
console.log('acc468-fy-start: ok · ' + (checked + 22) + ' checks');
