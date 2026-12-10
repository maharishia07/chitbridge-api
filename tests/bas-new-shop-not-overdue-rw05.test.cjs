/**
 * bas-new-shop-not-overdue-rw05.test.cjs — RW-05 (walk 10 Dec 2026, round 4): a brand-new AU shop, created today with its books backdated to 1 Jul 2026 and quarterly BAS, was told its first BAS is OVERDUE.
 * OWNER     cb-accounting      CARD 14-accounting/gst-returns
 * HAND-COMPUTED (today 2026-12-10, AU, quarterly, FY 2026-27)
 *   Q1 Jul-Sep is due 28 Oct 2026 (past); Q2 Oct-Dec is due 28 Jan 2027 (not past).
 *   Shop A: created 2026-12-10, books switched on (backdated) 2026-07-01, NO entry anywhere → owed from 10 Dec: Q1 is before the books, nothing overdue.
 *   Shop B: same, but an entry dated in July (a month of Q1) → owed from 1 Jul: Q1 IS overdue (the rule is not "never").
 *   Shop C: as A but the owner gave registered_on 2026-07-01 → owed from 1 Jul: Q1 overdue (a registered business lodges a nil return).
 * Every reader (the owner's To do and Home: books-start.overdueAndStart; the BAS list: owedPeriods + withStates; the Year close: owedIn; the cash plan; the firm's row) reads the ONE day books-start.owedFromOf.
 * Run: node tests/bas-new-shop-not-overdue-rw05.test.cjs
 */
// @guard
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const BS = require('../lib/books-start');
const Reg = require('../lib/books-return-registration');
const Store = require('../lib/books-store');
const B = require('../lib/books');
const P = require('../lib/books-practice');
const Y = require('../lib/books-year-past');
const R = require('../lib/return-overdue');
const GST = require('../lib/gst-returns');

const TODAY = '2026-12-10';
const SETTING = { country: 'AU', timezone: 'Australia/Sydney', fy_start_month: 7, functional_currency: 'AUD', enabled: true, enabled_at: '2026-07-01T00:00:00.000Z' };
const ends = ['07-31', '08-31', '09-30', '10-31', '11-30', '12-31', '01-31', '02-28', '03-31', '04-30', '05-31', '06-30'];
const MONTHS = ends.map((e, i) => { const yr = i < 6 ? 2026 : 2027; return { fiscal_year: '2026-27', period: i + 1, start_date: yr + '-' + e.slice(0, 2) + '-01', end_date: yr + '-' + e, status: 'open' }; });
const handleOf = (governance) => ({ query: async (sql) => (/entity_governance/.test(sql) ? { rows: [governance] } : { rows: [] }) });
const withStore = async (figures, run) => {
  const wasPeriods = Store.periods, wasFigures = Store.periodFigures;
  Store.periods = async () => MONTHS;
  Store.periodFigures = async () => figures;
  try { return await run(); } finally { Store.periods = wasPeriods; Store.periodFigures = wasFigures; }
};
const NO_ENTRY = [], JULY_ENTRY = [{ fiscal_year: '2026-27', period: 1, entries: 2 }];
const CREATED_TODAY = { registered_on: null, created: TODAY };
const pack = B.packOf(SETTING);
const labelsOf = (list) => list.map((item) => item.label.slice(0, 7) + '|' + item.due);

