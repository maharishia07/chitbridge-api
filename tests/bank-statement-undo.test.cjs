'use strict';
// @guard
/**
 * tests/bank-statement-undo.test.cjs - the rules of lib/bank-statement-undo.js that need no database (the rows are proved by tests/bank-statement-undo.realstack.cjs).
 * OWNS      the proof of: the posting id is an id or nothing · the list and reason are required and checked · the list must be exactly the file's live set · nothing is linked before b942 or for a non-bank entry · 503 before b942
 * FAILS WHEN  a bad id is taken, a list with a missing or extra entry passes, an empty file passes, a link is written before b942 or for a reversal, or undo does not answer 503 before b942
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const assert = require('assert');
const path = require('path');
const schemaPath = require.resolve(path.join(__dirname, '..', 'lib', 'schema.js'));
let columnThere = false;
require.cache[schemaPath] = { id: schemaPath, filename: schemaPath, loaded: true, exports: { hasColumn: async () => columnThere, hasTable: async () => columnThere } };
const Undo = require('../lib/bank-statement-undo');

const ID = '11111111-1111-4111-8111-111111111111', ID2 = '22222222-2222-4222-8222-222222222222';
const said = (fn) => { try { fn(); } catch (err) { return err; } return null; };
const saidAsync = async (fn) => { try { await fn(); } catch (err) { return err; } return null; };

(async () => {
  assert.deepStrictEqual(Undo.fileIdOf({}), {}, 'no id: nothing');
  assert.deepStrictEqual(Undo.fileIdOf({ statement_file_id: ID.toUpperCase() }), { file_id: ID }, 'an id is kept in lower case');
  assert.strictEqual(said(() => Undo.fileIdOf({ statement_file_id: 'nope' })).code, 'STATEMENT_ID_INVALID', 'a bad id is refused in words');

  assert.strictEqual(said(() => Undo.inputOf({ entry_ids: [ID], reason: ' ' })).code, 'UNDO_REASON_REQUIRED');
  assert.strictEqual(said(() => Undo.inputOf({ entry_ids: [], reason: 'Wrong file' })).code, 'UNDO_LIST_NEEDED');
  assert.strictEqual(said(() => Undo.inputOf({ entry_ids: [ID, ID], reason: 'Wrong file' })).code, 'UNDO_LIST_NEEDED', 'an entry twice is refused');
  assert.strictEqual(said(() => Undo.inputOf({ entry_ids: ['x'], reason: 'Wrong file' })).code, 'UNDO_LIST_NEEDED', 'not an id');
  assert.deepStrictEqual(Undo.inputOf({ entry_ids: [ID.toUpperCase()], reason: ' Wrong file ' }), { reason: 'Wrong file', named: [ID] });

  const live = [{ entry_id: ID }, { entry_id: ID2 }];
  assert.strictEqual(said(() => Undo.mustMatch([], [ID])).code, 'UNDO_NOTHING_LEFT', 'an empty file: nothing left');
  assert.strictEqual(said(() => Undo.mustMatch(live, [ID])).code, 'UNDO_LIST_CHANGED', 'a list that misses one');
  assert.strictEqual(said(() => Undo.mustMatch(live, [ID, ID2, '33333333-3333-4333-8333-333333333333'])).code, 'UNDO_LIST_CHANGED', 'a list with an extra');
  assert.strictEqual(said(() => Undo.mustMatch(live, [ID2, '33333333-3333-4333-8333-333333333333'])).code, 'UNDO_LIST_CHANGED', 'same size, one stranger');
  assert.strictEqual(said(() => Undo.mustMatch(live, [ID2, ID])), null, 'the exact set, in any order, passes');

  const noQuery = { query: async () => { throw new Error('no query expected'); } };
  const values = [];
  assert.deepStrictEqual(await Undo.fileColumn(noQuery, 'e', { source_ref: 'manual:bank:abc:1' }, values), { columns: '', marks: '' }, 'no file id: no column');
  columnThere = false;
  assert.deepStrictEqual(await Undo.fileColumn(noQuery, 'e', { file_id: ID, source_ref: 'manual:bank:abc:1' }, values), { columns: '', marks: '' }, 'before b942: no column, never an error');
  columnThere = true;
  assert.deepStrictEqual(await Undo.fileColumn(noQuery, 'e', { file_id: ID, reverses_entry_id: ID2, source_ref: 'manual:bank:abc:1' }, values), { columns: '', marks: '' }, 'a reversal is never linked');
  assert.deepStrictEqual(await Undo.fileColumn(noQuery, 'e', { file_id: ID, source_ref: 'manual:rent-march' }, values), { columns: '', marks: '' }, 'an entry that names no bank line is never linked');
  const kept = { query: async () => ({ rows: [{}] }) };
  const linked = await Undo.fileColumn(kept, 'e', { file_id: ID, source_ref: 'manual:bank:abc:1' }, values);
  assert.deepStrictEqual([linked.columns, linked.marks, values], [', file_id', ',$1', [ID]], 'a bank-line entry of a kept file is linked');
  const none = { query: async () => ({ rows: [] }) };
  assert.strictEqual((await saidAsync(() => Undo.fileColumn(none, 'e', { file_id: ID, source_ref: 'manual:bank:abc:1' }, []))).code, 'STATEMENT_NOT_FOUND', 'a file that is not this shop\'s is refused, nothing posted');

  columnThere = false;
  const before = await saidAsync(() => Undo.undo(noQuery, 'e', ID, { entry_ids: [ID], reason: 'Wrong file' }, null, {}));
  assert.ok(before && before.code === 'BOOKS_NOT_MIGRATED' && before.status === 503, 'before b942: 503 in words');
  /* the door: a bad id is a 404 in words; a refusal of the box keeps its own status and code; an unknown failure goes to the books' general mapping; nothing runs before b942 */
  const mounted = {};
  const router = { post: (route, ...chain) => { mounted.route = route; mounted.handler = chain[chain.length - 1]; }, get: (route, ...chain) => { mounted.dryRoute = route; mounted.dry = chain[chain.length - 1]; } };
  const answers = [];
  const deps = {
    auth: 0, noKey: 0, editor: 0, bankWriter: 0, on: 0, declaresStatuses: () => 0, checked: () => [],
    ctx: () => 'shop', byOf: () => 'person', actingOf: () => null, withEntity: async (shop, work) => work(noQuery),
    refusalOf: (err) => ({ status: 500, code: 'OTHER', detail: String(err.message) }), problem: (req, res, body) => answers.push(body)
  };
  require('../lib/bank-statement-undo-route')(router, deps);
  assert.strictEqual(mounted.route, '/bank/statements/:file_id/undo');
  await mounted.handler({ params: { file_id: 'nope' }, body: {} }, {});
  assert.strictEqual(answers[0].status, 404, 'a bad id is 404');
  await mounted.handler({ params: { file_id: ID }, body: { entry_ids: [ID], reason: 'Wrong file' } }, {});
  assert.deepStrictEqual([answers[1].status, answers[1].code], [503, 'BOOKS_NOT_MIGRATED'], 'before b942 the door says so in words');
  assert.strictEqual(mounted.dryRoute, '/bank/statements/:file_id/undo', 'the dry run is the GET of the same path');
  await mounted.dry({ params: { file_id: 'nope' } }, {});
  assert.strictEqual(answers[2].status, 404, 'the dry run: a bad id is 404');
  await mounted.dry({ params: { file_id: ID } }, { json: (out) => answers.push({ never: out }) });
  assert.deepStrictEqual([answers[3].status, answers[3].code], [503, 'BOOKS_NOT_MIGRATED'], 'the dry run before b942: 503 in words');
  console.log('bank-statement-undo ok · 26 checks');
})().catch((err) => { console.error('bank-statement-undo FAILED', err); process.exitCode = 1; });
