// @guard
'use strict';
/**
 * tests/books-engines.test.cjs — lib/books-engines.js addDays (and addYears beside it) and packs(): the one calendar-day step and the one door to the country packs.
 *
 * OWNS      hand-counted cases for two helpers the books files call everywhere. The rule is each helper's what-line in lib/books-engines.js:
 *           addDays(day, k) = "the calendar day k days from day (a date column or 'YYYY-MM-DD'), as 'YYYY-MM-DD', on the UTC calendar, the same answer in every zone";
 *           addYears(day, n) = "the same calendar day n years on; 29 Feb into a common year is 28 Feb";
 *           packs() = the accounts-packs engine whose packFor fills the legacy fy_start_month from fiscalYear.startMonth when a pack lacks it, rebuilt when the engine changes.
 * CALLED BY .github/workflows/ci.yml (the offline @guard set, scripts/guards-discover.cjs)
 * FLOW      a day string or a stand-in engine ──▶ books-engines ──▶ compared with the day / month worked on a calendar HERE. No database, no network (the engine is injected, then reset).
 * CARD      14-accounting/README
 *
 * THE HAND COUNT (calendar days):
 *   month end   31 Jan 2026 + 1 = 1 Feb 2026 ;  28 Feb 2026 + 1 = 1 Mar 2026 (2026 is no leap year)
 *   leap day    28 Feb 2024 + 1 = 29 Feb 2024 ;  29 Feb 2024 + 1 = 1 Mar 2024 ;  1 Mar 2024 - 1 = 29 Feb 2024 ;  1 Mar 2026 - 1 = 28 Feb 2026
 *   year end    31 Dec 2026 + 1 = 1 Jan 2027 ;  31 Dec 2023 + 366 = 31 Dec 2024 (2024 has 366 days)
 *   zero, text  + 0 = the same day, no k = the same day, "2" (a database text) = + 2
 *   years       29 Feb 2024 + 1 year = 28 Feb 2025 ;  + 4 years = 29 Feb 2028 ;  31 Dec 2026 - 1 year = 31 Dec 2025
 * Each case below names the one-line change to lib/books-engines.js that turns it red.
 */
const assert = require('assert');
const Engines = require('../lib/books-engines');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };

