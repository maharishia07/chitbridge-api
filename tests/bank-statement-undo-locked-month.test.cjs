'use strict';
// @guard
/**
 * tests/bank-statement-undo-locked-month.test.cjs - "Undo this statement" in a month the books have locked: refused through problem() with the books' own code, and NOTHING moves.
 * OWNS      the failure-direction proof of lib/bank-statement-undo.js mustBeOpenMonths (the lock test, one per month the entries sit in): a soft-locked month answers 409 PERIOD_LOCKED, a hard-locked month PERIOD_LOCKED, a closed year YEAR_CLOSED
 *           · undo() writes no reversal, no event and no row when it refuses · the dry run (GET) says the same code and words with may false · the route paints both through problem() with that code (not a 500)
 * FAILS WHEN  a locked month lets a reversal through, the lock test is dropped from the pre-flight, the dry run says may when the undo would refuse, or the route answers anything but the refusal's own status and code
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * No database: the books run on the in-memory store (tests/support/books-harness.cjs); the statement tables are a scripted db. The rows of a real undo are proved by tests/bank-statement-undo.realstack.cjs.
 * Run: node tests/bank-statement-undo-locked-month.test.cjs
 */
const assert = require('assert');
const path = require('path');
const schemaPath = require.resolve(path.join(__dirname, '..', 'lib', 'schema.js'));
const H = require('./support/books-harness.cjs');

const SHOP = '11111111-1111-4111-8111-111111111111', FILE = '33333333-3333-4333-8333-333333333333', ACCOUNT = '44444444-4444-4444-8444-444444444444', ENTRY = '55555555-5555-4555-8555-555555555555';
const FY = '2026-27';
let n = 0;
const ok = async (what, fn) => { await fn(); n++; console.log('  ok  ' + what); };
const said = async (fn) => { try { await fn(); } catch (err) { return err; } return null; };

