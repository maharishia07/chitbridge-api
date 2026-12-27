'use strict';
/**
 * tests/books-journal-modules.test.cjs — ACC-676: lib/books-journal-approve, lib/books-journal-draft and lib/books-action-bankfirst, with the database stood in: one case per rule, the refusals, the fail-closed paths.
 * The same rules on a real database: tests/acc-676-approve.realstack.cjs.
 * Run: node tests/books-journal-modules.test.cjs
 */
// @guard
const assert = require('assert');
const path = require('path');
const LIB = path.join(__dirname, '..', 'lib');

const stand = (file, exports) => { const at = require.resolve(file); require.cache[at] = { id: at, filename: at, loaded: true, exports }; };
const world = { rows: [], people: {}, table: true, written: true, asked: [] };
const handle = { query: async (sql, params) => { world.asked.push(sql); return { rows: typeof world.rows === 'function' ? world.rows(sql, params) : world.rows }; } };
stand(path.join(__dirname, '..', 'db'), { withEntity: async (_store, run) => run(handle), queryAs: async (_entity, _sql, params) => ({ rows: [world.people[params[0]] || {}] }) });
stand(path.join(LIB, 'schema.js'), { hasColumn: async () => true, hasTable: async () => world.table, hasTables: async () => ({}) });
stand(path.join(LIB, 'access-events.js'), { record: async () => world.written });
const refusal = (code, status, words) => Object.assign(new Error(words), { code, status });
stand(path.join(LIB, 'books-action.js'), { refusal, asStore: async (_store, run) => run(handle) });

const approve = require('../lib/books-journal-approve'); /* named plainly, so the trace sees which test reaches which module */
const draft = require('../lib/books-journal-draft');
const { alertBankFirst } = require('../lib/books-action-bankfirst');
const refusedWith = (code) => (error) => error.code === code;
const journal = { kind: 'journal', role: 'maker', grant_id: null, actor_identity_id: 'writer' };

(async () => {
  /* rule: the switch off = nothing waits, nothing is checked, and the firm's approve door does not exist (fail-closed) */
  delete process.env.CB_JOURNALS;
  assert.strictEqual(approve.waits('journal'), false);
  await approve.refuseOwnWriter('shop', journal, { identity_id: 'writer' });
  await assert.rejects(approve.approveByFirm('shop', { named: true }, 'a', {}), refusedWith('NOT_FOUND'));
  await assert.rejects(draft.remove('shop', {}, 'x'), refusedWith('NOT_FOUND'));

  process.env.CB_JOURNALS = 'on';
  /* rule: only a journal waits */
  assert.strictEqual(approve.waits('journal'), true);
  assert.strictEqual(approve.waits('reverse'), false);

  /* refusal path: the writer, and a second seat of the same person, never approve their own */
  await assert.rejects(approve.refuseOwnWriter('shop', journal, { identity_id: 'writer' }), refusedWith('ACTION_SELF_APPROVE'));
  world.people = { writer: { email: 'a@example.com' }, second: { email: 'a@example.com' }, other: { email: 'b@example.com' } };
  await assert.rejects(approve.refuseOwnWriter('shop', journal, { identity_id: 'second' }), refusedWith('ACTION_SELF_APPROVE'));
  await approve.refuseOwnWriter('shop', journal, { identity_id: 'other' });
  /* rule: two people with nothing to compare are two people */
  world.people = {};
  await approve.refuseOwnWriter('shop', journal, { identity_id: 'other' });
  /* rule: an approval needs a named person */
  await assert.rejects(approve.approveByFirm('shop', { named: false }, 'a', {}), refusedWith('ACTION_REVIEWER_NOT_NAMED'));
  /* rule: where no outside firm may post, the owner is not left stuck with their own journal */
  world.rows = [];
  await approve.refuseOwnWriter('shop', Object.assign({}, journal, { role: 'owner' }), { identity_id: 'writer' });
  assert.strictEqual(await approve.firmMayPost(handle, 'shop'), false);
  world.rows = [{ 1: 1 }];
  assert.strictEqual(await approve.firmMayPost(handle, 'shop'), true);
  assert.strictEqual(await approve.atOnce(handle, 'shop', 'a', { ownerWriter: true }, {}, null), null, 'a firm may post: the owner journal waits');
  assert.strictEqual(await approve.atOnce(handle, 'shop', 'a', { grant_id: 'g' }, {}, null), null, 'not the owner: nothing posts at once');

  /* fail-closed: no table, no draft */
  world.table = false;
  await assert.rejects(draft.create('shop', {}, {}, {}), refusedWith('BOOKS_DRAFTS_NOT_SWITCHED_ON'));
  world.table = true;
  /* refusal path: a party on a line, too many lines, an id that is no id, a draft that is not there */
  await assert.rejects(draft.create('shop', {}, { lines: [{ party: 'p' }] }, {}), refusedWith('ACTION_PARTY_NOT_IN_V1'));
  await assert.rejects(draft.create('shop', {}, { lines: new Array(201).fill({}) }, {}), refusedWith('ACTION_BODY_INVALID'));
  await assert.rejects(draft.update('shop', {}, 'not-an-id', {}, {}), refusedWith('NOT_FOUND'));
  world.rows = [];
  await assert.rejects(draft.consume(handle, 'shop', '00000000-0000-4000-8000-000000000000', {}), refusedWith('NOT_FOUND'));
  /* rule: a save over a newer draft is refused and nothing is written */
  world.asked = [];
  world.rows = [{ updated_at: '2026-12-27T00:00:00.000Z' }];
  await assert.rejects(draft.update('shop', {}, '00000000-0000-4000-8000-000000000000', { updated_at: '2026-12-26T00:00:00.000Z' }, {}), refusedWith('DRAFT_CHANGED'));
  assert.ok(!world.asked.some((sql) => /^UPDATE/.test(sql)));

  /* rule: the owner is told once per grant; fail-closed: a record that cannot be written refuses the bank write */
  world.rows = [];
  world.written = false;
  await assert.rejects(alertBankFirst('shop', { grant_id: 'g', identity_id: 'i' }), refusedWith('ACTION_ALERT_NOT_RECORDED'));
  world.rows = [{ 1: 1 }];
  await alertBankFirst('shop', { grant_id: 'g', identity_id: 'i' });

  console.log('books-journal-modules: all cases pass');
})().catch((error) => { console.error(error); process.exitCode = 1; });
