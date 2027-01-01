/**
 * tests/books-start-move-in.test.cjs - MOVEIN-PAST-YEAR-1: "BOOKS START ON" through the Move-in screen (lane lanePastStart1216, owner cb-accounting, critic GO WITH CHANGES 16 Dec).
 *
 * OWNS      the proof of lib/books-backfill.js startGate in its BOOKS-EMPTY mode (the cap, each refusal, the idempotent repeat), lowerForMoveIn (own transaction, live_from kept once, one change-log line),
 *           the live floor in lib/books-start.js (no return owed before it, no "lock these months", the bank/sign-off start), the preview's in-memory dry run and the journal hold before the start.
 * HAND CASE (AU, FY 1 Jul - 30 Jun, shop's own books live 2026-12-10, so the ledger's first day is 2026-07-01): the cap is 3 financial years back = 2023-07-01 (FY 2023-24 starts there); 2023-06-30 is one day too early.
 *   Moving in FY 2025-26: day 2025-07-01. Without the floor the four BAS quarters of 2025-26 are overdue on 2026-12-10 (due 28 Oct, 28 Jan, 28 Apr, 28 Jul); with it none (owed from 2026-12-10).
 * RED WITHOUT THE CHANGE: every `ok` below that names a code or the floor fails if startGate has no empty mode / owedWithFloor is undone.
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * Run: CB_ENGINES_DIR=../chitbridge-engines node tests/books-start-move-in.test.cjs
 */
// @guard
'use strict';
const path = require('path');
const fs = require('fs');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = 'aaaaaaaa-5555-4111-8111-111111111111';
const LIVE = '2026-12-10T03:00:00.000Z';
const TODAY = '2026-12-10';
const lived = (extra) => Object.assign({ entity_id: SHOP, enabled: true, country: 'AU', timezone: 'Australia/Sydney', fy_start_month: 7, functional_currency: 'AUD', walkin_grain: 'day', enabled_at: LIVE }, extra);
const refusalOf = async (run) => { try { await run(); return null; } catch (error) { return error; } };

