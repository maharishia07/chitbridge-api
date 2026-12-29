'use strict';
/**
 * tests/books-journal-drafts-reader.test.cjs — ACC-676: whose drafts each door of lib/books-journal-draft answers, for a firm person built by the one reader (lib/books-approval firmActorOf). The database is stood in.
 * Run: node tests/books-journal-drafts-reader.test.cjs
 */
// @guard
const assert = require('./support/counted-assert.cjs');
const path = require('path');
const LIB = path.join(__dirname, '..', 'lib');

const stand = (file, exports) => { const at = require.resolve(file); require.cache[at] = { id: at, filename: at, loaded: true, exports }; };
const ID = { own: '00000000-0000-4000-8000-000000000001', other: '00000000-0000-4000-8000-000000000002' };
const DRAFTS = [
  { draft_id: ID.own, author: 'arun', author_name: 'arun', body: { lines: [] }, updated_at: '2026-12-27T00:00:00.000Z' },
  { draft_id: ID.other, author: 'priya', author_name: 'priya', body: { lines: [] }, updated_at: '2026-12-27T00:00:00.000Z' }
];
/* the database, stood in: it narrows by author only when the statement asks, and by id only when the last parameter is one */
const handle = {
  query: async (sql, params) => {
    const asked = /author_identity_id::text = \$(\d)/.exec(sql);
    const author = asked ? params[Number(asked[1]) - 1] : null;
    const id = /draft_id = \$\d/.test(sql) ? params[params.length - 1] : null;
    const rows = DRAFTS.filter((row) => (!author || row.author === author) && (!id || row.draft_id === id));
    return { rows: /count\(\*\)/.test(sql) ? [{ n: rows.length }] : rows };
  }
};
stand(path.join(__dirname, '..', 'db'), { withEntity: async (_store, run) => run(handle), queryAs: async () => ({ rows: [] }), query: async () => ({ rows: [] }) });
stand(path.join(LIB, 'schema.js'), { hasColumn: async () => true, hasTable: async () => true });
stand(path.join(LIB, 'books.js'), { curOf: () => 'AUD' });
stand(path.join(LIB, 'books-action.js'), { refusal: (code, status, words) => Object.assign(new Error(words), { code, status }), prepareAction: async (_store, _actor, input) => ({ sent: input.body }) });

process.env.CB_JOURNALS = 'on';
const draft = require('../lib/books-journal-draft');
const { firmActorOf } = require('../lib/books-approval');
const person = (more) => firmActorOf({ identity: { identity_id: 'arun', display_name: 'arun', can_see_costs: true },acting_for_grant: 'g1', acting_firm_name: 'Firm', realIdentity: Object.assign({ identity_id: 'arun', parent_entity_id: 'firm', identity_type: 'actor' }, more) });
const authors = async (actor) => (await draft.list('shop', actor, {}, {})).drafts.map((row) => row.author_name);
const notThere = (error) => error.code === 'NOT_FOUND';

(async () => {
  const narrow = person({ can_see_costs: false });
  assert.deepStrictEqual(await authors(narrow), ['arun']);
  assert.strictEqual((await draft.list('shop', narrow, {}, {})).total, 1);
  await assert.rejects(draft.send('shop', narrow, ID.other, {}), notThere);
  await assert.rejects(draft.update('shop', narrow, ID.other, { updated_at: '2026-12-27T00:00:00.000Z' }, {}), notThere);
  await assert.rejects(draft.remove('shop', narrow, ID.other), notThere);
  await assert.rejects(draft.consume(handle, 'shop', ID.other, narrow), notThere);
  assert.ok((await draft.send('shop', narrow, ID.own, {})).sent);
  assert.deepStrictEqual(await authors(person({ can_see_costs: true })), ['arun', 'priya']);
  assert.deepStrictEqual(await authors(firmActorOf({ identity: { identity_id: 'arun', can_see_costs: true }, acting_for_grant: 'g1', realIdentity: { identity_id: 'firm', identity_type: 'entity' } })), ['arun', 'priya']);
  console.log('books-journal-drafts-reader: ok');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
