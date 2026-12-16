/**
 * tests/movein-gap.test.cjs - MOVEIN-GAP-1: the live floor is the day AFTER the last moved-in journal (walk 16 Dec 2026 rows 24 / 35 / 36; owner cb-accounting, critic GO with changes).
 * OWNS      liveFloorDay over live_from + moved_in_until, lib/books-movein-floor.js noteThrough, and every reader of the floor (BAS owed, bank start).
 * HAND CASE (AU, shop switched on 2026-12-16 Sydney, moved in FY25-26 journals "up to and including" 2026-06-30): floor = 2026-07-01 (not 2026-12-16).
 *   BAS Jul-Sep 2026 (ends 2026-09-30) is OWED from 2026-07-01 (not handled outside); Apr-Jun 2026 (ends 2026-06-30) stays handled outside.
 *   Second file up to 2026-09-30 -> floor 2026-10-01 (the later wins). Up to 2027-01-31 -> capped at the switch-on day 2026-12-16. No GL (no moved_in_until) -> 2026-12-16.
 * RED WITHOUT THE CHANGE: liveFloorDay reading only live_from answers 2026-12-16 in every line below.
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
// @guard
'use strict';
const path = require('path');
const fs = require('fs');
const H = require('./support/books-harness.cjs');
let fail = 0;
const ok = (name, cond, why) => { if (cond) console.log('   ok   ' + name); else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = 'bbbbbbbb-6666-4111-8111-111111111111';
const SWITCH_ON = '2026-12-15T13:00:00.000Z'; /* 16 Dec 00:00 Sydney */
const setting = (until) => ({ entity_id: SHOP, enabled: true, country: 'AU', timezone: 'Australia/Sydney', fy_start_month: 7, functional_currency: 'AUD', walkin_grain: 'day', enabled_at: '2025-06-30T14:00:00.000Z', live_from: SWITCH_ON, moved_in_until: until || null });
(async () => {
  const X = H.load({});
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); process.exitCode = 1; return; }
  const API = H.API;
  const BS = require(path.join(API, 'lib', 'books-start')), F = require(path.join(API, 'lib', 'books-movein-floor'));
  const R = require(path.join(API, 'lib', 'return-overdue')), B = require(path.join(API, 'lib', 'books'));
  require(path.join(API, 'lib', 'shop-clock')).set('2026-12-16T03:00:00Z');
  require(path.join(API, 'lib', 'schema')).hasColumn = async () => true;
  const jul1 = '2026-06-30T14:00:00.000Z', oct1 = '2026-09-30T14:00:00.000Z', feb1 = '2027-01-31T13:00:00.000Z';
  ok('floor = the day after the last moved-in journal (1 Jul 2026), not the switch-on day', BS.liveFloorDay(setting(jul1)) === '2026-07-01', String(BS.liveFloorDay(setting(jul1))));
  ok('two GL files: the later up-to wins (1 Oct 2026)', BS.liveFloorDay(setting(oct1)) === '2026-10-01');
  ok('an up-to after the switch-on day is capped at the switch-on day (16 Dec 2026)', BS.liveFloorDay(setting(feb1)) === '2026-12-16');
  ok('no GL date kept: the floor is live_from, as before; nothing moved in: no floor', BS.liveFloorDay(setting(null)) === '2026-12-16' && BS.liveFloorDay(Object.assign(setting(jul1), { live_from: null })) === null);
  const s = setting(jul1);
  ok('isOutside: Apr-Jun 2026 (ends 30 Jun) is handled outside; Jul-Sep 2026 (ends 30 Sep) is NOT', BS.isOutside('2026-06-30', s) === true && BS.isOutside('2026-09-30', s) === false);
  ok('markOutside: the BAS quarter Jul-Sep 2026 is not marked handled_outside', !BS.markOutside([{ period: 'Q1', end: '2026-09-30' }, { period: 'Q4', end: '2026-06-30' }], s)[0].handled_outside);
  ok('owedFromIn (To do, firm row) = 1 Jul 2026, ground moved_in', JSON.stringify(BS.owedFromIn(s, { start_date: '2025-07-01' }, { registered_on: null, created: '2026-12-01' })) === JSON.stringify({ day: '2026-07-01', ground: 'moved_in' }));
  const pack = B.packOf(s), overdue = (from) => R.overdueReturns(pack, '2026-12-16', ['2025-26', '2026-27'], () => false, from, 'quarterly').length;
  ok('HAND: with the floor at 1 Jul 2026 the Jul-Sep quarter is owed (>=1 overdue); with the old floor 16 Dec none', overdue('2026-07-01') >= 1 && overdue('2026-12-16') === 0, overdue('2026-07-01') + ' / ' + overdue('2026-12-16'));
  const Store = require(path.join(API, 'lib', 'books-store')), was = [Store.periods, Store.periodFigures];
  Store.periods = async () => []; Store.periodFigures = async () => [];
  try { ok('liveStartOf (bank books_start, sign-off grid) is 1 Jul 2026', (await BS.liveStartOf({ query: async () => ({ rows: [] }) }, SHOP, s, [], [])) === '2026-07-01'); } finally { Store.periods = was[0]; Store.periodFigures = was[1]; }
  /* the writer: one UPDATE with GREATEST, only when a journal landed, the start was lowered and a date was given */
  const calls = [], handle = { query: async (sql, args) => { calls.push([sql, args]); return { rows: [] }; } };
  const kept = await F.noteThrough(handle, SHOP, setting(null), '2026-06-30', { added: 3, merged: 0 });
  ok('noteThrough: keeps the start of the day AFTER 2026-06-30 in the shop zone (GREATEST)', kept === '2026-06-30T14:00:00.000Z' && /GREATEST/.test(calls[0][0]) && calls[0][1][1] === kept, String(kept));
  const n = calls.length;
  ok('noteThrough refusal-path: all journals held (added 0 merged 0) -> nothing written', (await F.noteThrough(handle, SHOP, setting(null), '2026-06-30', { added: 0, merged: 0 })) === null && calls.length === n);
  ok('noteThrough: start not lowered (no live_from) or no date -> nothing written', (await F.noteThrough(handle, SHOP, Object.assign(setting(null), { live_from: null }), '2026-06-30', { added: 2, merged: 0 })) === null && (await F.noteThrough(handle, SHOP, setting(null), null, { added: 2, merged: 0 })) === null && calls.length === n);
  const flag = require(path.join(API, 'lib', 'schema')), hadColumn = flag.hasColumn;
  flag.hasColumn = async () => false;
  try { ok('noteThrough fail-closed: before b939 (no column) nothing is written, the old floor stands', (await F.noteThrough(handle, SHOP, setting(null), '2026-06-30', { added: 2, merged: 0 })) === null && calls.length === n); } finally { flag.hasColumn = hadColumn; }
  /* source pins: the writer is on the import's transaction beside the proof, the readers carry the column */
  const src = (f) => fs.readFileSync(path.join(API, f), 'utf8');
  ok('apply writes the floor before the proof row, general_ledger only', /key === 'general_ledger'\) await require\('\.\/books-movein-floor'\)\.noteThrough[\s\S]{0,500}proofs\.store/.test(src('lib/move-in.js')));
  ok('both setting SQLs read moved_in_until (the one start reads the same row everywhere)', /'moved_in_until' AS moved_in_until/.test(src('lib/books-store.js')) && /'moved_in_until' AS moved_in_until/.test(src('lib/books-practice.js')));
  ok('migration b939 and the prod data step exist as files', fs.existsSync(path.join(API, 'migrations', 'b939_books_setting_moved_in_until.sql')) && fs.existsSync(path.join(API, 'migrations', 'RUN-2026-12-16-0-movein-until.sql')));
  console.log(fail ? '\nFAILED ' + fail : '\nall ok');
  process.exitCode = fail ? 1 : 0;
})();