(async () => {
  assert.strictEqual(Reg.registrationDayIn(CREATED_TODAY, false), TODAY, 'no entry: the day the shop was created stands in');
  assert.strictEqual(Reg.registrationDayIn(CREATED_TODAY, true), null, 'an entry: owed from the entries, created says nothing');
  assert.strictEqual(Reg.registrationDayIn({ registered_on: '2026-07-01', created: TODAY }, false), '2026-07-01', 'the owner\'s own day wins');

  await withStore(NO_ENTRY, async () => {
    const picked = await BS.owedFromOf(handleOf(CREATED_TODAY), 'E', SETTING), owedFrom = picked.day;
    assert.deepStrictEqual(picked, { day: TODAY, ground: 'created' }, 'A: owed from the day the shop was created, and the helper says that was the ground');
    assert.deepStrictEqual(R.overdueReturns(pack, TODAY, ['2026-27'], () => false, owedFrom, 'quarterly'), [], 'A: no overdue BAS (RED before the fix: FY27 Q1 due 28 Oct)');
    const table = GST.periodsFor(pack, { fy: '2026-27', frequency: 'quarterly' }).periods;
    const owed = await Reg.owedPeriods(handleOf(CREATED_TODAY), 'E', table, owedFrom);
    const listed = Y.withStates(owed.table, [{ periods: owed.table.map((p) => ({ period: p.period, start: p.start, end: p.end, closed: false, how: 'open' })) }], TODAY, owed.start);
    assert.deepStrictEqual(listed.filter((p) => p.overdue), [], 'A: the BAS list marks none overdue');
    assert.ok(!owed.table.some((p) => p.end < TODAY), 'A: the BAS list does not offer the quarter before the shop existed');
    assert.strictEqual((await Reg.owedIn(handleOf(CREATED_TODAY), 'E', SETTING, MONTHS, table)).some((p) => p.end < TODAY), false, 'A: the Year close does not list it either');
  });

  await withStore(JULY_ENTRY, async () => {
    const picked = await BS.owedFromOf(handleOf(CREATED_TODAY), 'E', SETTING), owedFrom = picked.day;
    assert.deepStrictEqual(picked, { day: '2026-07-01', ground: 'books' }, 'B: owed from the first entry month (the books start won)');
    assert.deepStrictEqual(labelsOf(R.overdueReturns(pack, TODAY, ['2026-27'], () => false, owedFrom, 'quarterly')), ['FY27 Q1|2026-10-28'], 'B: FY27 Q1 due 28 Oct 2026 is overdue');
  });

  await withStore(NO_ENTRY, async () => {
    const owedFrom = (await BS.owedFromOf(handleOf({ registered_on: '2026-07-01', created: TODAY }), 'E', SETTING)).day;
    assert.strictEqual(owedFrom, '2026-07-01', 'C: the owner\'s registration day');
    assert.strictEqual(R.overdueReturns(pack, TODAY, ['2026-27'], () => false, owedFrom, 'quarterly').length, 1, 'C: registered since 1 Jul, so Q1 is owed and overdue');
  });

  const marked = (gov, booksStart) => B.markBeforeBooks(MONTHS, BS.owedFromIn(SETTING, booksStart, gov).day);

  /* the To do sentence names the ground the ONE helper picked, never a second calculation */
  const sentence = (ground, start) => { const rows = []; BS.addOutsideRow((kind, count, words) => rows.push(words), [{ period: '2026-Q1', label: 'FY27 Q1', start: '2026-07-01', end: '2026-09-30' }], start, 'BAS', ground, require('../lib/tax-shelf').taxWordOf('AU')); return rows[0]; };
  const gst = BS.owedFromIn(SETTING, null, { registered_on: '2026-12-10', created: '2026-12-10' });
  assert.deepStrictEqual(gst, { day: '2026-12-10', ground: 'registered_on' }, 'GST registered 10 Dec is later than the 1 Jul books start: it won');
  assert.ok(/^You registered for GST on 10 Dec 2026, so BAS FY27 Q1 is before that./.test(sentence(gst.ground, gst.day)), 'GST ground wording: ' + sentence(gst.ground, gst.day));
  const later = BS.owedFromIn(Object.assign({}, SETTING, { enabled_at: '2026-11-01T00:00:00.000Z' }), null, { registered_on: '2026-07-01', created: TODAY });
  assert.deepStrictEqual(later, { day: '2026-11-01', ground: 'books' }, 'books switched on 1 Nov after a 1 Jul registration: the books start won');
  assert.ok(/^Your books start on 1 Nov 2026, so BAS FY27 Q1 is before your books./.test(sentence(later.ground, later.day)), 'books ground wording: ' + sentence(later.ground, later.day));
  assert.ok(/^You set this shop up here on 10 Dec 2026, so BAS FY27 Q1 is before that./.test(sentence('created', TODAY)), 'created ground wording');
  assert.strictEqual(P.basOf(SETTING, TODAY, marked(CREATED_TODAY, null)).overdue, null, 'firm A: no overdue BAS for a client set up today');
  assert.ok(P.basOf(SETTING, TODAY, marked(CREATED_TODAY, { start_date: '2026-07-01' })).overdue, 'firm B: a client with Q1 entries is overdue');

  const practice = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-practice.js'), 'utf8');
  assert.ok(/books-start'\)\.owedFromIn\(/.test(practice), 'the firm row reads the one owedFromIn');
  for (const name of ['the To do sentence names the registration day or the books start, whichever won', 'the stand-in day reads: no entry created, entry none, owner day wins', 'A: a shop set up today has no overdue BAS (To do, BAS list, Year close)', 'B: a shop with a July entry has FY27 Q1 overdue, due 28 Oct', 'C: the owner registration day keeps Q1 overdue', 'the firm row reads the same day both ways']) console.log('   ok   ' + name);
})().catch((error) => { console.error('FAIL', error); process.exitCode = 1; });
