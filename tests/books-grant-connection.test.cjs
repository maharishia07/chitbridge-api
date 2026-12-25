'use strict';
/**
 * tests/books-grant-connection.test.cjs — NET-114, the one door of an ended connection, with stand-ins for the database (the real statements run in net114-ended-connection.realstack.cjs).
 * CARD 04-network/ACC-176-AUDITOR-GRANT
 * PROVES: each giver is bound before its grants are read · a grant that still has a parent is left alone · one that lost it is ended once, the queue closed only when the giver ended it · a failure is passed up,
 * so the disconnect is refused whole (closed) · with no grant table nothing is read and the connection still ends.
 */
const assert = require('assert');
const path = require('path');
const API = path.join(__dirname, '..');
const stand = (file, exports) => { const id = require.resolve(path.join(API, file)); require.cache[id] = { id, filename: id, loaded: true, exports }; };

let hasTable = true, failing = false;
const ended = [];
stand('lib/schema.js', { hasTable: async () => hasTable, hasColumn: async () => true });
stand('lib/books-grant.js', {
  endGrant: async (client, row, by, how) => { if (failing) throw new Error('refused: the event row could not be written'); ended.push([row.grant_id, by, how.queue]); }
});
const { endingConnection, cutAtSql, holdConnections } = require(path.join(API, 'lib/books-grant-connection.js'));

function client() {
  const said = [];
  return {
    said,
    query: async (sql, params) => {
      said.push([sql, params]);
      if (/array_agg/.test(sql)) return { rows: [{ grantor: 'shop', grantees: ['keeper', 'loser'] }] };
      if (/current_setting/.test(sql)) return { rows: [{ entity: '' }] };
      if (/AS parent/.test(sql)) return { rows: [{ parent: params[0] === 'keeper' }] };
      if (/FOR UPDATE/.test(sql)) return { rows: [{ grant_id: 'kept-' + params[0], grantee_entity: 'keeper' }, { grant_id: 'lost-' + params[0], grantee_entity: 'loser' }] };
      return { rows: [] };
    }
  };
}
const edge = { type: 'agency', parent_id: 'p', child_id: 'c' };

(async () => {
  let c = client(), changed = 0;
  assert.strictEqual(await endingConnection(c, edge, 'shop', async () => { changed++; return 'edge'; }), 'edge');
  assert.strictEqual(changed, 1);
  assert.deepStrictEqual(ended, [['lost-shop', 'shop', true]], 'only the grant with no parent left is ended, the giver closes its queue');
  const binds = c.said.filter(([sql]) => /set_config\('app.current_entity'/.test(sql)).map(([, p]) => p[0]);
  assert.deepStrictEqual(binds, ['shop', ''], 'the giver is bound, then the binding is put back');

  ended.length = 0;
  await endingConnection(client(), edge, 'firm', async () => 'edge');
  assert.deepStrictEqual(ended, [['lost-shop', 'firm', false]], 'somebody else ending it writes nothing in the giver\'s queue');

  failing = true;
  await assert.rejects(endingConnection(client(), edge, 'shop', async () => 'edge'), /refused/, 'closed: a record that cannot be written refuses the whole step');
  failing = false;

  hasTable = false;
  c = client();
  await endingConnection(c, edge, 'shop', async () => 'edge');
  assert.strictEqual(c.said.length, 0, 'no grant table: nothing is read, the connection ends');

  c = client();
  await holdConnections(c, 'shop');
  assert.ok(/FOR SHARE OF e/.test(c.said[0][0]), 'a grant holds the connections it stands on');
  assert.ok(/books_access_grant\.granted_at/.test(cutAtSql()) && /g\.granted_at/.test(cutAtSql('g')), 'the rule names its row');
  console.log('books-grant-connection: ok');
})().catch((e) => { console.error(e); process.exitCode = 1; });