(async () => {
  const X = H.load();
  if (!X.src.dir) { console.log('SKIP: ' + X.src.why); return; }
  const { B, T, store, db: books } = X;
  require(path.join(H.API, 'lib', 'shop-clock')).set('2026-11-20T06:00:00Z');
  await B.enable(books, SHOP, { by: SHOP, today: '2026-10-01', country: 'IN' });
  /* the harness stubs the schema for the books; the statement box and its link column are added to that answer, every other question goes to it as before */
  const schema = require.cache[schemaPath] ? require.cache[schemaPath].exports : require('../lib/schema');
  const hadColumn = schema.hasColumn, hadTable = schema.hasTable;
  schema.hasColumn = async (table, column) => (table === 'journal_entry' && column === 'file_id') || hadColumn(table, column);
  schema.hasTable = async (table) => ['bank_statement_file', 'bank_statement_file_event', 'books_action_step'].includes(table) || hadTable(table);
  const Undo = require('../lib/bank-statement-undo');

  /* the statement's own tables, scripted; every other query (the books) goes to the in-memory store. A write of any kind is recorded. */
  const file = { id: FILE, account_id: ACCOUNT, period_from: '2026-10-01', period_to: '2026-10-31', name: 'oct.csv' };
  const live = [{ entry_id: ENTRY, entry_no: 'J-0001', posting_date: '2026-10-14', source_chit_id: null, source_ref: 'manual:bank:abc:1', total_minor: 150000, narration: 'Bank line' }];
  const writes = [];
  const db = {
    query: async (sql, args) => {
      if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) writes.push(sql.slice(0, 60));
      if (/FROM bank_statement_file WHERE id/.test(sql)) return { rows: [file] };
      if (/pg_advisory_xact_lock/.test(sql)) return { rows: [] };
      if (/FROM journal_entry x\s+WHERE x.entity_id = \$1 AND x.file_id/.test(sql)) return { rows: live };
      if (/FROM bank_rec_log|books_action_step|FROM party_item/.test(sql)) return { rows: [] };
      return books.query(sql, args);
    }
  };
  let reversals = 0;
  const realReverse = B.reverseEntry;
  B.reverseEntry = async (...args) => { reversals++; return realReverse(...args); };
  const entriesBefore = () => T.entries.length;
  const lock = async (status, months) => { for (const p of months) await store.setPeriodStatus(books, SHOP, FY, p, status, SHOP, 'month end'); };
  const named = { entry_ids: [ENTRY], reason: 'Wrong file' };
  /* the books year must exist before a month can be locked: one test of the lock itself, then the months */

  await ok('control: October is open, so the books\' lock test passes (the refusals below come from the lock, not from a broken rig)', async () => {
    await require('../lib/bank-rec-signoff').mustBeOpen(db, SHOP, '2026-10-14');
  });

  await lock('soft_locked', [7]); /* period 7 = October in an Indian financial year */
  const before = entriesBefore();

  await ok('1 undo of a statement whose entry sits in a soft-locked month: 409 PERIOD_LOCKED, in the engine\'s words', async () => {
    const err = await said(() => Undo.undo(db, SHOP, FILE, named, SHOP, {}));
    assert.ok(err, 'the undo went through a locked month');
    assert.strictEqual(err.code, 'PERIOD_LOCKED');
    assert.strictEqual(err.status, 409);
    assert.ok(/lock/i.test(err.message), err.message);
  });
  await ok('2 …and nothing moved: no reversal asked of the one writer, no entry added, no statement event, no write of any kind', async () => {
    assert.strictEqual(reversals, 0, 'reverseEntry was called');
    assert.strictEqual(entriesBefore(), before, 'an entry was written');
    assert.deepStrictEqual(writes, [], 'a statement write was made: ' + writes.join(' | '));
  });
  await ok('3 the dry run (GET) says the same: may false, with the same code and the same words', async () => {
    const dry = await Undo.dryRun(db, SHOP, FILE);
    assert.strictEqual(dry.may, false);
    assert.strictEqual(dry.why.code, 'PERIOD_LOCKED');
    const err = await said(() => Undo.undo(db, SHOP, FILE, named, SHOP, {}));
    assert.strictEqual(dry.why.words, err.message, 'the dry run and the undo say different things');
    assert.strictEqual(dry.live.length, 1, 'the dry run still shows the entries it would have taken back');
    assert.deepStrictEqual(writes, [], 'the dry run wrote');
  });
  await ok('4 a hard-locked month is refused the same way (PERIOD_LOCKED), a closed year is YEAR_CLOSED', async () => {
    await lock('hard_locked', [7]);
    const hard = await said(() => Undo.undo(db, SHOP, FILE, named, SHOP, {}));
    assert.ok(hard && hard.code === 'PERIOD_LOCKED' && hard.status === 409, hard && hard.code);
    await lock('hard_locked', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const closed = await said(() => Undo.undo(db, SHOP, FILE, named, SHOP, {}));
    assert.ok(closed && closed.code === 'YEAR_CLOSED' && closed.status === 409, closed && closed.code);
    assert.strictEqual(reversals, 0);
    assert.strictEqual(entriesBefore(), before);
    assert.deepStrictEqual(writes, []);
  });
  await ok('5 one entry in a locked month is enough: a statement across two months with only the second locked is refused whole', async () => {
    await lock('open', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    await lock('soft_locked', [8]); /* November */
    const two = [Object.assign({}, live[0]), Object.assign({}, live[0], { entry_id: '66666666-6666-4666-8666-666666666666', entry_no: 'J-0002', posting_date: '2026-11-03' })];
    live.splice(0, live.length, ...two);
    const err = await said(() => Undo.undo(db, SHOP, FILE, { entry_ids: two.map((row) => row.entry_id), reason: 'Wrong file' }, SHOP, {}));
    assert.ok(err && err.code === 'PERIOD_LOCKED' && err.status === 409, err && err.code);
    assert.strictEqual(reversals, 0, 'the October entry was reversed before November refused');
    assert.deepStrictEqual(writes, []);
  });

  await ok('6 the route: POST answers through problem() with status 409 and code PERIOD_LOCKED, GET answers may false with that code; neither is a 500', async () => {
    const mounted = {}, answers = [], json = [];
    const router = { post: (route, ...chain) => { mounted.post = chain[chain.length - 1]; }, get: (route, ...chain) => { mounted.get = chain[chain.length - 1]; } };
    const deps = {
      auth: 0, noKey: 0, editor: 0, bankWriter: 0, on: 0, declaresStatuses: () => 0, checked: () => [],
      ctx: () => SHOP, byOf: () => SHOP, actingOf: () => null, withEntity: async (shop, work) => work(db),
      refusalOf: (err) => ({ status: err.status || 500, code: err.code || 'OTHER', detail: String(err.message) }), problem: (req, res, body) => answers.push(body)
    };
    require('../lib/bank-statement-undo-route')(router, deps);
    await mounted.post({ params: { file_id: FILE }, body: { entry_ids: live.map((row) => row.entry_id), reason: 'Wrong file' }, books: { enabled: true } }, {});
    assert.deepStrictEqual([answers[0] && answers[0].status, answers[0] && answers[0].code], [409, 'PERIOD_LOCKED']);
    await mounted.get({ params: { file_id: FILE }, books: { enabled: true } }, { json: (out) => json.push(out) });
    assert.ok(json.length === 1 && json[0].may === false && json[0].why && json[0].why.code === 'PERIOD_LOCKED', JSON.stringify(json[0]));
    assert.strictEqual(reversals, 0);
    assert.deepStrictEqual(writes, []);
  });

  B.reverseEntry = realReverse;
  console.log('bank-statement-undo-locked-month ok · ' + n + ' checks');
})().catch((err) => { console.error('bank-statement-undo-locked-month FAILED', err); process.exitCode = 1; });
