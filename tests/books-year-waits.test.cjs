/**
 * tests/books-year-waits.test.cjs — lib/books-year-waits.js: what a year close still waits on, named (split out of books.js yearState).
 * Rules, each both ways:
 *   · the depreciation not run is named while assets are owed, and NOT named when none are owed
 *   · an asset with no method chosen is named (and listed AFTER the rest), and NOT named when every asset has one
 *   · a year still running is named first; a year that has ended is not
 *   · refusal path: the three names are depreciation_not_run, depreciation_method_not_chosen, year_not_ended and nothing else is invented
 *   · fail closed: when the asset read throws, the error reaches the caller (a year close is never judged on a read that failed)
 */
// @guard
'use strict';
const Assets = require('../lib/books-assets');
const Period = require('../lib/books-period');
const Hooks = require('../lib/books-hooks');
const Waits = require('../lib/books-year-waits');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const real = { owed: Assets.depreciationOwed, unchosen: Period.methodsToChoose, dayOf: Hooks.dayOf };
const range = { start: '2026-07-01', end: '2027-06-30' };
const deps = (day) => ({ entryBySource: null, markedRows: null, now: new Date('2027-08-01T00:00:00Z'), isoDay: (value) => String(value).slice(0, 10), day });
const stub = (owed, unchosen, day) => { Assets.depreciationOwed = async () => owed; Period.methodsToChoose = async () => unchosen; Hooks.dayOf = () => day; };
const restore = () => { Assets.depreciationOwed = real.owed; Period.methodsToChoose = real.unchosen; Hooks.dayOf = real.dayOf; };

(async () => {
  try {
    stub([{ asset_id: 'A', name: 'Desk' }], [{ asset_id: 'B', name: 'Chair' }], '2027-08-01');
    const both = await Waits.yearWaits(null, 'E', {}, '2026-27', range, deps());
    ok('owed assets and an unchosen one are both named: not run in front, no method behind', both.front.length === 1 && both.front[0].name === 'depreciation_not_run' && /Desk/.test(both.front[0].why) && both.back.length === 1 && both.back[0].name === 'depreciation_method_not_chosen' && /Chair/.test(both.back[0].why), JSON.stringify(both));
    stub([], [], '2027-08-01');
    const none = await Waits.yearWaits(null, 'E', {}, '2026-27', range, deps());
    ok('nothing owed, nothing unchosen, the year has ended → nothing is named', none.front.length === 0 && none.back.length === 0 && none.shopDay === '2027-08-01', JSON.stringify(none));
    stub([{ asset_id: 'A', name: 'Desk' }], [], '2027-03-01');
    const running = await Waits.yearWaits(null, 'E', {}, '2026-27', range, deps());
    ok('a year still running is named FIRST, before the depreciation not run', running.front.map((item) => item.name).join() === 'year_not_ended,depreciation_not_run', JSON.stringify(running));
    stub([], [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }], '2027-08-01');
    const many = await Waits.yearWaits(null, 'E', {}, '2026-27', range, deps());
    ok('four unchosen assets name three and say there are more', /A, B, C and more/.test(many.back[0].why), many.back[0].why);
    Assets.depreciationOwed = async () => { throw new Error('read failed'); };
    let thrown = null;
    try { await Waits.yearWaits(null, 'E', {}, '2026-27', range, deps()); } catch (err) { thrown = err; }
    ok('FAIL CLOSED: a failed asset read reaches the caller, it is never read as "nothing owed"', thrown && /read failed/.test(thrown.message));
  } finally { restore(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
