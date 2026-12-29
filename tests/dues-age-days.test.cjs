/**
 * dues-age-days.test.cjs — GET /dues?list=1: the days of the oldest late bill PER AGE and the bill count of one customer, beside the money per age. Offline, the real engines, no database. Figures by hand.
 * Run: node tests/dues-age-days.test.cjs
 * CARD 16-finance/collections
 */
// @guard
'use strict';
const path = require('path');
const API = path.join(__dirname, '..');
const Engines = require(path.join(API, 'lib', 'books-engines'));
const { billBands, lateDaysByAge } = require(path.join(API, 'lib', 'books-bill-bands'));
const Rows = require(path.join(API, 'lib', 'books-dues-rows'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const bill = (ref, minor, date, due) => ({ party: 'p1', side: 'receivable', ref_kind: 'bill', ref, against_ref: ref, amount_minor: minor, currency: 'AUD', date, due_date: due || null });
const items = [
  bill('OLDEST', 1000, '2026-07-01', '2026-08-01'), /* asOf 27 Dec: 148 days late: over 60 */
  bill('OLD', 500, '2026-09-20', '2026-10-20'), /* 68 days: over 60 too */
  bill('MID', 400, '2026-10-10', '2026-11-10'), /* 47 days: 31 to 60 */
  bill('YOUNG', 300, '2026-11-15', '2026-12-15'), /* 12 days: up to 30 */
  bill('YOUNGER', 200, '2026-11-20', '2026-12-20'), /* 7 days: up to 30 */
  bill('AHEAD', 100, '2026-12-20', '2027-01-20') /* not due */
];
const docs = Object.values(Engines.receivables().outstanding(items).by_ref);
const asOf = '2026-12-27', none = () => null;
const said = lateDaysByAge(docs, billBands(docs, asOf, none, 'receivable'));
ok('each age says the days of ITS oldest late bill, not the customer\'s oldest', said.age_days.over60 === 148 && said.age_days.d31_60 === 47 && said.age_days.d0_30 === 12, JSON.stringify(said));
ok('every open bill is counted, the one not yet due too', said.bill_count === 6, JSON.stringify(said));
const ahead = lateDaysByAge(docs.filter((doc) => doc.ref === 'AHEAD'), billBands(docs, asOf, none, 'receivable'));
ok('a customer with nothing late has no days in any age', Object.values(ahead.age_days).every((days) => days === null) && ahead.bill_count === 1, JSON.stringify(ahead));
ok('no bill: no days, count 0', lateDaysByAge([], {}).bill_count === 0);

/* the row: only the customers-who-owe page (list=1) gets the two keys */
const dues = Engines.dues(items, asOf, 'receivable', { pack: Engines.packs().packFor('AU'), creditDaysOf: none }); /* the shop's own pack, as the route hands it (CTRY-94): the ageing never guesses a country */
const ctxOf = (query) => ({ req: { query }, asOf, currency: 'AUD', ageOpts: () => ({ creditDaysOf: none }) });
const needs = { by_party: new Map() };
const row = (query, role) => Rows.partyRow(ctxOf(query), role, 'p1', dues, docs, needs);
ok('list=1, customer: the days per age and the count', row({ list: '1' }, 'debtors').age_days.d31_60 === 47 && row({ list: '1' }, 'debtors').bill_count === 6);
ok('without list=1 the row has neither key', !('age_days' in row({}, 'debtors')) && !('bill_count' in row({}, 'debtors')));
ok('the supplier side never has them', !('age_days' in row({ list: '1' }, 'creditors')));

console.log('\n' + (fail ? 'FAIL ' : 'PASS ') + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
