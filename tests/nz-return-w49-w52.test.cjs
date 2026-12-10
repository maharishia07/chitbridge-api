// @guard
'use strict';
/**
 * tests/nz-return-w49-w52.test.cjs — walk 5 Dec 2026, NZ return screens. Offline, no database. Both directions each:
 *   W-51  the return answer carries the pack's period choices for a form that is neither BAS nor VAT201 (NZ), and AU / IN / AE answers are unchanged; the periods before the books start are not listed (every country), kept whole when none would be left
 *   W-52  the books start is the day the owner chose, not the first of its month; the opening's default day reads that one helper
 *   W-50  no pack text that says "not opened / found by search" reaches the Rates line, for EVERY pack
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const regulation = require('../lib/regulation');
const Notes = require('../lib/books-return-notes');
const Reg = require('../lib/books-return-registration');
const Start = require('../lib/books-start');
const Words = require('../lib/screen-words');

const returnsOf = (country) => regulation.packFor(country).returns;

test('W-51: NZ (a form that is not BAS or VAT201) carries the pack choices, with each choice\'s frequency and stagger', () => {
  const out = Notes.withPickers({}, returnsOf('NZ'));
  assert.deepEqual(out.period_choices.map((c) => c.value), ['monthly', '2-monthly-A', '2-monthly-B', '6-monthly']);
  const two = out.period_choices.find((c) => c.value === '2-monthly-A');
  assert.equal(two.frequency, '2-monthly');
  assert.equal(two.stagger, 'A');
  assert.equal(out.period_choices[0].stagger, null);
  assert.equal(out.staggers, undefined);
});
test('W-51: AU (BAS) and AE (VAT201) answers are unchanged: no period_choices', () => {
  assert.equal(Notes.withPickers({}, returnsOf('AU')).period_choices, undefined);
  const ae = Notes.withPickers({}, returnsOf('AE'));
  assert.equal(ae.period_choices, undefined);
  assert.ok(ae.staggers && ae.emirates);
});
test('W-51: no country name in the picker rule (source pin)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/books-return-notes.js'), 'utf8');
  assert.ok(!/'NZ'|"NZ"/.test(src.slice(src.indexOf('function withPickers'))));
});

const handle = (registered_on) => ({ query: async () => ({ rows: [{ registered_on, created: null }] }) });
const table = [
  { period: '2025-Q4', start: '2025-10-01', end: '2025-12-31' },
  { period: '2026-Q1', start: '2026-01-01', end: '2026-03-31' },
  { period: '2026-Q2', start: '2026-04-01', end: '2026-06-30' },
  { period: '2026-Q3', start: '2026-07-01', end: '2026-09-30' }
];
test('W-51: periods wholly before the books start are not listed; the one holding the start stays', async () => {
  const out = await Reg.owedPeriods(handle(null), 'E', table, '2026-05-01');
  assert.deepEqual(out.table.map((p) => p.period), ['2026-Q2', '2026-Q3']);
  assert.equal(out.start, '2026-05-01');
});
test('W-51: no known start keeps the table untouched; a start after every period keeps it whole', async () => {
  assert.deepEqual((await Reg.owedPeriods(handle(null), 'E', table, null)).table, table);
  assert.deepEqual((await Reg.owedPeriods(handle(null), 'E', table, '2027-02-01')).table, table);
});

test('W-52: a first entry in the switch-on month does not move the start before the switch-on day', () => {
  const setting = { country: 'NZ', enabled_at: '2026-12-10T02:00:00Z', timezone: 'UTC' };
  const day = Start.startDay(setting, { start_date: '2026-12-01' });
  assert.equal(day, Start.startDay(setting, null), 'the same day with or without that month\'s entry');
});
test('W-52: an entry in an EARLIER month still moves the start back to that month', () => {
  const setting = { country: 'NZ', enabled_at: '2026-12-10T02:00:00Z', timezone: 'UTC' };
  assert.equal(Start.startDay(setting, { start_date: '2026-10-01' }), '2026-10-01');
});
test('W-52: the opening\'s default day reads books-start.startOf (source pin)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/books-opening.js'), 'utf8');
  assert.ok(/openingDefaultDay/.test(src) && /require\('\.\/books-start'\)\.startOf/.test(src));
});

test('W-50: a research note is refused, never passed to a screen (it fails closed to null); a plain name is kept', () => {
  assert.equal(Words.screenWord('none named: an older ruling … found by search, NOT opened'), null);
  assert.equal(Words.screenWord('RBA or another ATO-accepted rate'), 'RBA or another ATO-accepted rate');
  assert.equal(Words.screenWord(null), null);
});
test('W-50: for EVERY pack, the Rates line carries no research note', () => {
  for (const country of ['IN', 'AU', 'AE', 'NZ']) {
    const rule = Words.fxRuleOf(regulation.packFor(country).fx || {});
    for (const key of Object.keys(rule)) assert.ok(!rule[key] || !Words.RESEARCH_MARKS.test(rule[key]), country + ' ' + key + ': ' + rule[key]);
  }
  assert.equal(Words.fxRuleOf(regulation.packFor('NZ').fx).official_name, null);
});
test('W-50: the route reads the rule through the one door (source pin)', () => {
  assert.ok(/require\('\.\.\/lib\/screen-words'\)/.test(fs.readFileSync(path.join(__dirname, '../routes/books.js'), 'utf8')));
});

test('W-93: the Year close lists only periods that end on or after the day something is owed from; a year wholly before it lists none', async () => {
  const stub = { query: async (sql) => (/entity_governance/.test(sql) ? { rows: [{ registered_on: null, created: null }] } : { rows: [] }) };
  const setting = { country: 'AE', enabled_at: '2026-10-20T02:00:00Z', timezone: 'UTC' };
  const months = (rows) => rows;
  const periods = [{ period: 'a', end: '2025-12-31' }, { period: 'b', end: '2026-03-31' }, { period: 'c', end: '2026-06-30' }];
  const rows = [{ fiscal_year: '2026', period: 3, start_date: '2026-03-01', end_date: '2026-03-31' }];
  const Registration = require('../lib/books-return-registration');
  const startStore = require('../lib/books-start');
  const was = startStore.owedFromOf;
  startStore.owedFromOf = async () => ({ day: '2026-03-01', ground: 'books' });
  try {
    assert.deepEqual((await Registration.owedIn(stub, 'E', setting, months(rows), periods)).map((p) => p.period), ['b', 'c']);
    startStore.owedFromOf = async () => ({ day: '2027-01-01', ground: 'books' });
    assert.deepEqual(await Registration.owedIn(stub, 'E', setting, months(rows), periods), [], 'a year wholly before the start has nothing to close');
    startStore.owedFromOf = async () => ({ day: null, ground: null });
    assert.equal((await Registration.owedIn(stub, 'E', setting, months(rows), periods)).length, 3, 'no known day: unchanged');
  } finally {
    startStore.owedFromOf = was;
  }
});
