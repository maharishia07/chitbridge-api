// @guard
/**
 * tests/books-todo-record.test.cjs — ACC-285: A BILL THE BOOKS DECLINE IS NAMED IN THE OWNER'S TO DO (kind bills_waiting_to_post).
 *
 * OWNS      the proof of lib/books-todo-record.js and its wiring in lib/books-todo.js (the count is books-store waitingCount.record: ONE count).
 * CALLED BY the test library (api T1). Needs the books engines for the shop sections: BOOKS_ENGINES_SRC=C:/dev/chitbridge-engines/src.
 * CARD      14-accounting/books-health-to-do-outbox
 * Written red first on the laptop; NOT RUN there (server run). Hand case: a counter bill of 2 x 100 + 18% = 236.00 whose carried line AssAmt is halved sums to 136.00 against 236.00 paid:
 * paymentGapWait parks it (todo 'record'); before this kind the To do said nothing, Home and /health counted it.
 */
'use strict';
const path = require('path');
const fs = require('fs');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
async function section(title, fn) { console.log('\n── ' + title + ' ──'); try { await fn(); } catch (e) { fail++; console.log('   FAIL threw: ' + (e && e.stack || e)); } }
const SHOP = '22222222-2222-4222-8222-222222222222';
const KIND = 'bills_waiting_to_post';
let seq = 0;
const cid = () => 'e2000000-0000-4000-8000-' + String(++seq).padStart(12, '0');

async function shop() {
  const X = H.load({});
  await X.B.enable(X.db, SHOP, { by: SHOP, today: '2026-09-29', walkin_grain: 'day' });
  const BT = require(path.join(H.API, 'lib', 'books-todo'));
  const setting = await X.B.settingOf(X.db, SHOP);
  const park = (todo, why) => { const id = cid(); return X.store.queue(X.db, SHOP, { source_chit_id: id, source_ref: 'chit:' + id, event: { job: 'chit', chit_id: id, todo }, why }).then(() => id); };
  const row = async () => (await BT.todo(SHOP, setting)).find((x) => x.kind === KIND);
  return { X, BT, park, row };
}

(async () => {
  console.log('\n══ ACC-285 — a declined bill is named in the To do ══');

  await section('T1 · the part file, alone: a count of 0 adds no row; a count words it and names the rows', async () => {
    const { addRecordWaits } = require(path.join(H.API, 'lib', 'books-todo-record'));
    const got = [];
    const addRow = (kind, count, words, action, list) => { if (count > 0) got.push({ kind, count, words, action, list }); };
    addRecordWaits(addRow, 0, []);
    ok('0 → nothing', got.length === 0);
    addRecordWaits(addRow, 1, [{ id: 7, source_chit_id: 'c1', source_ref: 'chit:c1' }]);
    ok('1 → singular words, the button, the row named', got.length === 1 && got[0].kind === KIND && /^1 bill is waiting/.test(got[0].words) && got[0].action.screen === 'waiting' && got[0].list[0].chit_id === 'c1', JSON.stringify(got));
    addRecordWaits(addRow, 300, []);
    ok('the COUNT is the one given (300), not the length of the capped page of rows', got[1].count === 300 && /^300 bills are waiting/.test(got[1].words));
  });

  await section('T2 · the wiring, static: KINDS lists the kind, books-todo asks the part file with the ONE count (counts.record)', async () => {
    const src = fs.readFileSync(path.join(H.API, 'lib', 'books-todo.js'), 'utf8');
    ok('KINDS names it', require(path.join(H.API, 'lib', 'books-todo')).KINDS.indexOf(KIND) >= 0);
    ok('the row reads read.counts.record (waitingCount), never a length', /addRecordWaits\(addRow, read\.counts\.record, read\.recorded\)/.test(src));
  });

  await section('T3 · a bill parked asking "record" (the A09 case) → ONE row, count 1, the chit named; gone when it is closed', async () => {
    if (!H.enginesSrc().dir) { fail++; console.log('   FAIL no engines: ' + H.enginesSrc().why); return; }
    const S = await shop();
    ok('nothing waits → no row (never "0")', (await S.row()) === undefined);
    const id = await S.park('record', 'Bill A9 is over by 100.00: paid 236.00, tax invoice 136.00. Check the payment, or record the difference by hand.');
    const r = await S.row();
    ok('one row, count 1, a button, the chit in items', r && r.count === 1 && r.action && r.action.screen === 'waiting' && (r.items || []).some((x) => x.chit_id === id), JSON.stringify(r));
    await S.X.store.outboxClose(S.X.db, SHOP, [id], 'Posted to the books — done');
    ok('closed (it posted) → the row is gone', (await S.row()) === undefined);
  });

  await section('T4 · both directions: a bill asking "accept" or "add_supplier" is NOT counted here; the count equals waitingCount.record', async () => {
    if (!H.enginesSrc().dir) { fail++; console.log('   FAIL no engines: ' + H.enginesSrc().why); return; }
    const S = await shop();
    await S.park('accept', 'waits for your accept');
    await S.park('add_supplier', 'who is Bean Co?');
    ok('accept + add_supplier only → no row of this kind', (await S.row()) === undefined);
    await S.park('record', 'locked month');
    await S.park('record', 'unknown tender');
    const r = await S.row();
    const counts = await S.X.store.waitingCount(S.X.db, SHOP);
    ok('two record rows → count 2, equal to waitingCount.record (one count)', r && r.count === 2 && r.count === counts.record, JSON.stringify({ r, counts }));
  });

  await section('T5 · the row fits the closed output shape of GET /api/books/todo', async () => {
    if (!H.enginesSrc().dir) { fail++; console.log('   FAIL no engines: ' + H.enginesSrc().why); return; }
    const S = await shop();
    await S.park('record', 'locked month');
    const shape = require(path.join(H.API, 'lib', 'output-allowlist.js')).shapeOf('GET /api/books/todo');
    const fits = require(path.join(H.API, 'middleware', 'validate.js')).bodyEngine.compile(shape.schema);
    const wire = JSON.parse(JSON.stringify(await S.BT.todo(SHOP, await S.X.B.settingOf(S.X.db, SHOP))));
    ok('the row is in, and every row fits', wire.some((x) => x.kind === KIND) && fits(wire), JSON.stringify(fits.errors));
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