ok('addDays at a month end: 31 Jan + 1 = 1 Feb and 28 Feb 2026 + 1 = 1 Mar (RED if: the step uses 30-day months, e.g. setDate arithmetic on a fixed 30)', () => {
  assert.strictEqual(Engines.addDays('2026-01-31', 1), '2026-02-01');
  assert.strictEqual(Engines.addDays('2026-02-28', 1), '2026-03-01');
});
ok('addDays over a leap day, both ways: 28 Feb 2024 + 1 = 29 Feb, 29 Feb + 1 = 1 Mar, 1 Mar 2024 - 1 = 29 Feb, 1 Mar 2026 - 1 = 28 Feb (RED if: 86400000 becomes 86400001 or the leap day is skipped)', () => {
  assert.strictEqual(Engines.addDays('2024-02-28', 1), '2024-02-29');
  assert.strictEqual(Engines.addDays('2024-02-29', 1), '2024-03-01');
  assert.strictEqual(Engines.addDays('2024-03-01', -1), '2024-02-29');
  assert.strictEqual(Engines.addDays('2026-03-01', -1), '2026-02-28');
});
ok('addDays over a year end: 31 Dec 2026 + 1 = 1 Jan 2027, and 31 Dec 2023 + 366 = 31 Dec 2024 (RED if: the year is taken from the input and not the sum)', () => {
  assert.strictEqual(Engines.addDays('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(Engines.addDays('2023-12-31', 366), '2024-12-31');
});
ok('addDays: zero, no k and text k: + 0 and no k keep the day, "2" is + 2 (a database text) (RED if: `Number(k || 0)` becomes `k`)', () => {
  assert.strictEqual(Engines.addDays('2026-05-05', 0), '2026-05-05');
  assert.strictEqual(Engines.addDays('2026-05-05'), '2026-05-05');
  assert.strictEqual(Engines.addDays('2026-05-05', '2'), '2026-05-07');
});
ok('addDays reads the first 10 characters of a timestamp text, and a `date` column built at LOCAL midnight keeps its calendar day in every zone (RED if: a Date is read with toISOString, the day before east of UTC)', () => {
  assert.strictEqual(Engines.addDays('2026-05-05T23:59:00Z', 1), '2026-05-06');
  assert.strictEqual(Engines.addDays(new Date(2026, 11, 31), 1), '2027-01-01');
  assert.strictEqual(Engines.addDays(new Date(2024, 1, 29), 0), '2024-02-29');
});
ok('addDays: no day (null, undefined, "", an invalid Date) answers null, never today (RED if: a blank day falls back to new Date())', () => {
  assert.strictEqual(Engines.addDays(null, 3), null);
  assert.strictEqual(Engines.addDays(undefined, 3), null);
  assert.strictEqual(Engines.addDays('', 3), null);
  assert.strictEqual(Engines.addDays(new Date('nope'), 1), null);
});
ok('addYears: 29 Feb into a common year is 28 Feb, into a leap year it stays 29 Feb, and a negative n goes back (RED if: the 28 Feb rule is removed)', () => {
  assert.strictEqual(Engines.addYears('2024-02-29', 1), '2025-02-28');
  assert.strictEqual(Engines.addYears('2024-02-29', 4), '2028-02-29');
  assert.strictEqual(Engines.addYears('2026-12-31', -1), '2025-12-31');
});

/** a stand-in accounts-packs engine: one pack that lacks the legacy month, one that has it, one with no year at all */
const standIn = () => {
  const packsByCountry = {
    NZ: { id: 'NZ', fiscalYear: { startMonth: 4 } },
    AU: { id: 'AU', fy_start_month: 7, fiscalYear: { startMonth: 4 } },
    XX: { id: 'XX' }
  };
  return { withAccounts() {}, packFor: (country) => packsByCountry[country] || null, packsByCountry };
};
ok('packs() fills the legacy fy_start_month from fiscalYear.startMonth on a pack that lacks it, and leaves the engine\'s own pack untouched (RED if: withLegacyYear mutates p in place)', () => {
  const engine = standIn();
  Engines.inject('packs', engine);
  try {
    const nz = Engines.packs().packFor('NZ');
    assert.strictEqual(nz.fy_start_month, 4);
    assert.strictEqual(nz.id, 'NZ');
    assert.strictEqual(engine.packsByCountry.NZ.fy_start_month, undefined);
  } finally { Engines.reset(); }
});
ok('packs(): a pack that already states fy_start_month keeps it (AU 7, not the 4 beside it), a pack with no fiscalYear and an unknown country come back as they are (RED if: the `p.fy_start_month ||` guard is removed)', () => {
  const engine = standIn();
  Engines.inject('packs', engine);
  try {
    assert.strictEqual(Engines.packs().packFor('AU').fy_start_month, 7);
    assert.strictEqual(Engines.packs().packFor('XX'), engine.packsByCountry.XX);
    assert.strictEqual(Engines.packs().packFor('QQ'), null);
  } finally { Engines.reset(); }
});
ok('packs() passes every other engine function through, and is the same door while the engine stands, a new one when it changes (RED if: the door is rebuilt each call, or never rebuilt)', () => {
  const first = standIn(), second = standIn();
  Engines.inject('packs', first);
  try {
    const door = Engines.packs();
    assert.strictEqual(door.withAccounts, first.withAccounts);
    assert.strictEqual(Engines.packs(), door);
    Engines.inject('packs', second);
    const next = Engines.packs();
    assert.notStrictEqual(next, door);
    assert.strictEqual(next.withAccounts, second.withAccounts);
  } finally { Engines.reset(); }
});
ok('packs() with no engine installed REFUSES in words (BOOKS_ENGINE), never guesses a pack (RED if: need() returns null instead of throwing)', () => {
  Engines.inject('packs', null);
  try {
    assert.throws(() => Engines.packs(), (error) => error.code === 'BOOKS_ENGINE' && /not installed/.test(error.message));
  } finally { Engines.reset(); }
});
ok('after reset() packs() is the adopted engine again: AU is the Australian pack, July year, AUD (RED if: reset() leaves the injected stand-in in place)', () => {
  Engines.reset();
  const au = Engines.packs().packFor('AU');
  assert.strictEqual(au.fy_start_month, 7);
  assert.strictEqual(au.currency, 'AUD');
});

console.log(n + ' checks');
