#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/move-in-lodged-facts-1222.test.cjs — THE TWO STORED FACTS RULE U READS (lane rule-u-lodged-1222): the day the owner said a receipt's tax period was lodged, and the day the source posted each journal. Said facts only, never a guess.
 * Made-up figures; the stored readers are stubbed on their own modules (no database), the AU pack's fiscal year is the real one.
 *   A the quarter Jan-Mar 2025 is said lodged on 2025-04-28 on all three months: the receipt of 2025-02-18 carries lodgedOn 2025-04-28 and its own posted day; the reversal carries only its posted day (2026-03-11)
 *   B the three months say different days: no shared day, so the receipt carries NO lodgedOn (said, but not on one day: not late); the reversal still carries its posted day
 *   C nothing lodged on a stored day: nothing at all (fail closed, the posted days are not even read) · D b959 not run (posted column absent): nothing · E no reversal in the world: nothing, nothing read
 *   F a receipt that no tax period holds carries no lodgedOn · G periodOf is the period whose first and last day hold the day
 * It goes red when: the shared-day test is dropped (B) · the facts are read for a shop with no lodged day (C) · a receipt outside every period is given a day (F).
 * OWNS      the stored test of lib/move-in-lodged-facts.js.   CALLED BY scripts/guards.cjs.   CARD 14-accounting/move-in-from-xero-quickbooks
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Facts = require('../lib/move-in-lodged-facts');
const Mark = require('../lib/books-lodged-mark');
const Posted = require('../lib/books-source-posted');
const Books = require('../lib/books');
const Period = require('../lib/books-period');
const Lock = require('../lib/books-period-lock');
const Store = require('../lib/books-store');
const E = require('../lib/books-engines');
let pass = 0, reads = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('  ok   ' + name); };

const au = E.packs().packFor('AU');
const months = [1, 2, 3].map((period) => ({ fiscal_year: 1, period, row: {} }));
const same = new Map([['1/1', '2025-04-28'], ['1/2', '2025-04-28'], ['1/3', '2025-04-28']]);
const differ = new Map([['1/1', '2025-04-28'], ['1/2', '2025-04-29'], ['1/3', '2025-04-28']]);
const state = { days: same, markReady: true, postedReady: true };
Mark.ready = async () => state.markReady;
Posted.ready = async () => state.postedReady;
Mark.daysOf = async () => state.days;
Books.settingOf = async () => ({});
Books.packOf = () => au;
Period.returnStateFor = async () => ({ periods: [{ start: '2025-01-01', end: '2025-03-31' }] });
Lock.monthsCovered = async () => months;
Store.periods = async () => [];
Posted.readMany = async (db, entity, ids) => { reads++; return new Map(ids.map((id) => [id, id === 'e1' ? '2025-02-19 08:00' : id === 'e2' ? '2026-03-11 09:30' : null])); };
const rows = [{ ref: 'I', kind: 'inv', day: '2025-01-10', entry_id: 'e0' }, { ref: 'R', kind: 'pay', day: '2025-02-18', entry_id: 'e1' }, { ref: 'U', kind: 'unpay', day: '2025-02-18', entry_id: 'e2' }];
const asObject = (map) => Object.fromEntries(map);

(async () => {
  await ok('A a period said lodged on one day: the receipt carries lodgedOn and its own posted day, the reversal its posted day', async () => {
    assert.deepStrictEqual(asObject(await Facts.factsOf({}, 'shop', {}, rows)), { R: { lodgedOn: '2025-04-28', posted: '2025-02-19 08:00' }, U: { posted: '2026-03-11 09:30' } });
  });
  await ok('B months said on different days: no lodgedOn on the receipt (not late); the reversal still has its posted day', async () => {
    state.days = differ;
    assert.deepStrictEqual(asObject(await Facts.factsOf({}, 'shop', {}, rows)), { U: { posted: '2026-03-11 09:30' } });
    state.days = same;
  });
  await ok('C nothing lodged on a stored day: nothing, and the posted days are not read', async () => {
    state.days = new Map(); reads = 0;
    assert.strictEqual((await Facts.factsOf({}, 'shop', {}, rows)).size, 0);
    assert.strictEqual(reads, 0);
    state.days = same;
  });
  await ok('D the posted column is not there yet (b959 not run): nothing', async () => {
    state.postedReady = false;
    assert.strictEqual((await Facts.factsOf({}, 'shop', {}, rows)).size, 0);
    state.postedReady = true;
  });
  await ok('E no reversal in the world: nothing, nothing read', async () => {
    reads = 0;
    assert.strictEqual((await Facts.factsOf({}, 'shop', {}, rows.slice(0, 2))).size, 0);
    assert.strictEqual(reads, 0);
  });
  await ok('F a receipt that no tax period holds carries no lodgedOn', async () => {
    const outside = [{ ref: 'R', kind: 'pay', day: '2024-02-18', entry_id: 'e1' }, rows[2]];
    assert.deepStrictEqual(asObject(await Facts.factsOf({}, 'shop', {}, outside)), { U: { posted: '2026-03-11 09:30' } });
  });
  await ok('G periodOf holds the first and the last day, not the day after', async () => {
    const table = [{ start: '2025-01-01', end: '2025-03-31' }, { start: '2025-04-01', end: '2025-06-30' }];
    assert.strictEqual(Facts.periodOf(table, '2025-03-31'), table[0]);
    assert.strictEqual(Facts.periodOf(table, '2025-04-01'), table[1]);
    assert.strictEqual(Facts.periodOf(table, '2025-07-01'), null);
  });
  console.log('move-in-lodged-facts-1222: ' + pass + ' checks ok');
})().catch((error) => { console.error(error); process.exitCode = 1; });