(async () => {
  console.log('\n== books start on, through the Move-in screen ==');
  const X = H.load({});
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); process.exitCode = 1; return; }
  const API = H.API;
  /* the twins of store.keepLiveFrom / store.emptyFacts (lib/books-store-start.js; the SQL is not run here): T.chits (posting chits, created_at), T.entries, T.periods, T.signoffs (period_from) */
  X.T.chits = []; X.T.signoffs = [];
  const startSql = require(path.join(API, 'lib', 'books-store-start'));
  startSql.startFacts.keepLiveFrom = async (db, entity, ts) => { const row = X.T.setting.get(String(entity)); if (row && !row.live_from) row.live_from = new Date(ts).toISOString(); };
  startSql.startFacts.emptyFacts = async (db, entity, fromTs, toTs, newDay, oldDay) => {
    const mine = X.T.entries.filter((x) => x.entity_id === entity), dayOf = (x) => String(x.posting_date).slice(0, 10);
    return { chits: X.T.chits.filter((c) => c.created_at >= fromTs && c.created_at < toTs).length, entries_in_window: mine.filter((x) => dayOf(x) >= newDay && dayOf(x) < oldDay).length, opening: mine.filter((x) => Number(x.period) === 0).length,
      closed: X.T.periods.filter((x) => x.entity_id === entity && Number(x.period) >= 1 && x.status !== 'open').length, signed_off: X.T.signoffs.filter((x) => x.period_from < oldDay).length };
  };
  const BF = require(path.join(API, 'lib', 'books-backfill'));
  const BS = require(path.join(API, 'lib', 'books-start'));
  const K = require(path.join(API, 'lib', 'books-hooks'));
  require(path.join(API, 'lib', 'shop-clock')).set(TODAY + 'T03:00:00Z');
  require(path.join(API, 'lib', 'schema')).hasColumn = async () => true; /* b938 has run in this test; the not-migrated refusal is asserted below */

  /* 1 - the cap: 3 financial years before the year the shop's OWN books opened in */
  const setting = lived();
  ok('cap: AU opened in FY 2026-27, three years back is 2023-07-01', BF.earliestMoveInDay(setting) === '2023-07-01', String(BF.earliestMoveInDay(setting)));
  ok('cap: a start already lowered by a move-in does not slide the cap (live_from keeps the opening year)', BF.earliestMoveInDay(lived({ enabled_at: '2025-07-01T00:00:00.000Z', live_from: LIVE })) === '2023-07-01');
  const clean = { chits: 0, entries_in_window: 0, opening: 0, closed: 0, signed_off: 0 };
  const gate = (day, facts, s) => BF.startGate(s || setting, day, TODAY, { facts: Object.assign({}, clean, facts), current: TODAY });
  ok('the cap day itself is allowed', gate('2023-07-01') === '2023-07-01');
  let e = await refusalOf(() => gate('2023-06-30'));
  ok('one day past the cap is refused in words with BOOKS_START_TOO_EARLY', e && e.refused && e.code === 'BOOKS_START_TOO_EARLY' && /3 financial years/.test(e.message) && /1 Jul 2023/.test(e.message) && !/\d{4}-\d{2}-\d{2}/.test(e.message), e && e.message);
  /* 2 - every refusal, both directions (a clean window passes above and below) */
  for (const [key, code, words] of [['chits', 'BOOKS_START_CHITS', /second time/], ['entries_in_window', 'BOOKS_START_ENTRIES', /already hold/], ['opening', 'BOOKS_START_OPENING', /Reverse the opening first/], ['closed', 'BOOKS_START_CLOSED', /closed/], ['signed_off', 'BOOKS_START_SIGNED', /signed off/]]) {
    e = await refusalOf(() => gate('2025-07-01', { [key]: 2 }));
    ok(key + ' present: refused with ' + code, e && e.refused && e.code === code && words.test(e.message), e && e.message);
  }
  ok('nothing in the window: 2025-07-01 is allowed', gate('2025-07-01') === '2025-07-01');
  e = await refusalOf(() => BF.startGate(setting, '2999-01-01', TODAY, { facts: clean, current: TODAY }));
  ok('a future day is refused in the empty mode too', e && /future/.test(e.message));
  e = await refusalOf(() => BF.startGate(setting, '2025-07-01', TODAY));
  ok('WITHOUT the empty mode the old rule stands: before the ledger first day (2026-07-01) is refused (the backfill door is unchanged)', e && /cannot start before 2026-07-01/.test(e.message), e && e.message);

  /* 3 - the lowering: own transaction, live_from kept once, one change-log line, idempotent */
  const changes = [];
  X.store.logChange = async (h, entity, row) => { changes.push(row); };
  X.T.setting.set(SHOP, lived());
  const asked = '2025-07-01';
  e = await refusalOf(async () => { X.T.chits.push({ created_at: '2025-09-01T00:00:00.000Z' }); await BF.lowerForMoveIn(SHOP, asked, SHOP); });
  ok('a bill in the window: refused, nothing moved (the sweep would post it twice)', e && e.code === 'BOOKS_START_CHITS' && X.T.setting.get(SHOP).enabled_at === LIVE && !X.T.setting.get(SHOP).live_from && changes.length === 0, e && e.message);
  X.T.chits = [];
  X.T.entries.push({ entity_id: SHOP, period: 0, posting_date: '2026-12-10', fiscal_year: '2026-27' });
  e = await refusalOf(() => BF.lowerForMoveIn(SHOP, asked, SHOP));
  ok('an opening entry exists: refused "reverse the opening first"', e && e.code === 'BOOKS_START_OPENING', e && e.message);
  X.T.entries.length = 0;
  X.T.periods.push({ entity_id: SHOP, fiscal_year: '2026-27', period: 1, start_date: '2026-07-01', end_date: '2026-07-31', status: 'hard_locked' });
  e = await refusalOf(() => BF.lowerForMoveIn(SHOP, asked, SHOP));
  ok('a closed month: refused', e && e.code === 'BOOKS_START_CLOSED', e && e.message);
  X.T.periods.length = 0;
  const moved = await BF.lowerForMoveIn(SHOP, asked, SHOP);
  const after = X.T.setting.get(SHOP);
  ok('moved: enabled_at is now the start day (shop day 2025-07-01) and live_from is the old one', moved.moved === true && K.dayOf(after.enabled_at, after) === asked && after.live_from === LIVE, JSON.stringify([moved, after.enabled_at, after.live_from]));
  ok('one change-log line, old and new', changes.length === 1 && changes[0].field === 'enabled_at' && changes[0].old === LIVE && changes[0].new === after.enabled_at, JSON.stringify(changes));
  const again = await BF.lowerForMoveIn(SHOP, asked, SHOP);
  ok('a repeat of the same day moves nothing, writes nothing (idempotent)', again.moved === false && changes.length === 1);
  const later = await BF.lowerForMoveIn(SHOP, '2026-01-01', SHOP);
  ok('a later day than the lowered start is a no-op, not a refusal (the retry after a failed import)', later.moved === false && K.dayOf(X.T.setting.get(SHOP).enabled_at, after) === asked);
  const older = await BF.lowerForMoveIn(SHOP, '2024-07-01', SHOP);
  ok('a second, earlier press keeps the FIRST live_from', older.moved === true && X.T.setting.get(SHOP).live_from === LIVE);
  e = await refusalOf(() => BF.lowerForMoveIn(SHOP, '2023-06-30', SHOP));
  ok('the cap holds after a lowering (still counted from the opening year)', e && e.code === 'BOOKS_START_TOO_EARLY');
  require(path.join(API, 'lib', 'schema')).hasColumn = async () => false;
  e = await refusalOf(() => BF.lowerForMoveIn(SHOP, '2023-07-01', SHOP));
  ok('before b938 has run: refused in words BOOKS_START_NOT_MIGRATED, nothing written', e && e.code === 'BOOKS_START_NOT_MIGRATED', e && e.message);

  /* 4 - the preview dry run: the lowered setting in memory, nothing written */
  X.T.setting.set(SHOP, lived());
  changes.length = 0;
  const probe = await BF.moveInStartAnswer(X.db, SHOP, X.T.setting.get(SHOP), asked);
  ok('preview answer: may, moves, the sentence, and the setting it would plan against is lowered IN MEMORY only', probe.answer.may && probe.answer.moves && /cannot be raised later/.test(probe.answer.sentence) && K.dayOf(probe.plan.setting.enabled_at, probe.plan.setting) === asked && X.T.setting.get(SHOP).enabled_at === LIVE && changes.length === 0, JSON.stringify(probe.answer));
  X.T.chits = [{ created_at: '2025-09-01T00:00:00.000Z' }];
  const refused = await BF.moveInStartAnswer(X.db, SHOP, X.T.setting.get(SHOP), asked);
  ok('preview answer when the gate says no: may false with the sentence and the code (the screen greys it), no throw', refused.answer.may === false && refused.answer.code === 'BOOKS_START_CHITS' && !!refused.answer.why);
  X.T.chits = [];

  /* 5 - the journal before the start is HELD in the plan with before_start; lowered in memory it is not */
  const ledger = require(path.join(API, 'lib', 'move-in-ledger'));
  const rows = [{ line: 2, date: '2025-08-15', journal: 'J1', account: 'Sales', debit: '', credit: '10.00' }, { line: 3, date: '2025-08-15', journal: 'J1', account: 'Cash', debit: '10.00', credit: '' }];
  const planWith = (s) => ledger.planLedger({ rows, world: { setting: s, chart: [], parties: [] }, currency: 'AUD', source: 'xero', as_at: '2026-06-30', pack: { currency: 'AUD' } });
  let planned;
  try { planned = planWith(lived()); } catch (error) { planned = { threw: error }; }
  ok('plan: the journal dated before the books start is held with code before_start', planned.rows && planned.rows[0].action === 'hold' && planned.rows[0].code === 'before_start', JSON.stringify(planned.rows || String(planned.threw)));
  const lowered = planWith(probe.plan.setting);
  ok('plan with the lowered copy: it is no longer held for the date (any other hold is its own code)', lowered.rows[0].code !== 'before_start', JSON.stringify(lowered.rows[0]));
  ok('earliestDay reads the earliest journal day of the file', ledger.earliestDay(rows) === '2025-08-15');

  /* 6 - HANDLED OUTSIDE: the live floor (returns, months, bank/sign-off start) */
  const lowSetting = lived({ enabled_at: '2025-07-01T00:00:00.000Z', live_from: LIVE });
  const plain = lived({ enabled_at: '2025-07-01T00:00:00.000Z' });
  ok('floorOf raises a start day to the live day; with no live_from it changes nothing', BS.floorOf('2025-07-01', lowSetting) === TODAY && BS.floorOf('2025-07-01', plain) === '2025-07-01');
  ok('liveFloorDay is null when nothing was moved in', BS.liveFloorDay(plain) === null && BS.liveFloorDay(lowSetting) === TODAY);
  const Store = require(path.join(API, 'lib', 'books-store')), R = require(path.join(API, 'lib', 'return-overdue')), B = require(path.join(API, 'lib', 'books'));
  const months = [];
  for (const [fy, yearA, yearB] of [['2025-26', 2025, 2026], ['2026-27', 2026, 2027]]) for (let i = 0; i < 12; i++) { const month = ((6 + i) % 12) + 1, year = i < 6 ? yearA : yearB, last = new Date(Date.UTC(year, month, 0)).getUTCDate(); months.push({ fiscal_year: fy, period: i + 1, start_date: year + '-' + String(month).padStart(2, '0') + '-01', end_date: year + '-' + String(month).padStart(2, '0') + '-' + last, status: 'open' }); }
  const handle = { query: async (sql) => (/entity_governance/.test(sql) ? { rows: [{ registered_on: null, created: '2026-12-01' }] } : { rows: [] }) };
  const wasPeriods = Store.periods, wasFigures = Store.periodFigures;
  Store.periods = async () => months; Store.periodFigures = async () => [{ fiscal_year: '2025-26', period: 1, entries: 40 }];
  try {
    const unfloored = await BS.owedFromOf(handle, SHOP, plain), floored = await BS.owedFromOf(handle, SHOP, lowSetting);
    ok('owed from: without the floor the moved-in year is owed from its first entry month', unfloored.day === '2025-07-01', JSON.stringify(unfloored));
    ok('owed from: with the floor the day is the live day, ground moved_in', floored.day === TODAY && floored.ground === 'moved_in', JSON.stringify(floored));
    const pack = B.packOf(lowSetting);
    const overdue = (from) => R.overdueReturns(pack, TODAY, ['2025-26', '2026-27'], () => false, from, 'quarterly').length;
    ok('HAND: 4 BAS quarters of FY 2025-26 would be overdue without the floor; none with it', overdue(unfloored.day) >= 4 && overdue(floored.day) === 0, overdue(unfloored.day) + ' / ' + overdue(floored.day));
    const start = await BS.liveStartOf(handle, SHOP, lowSetting);
    ok('liveStartOf (the sign-off grid and the bank start) is the live day, so bank lines before it stay "before your books" (ACC-510 does not shift)', start === TODAY, String(start));
    ok('startOf (comparatives, balance sheet columns, opening) keeps the DATA start', (await BS.startOf(handle, SHOP, lowSetting)) === '2025-07-01');
    const refusedClose = await refusalOf(() => BS.refuseBeforeBooks(handle, SHOP, lowSetting, { end: '2026-03-31', label: 'Jan-Mar 2026' }, 'close'));
    ok('closing a moved-in return period is refused: it is handled outside (BEFORE_BOOKS_START)', refusedClose && refusedClose.code === 'BEFORE_BOOKS_START', refusedClose && refusedClose.message);
  } finally { Store.periods = wasPeriods; Store.periodFigures = wasFigures; }
  ok('the firm row reads the same floor: owedFromIn with the setting that carries live_from', BS.owedFromIn(lowSetting, { start_date: '2025-07-01' }, { registered_on: null, created: '2026-12-01' }).day === TODAY);

  /* 7 - owner only, and every reader is wired (source pins) */
  const { ownerAct } = require(path.join(API, 'lib', 'books-may'));
  ok('owner: the gate lets the owner through; a staff seat (a parent entity) and a key are refused', ownerAct({ identity: { identity_id: SHOP } }, 'POST') === true && ownerAct({ identity: { identity_id: 'staff', parent_entity_id: SHOP } }, 'POST') === false && ownerAct({ api_key: 'k', identity: { identity_id: SHOP } }, 'POST') === false);
  const route = fs.readFileSync(path.join(API, 'routes', 'books.js'), 'utf8');
  ok("the lowering sits on the OWNER-gated import door only (the firm's dry-run seat reaches preview, never the write)", /router\.post\('\/move-in\/import', auth, owner, on,/.test(route) && (route.match(/moveInLower\(req\)/g) || []).length === 1);
  ok('readers: the sign-off grid, the month marks, the To do and the firm row read the floor', /dataStart = await Start\.startOf\(handle, entity, setting\), booksStart = Start\.floorOf\(dataStart, setting\)/.test(route) && /books_start: booksStart/.test(route) && /MonthsRead\.advise\(/.test(route) && /floorOf\(start\.startDay/.test(fs.readFileSync(path.join(API, 'lib', 'books-periods-read.js'), 'utf8'))
    && /floorOf\(require\('\.\/books-start'\)\.switchedOnDay/.test(fs.readFileSync(path.join(API, 'lib', 'books-todo.js'), 'utf8')) && /'live_from' AS live_from/.test(fs.readFileSync(path.join(API, 'lib', 'books-practice.js'), 'utf8')) && /'live_from' AS live_from/.test(fs.readFileSync(path.join(API, 'lib', 'books-store.js'), 'utf8')));
  const periodsDoor = route.slice(route.indexOf("router.get('/periods'"), route.indexOf("router.get('/periods'") + 9000).split("router.", 2).slice(0, 2).join('router.');
  const strayYear = periodsDoor.split('\n').filter((line) => !/^\s*\/[*/]/.test(line) && /(^|[^.\w'])fy\b(?!:)/.test(line.replace(/req\.query\.fy/g, '')));
  ok('GET /periods: no stray fy after the rename (it threw ReferenceError: fy is not defined and answered 500)', strayYear.length === 0, strayYear.join(' | ').slice(0, 300));
  const unconfirmed = await refusalOf(() => require(path.join(API, 'lib', 'books-movein')).moveInLower({ body: { kind: 'general_ledger', source: 'xero', csv: 'Date,Journal Number,Account,Debit,Credit\n2025-08-15,J1,Cash,10,\n2025-08-15,J1,Sales,,10\n', books_start: '2025-07-01' }, books: lived(), identity: { identity_id: SHOP } }));
  ok('the import without the confirm sentence is refused BOOKS_START_UNCONFIRMED (nothing lowered)', unconfirmed && unconfirmed.code === 'BOOKS_START_UNCONFIRMED', unconfirmed && unconfirmed.message);

  /* 8 - lib/books-store-start.js: the one purpose filter and the facts (unit per rule · refusal path · fail-closed) */
  const storeSource = fs.readFileSync(path.join(API, 'lib', 'books-store.js'), 'utf8');
  ok('books-store-start: the sweep and the start gate read ONE chit-purpose filter (POSTING_CHIT_SQL), never a second copy', storeSource.includes('AND ${POSTING_CHIT_SQL}') && !storeSource.includes("h.purpose IN ('invoice'") && /payment_received/.test(startSql.POSTING_CHIT_SQL));
  ok('books-store-start: keepLiveFrom writes once (COALESCE) and emptyFacts reads chits, entries, opening, closed months and sign-offs', /COALESCE\(live_from/.test(fs.readFileSync(path.join(API, 'lib', 'books-store-start.js'), 'utf8')) && typeof startSql.startFacts.emptyFacts === 'function');
  ok('books-store-start: fail-closed, a start gate that cannot read its facts refuses (BOOKS_START_NOT_MIGRATED before b938, never a silent move)', e && e.code === 'BOOKS_START_NOT_MIGRATED');


  /* 9 - MOVEIN-PAST-YEAR-2: HANDLED OUTSIDE, the one reader (Athi 16 Dec, D1) and the preview's one start day in words (D2, D3) */
  const movedIn = lived({ enabled_at: '2025-07-01T00:00:00.000Z', live_from: LIVE });
  ok('isOutside: a period ended before the live day is outside; the live quarter and a later one are not; no floor = nothing is outside', BS.isOutside('2026-06-30', movedIn) === true && BS.isOutside('2026-12-09', movedIn) === true && BS.isOutside('2026-12-31', movedIn) === false && BS.isOutside('2026-06-30', lived()) === false);
  const table = [{ period: 'Q1', end: '2026-09-30' }, { period: 'Q2', end: '2026-12-31' }, { period: 'Q4', end: '2026-06-30' }];
  ok('markOutside: handled_outside only on the periods wholly before the floor, and the rest untouched', JSON.stringify(BS.markOutside(table, movedIn).map((item) => !!item.handled_outside)) === '[true,false,true]' && BS.markOutside(table, lived()).every((item) => !item.handled_outside));
  const words = BS.outsideWords(movedIn);
  ok('outsideWords: one plain sentence, never naming the product; none when nothing was moved in', words === 'These periods were kept and lodged before you moved here. Their figures are shown for reference.' && !/ChitBridge/.test(words) && !/\d{4}-\d{2}-\d{2}/.test(words) && BS.outsideWords(lived()) === null);
  const yearPast = require(path.join(API, 'lib', 'books-year-past'));
  const outsideYear = yearPast.outsideYear(movedIn, '2025-26', [{ period: 1, status: 'open' }], [], '2026-27');
  ok('outsideYear: no refusal, no warning, nothing to close, the sentence why', outsideYear.refusals.length === 0 && outsideYear.warnings.length === 0 && outsideYear.can_close === false && outsideYear.closed === false && outsideYear.handled_outside === words);
  const openRows = [{ fiscal_year: '2025-26', period: 1, status: 'open' }];
  ok('year order: an older year handled outside is never "open" for the next close; without the reader it still is', yearPast.orderRefusal(openRows, '2026-27', {}, '2026-12-10', null, null, () => true) === null && yearPast.orderRefusal(openRows, '2026-27', {}, '2026-12-10', null, null) !== null);
  ok('D2: the preview names ONE start day (the ledger first day a held journal names), in words, from the same reader', probe.answer.current === '2026-07-01' && probe.answer.to === asked && /from 1 Jul 2026 to 1 Jul 2025/.test(probe.answer.sentence) && !/\d{4}-\d{2}-\d{2}/.test(probe.answer.sentence), probe.answer.sentence);
  ok('D2/D3: the held journal says the same day, in words', /before your books start \(1 Jul 2026\)/.test(JSON.stringify(planned.rows[0])) && /15 Aug 2025/.test(JSON.stringify(planned.rows[0])), JSON.stringify(planned.rows[0]));
  const routeText = fs.readFileSync(path.join(API, 'routes', 'books.js'), 'utf8'), periodText = fs.readFileSync(path.join(API, 'lib', 'books-period.js'), 'utf8'), pastText = fs.readFileSync(path.join(API, 'lib', 'books-year-past.js'), 'utf8');
  /* the year status answer is formed in lib/books-year-past (statusAnswer) since routes/books was split; the route still answers with it */
  ok('the BAS list shows the moved-in periods from the DATA start (owedDataFromOf) and marks them; the year status carries the sentence', /owedDataFromOf\(handle, entity, shop, monthRows\)/.test(periodText) && /markOutside\(/.test(periodText) && /handled_outside: yearState\.handled_outside/.test(pastText) && /\.statusAnswer\(/.test(routeText));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((error) => { console.log('   FAIL threw: ' + (error && error.stack || error)); process.exitCode = 1; });
