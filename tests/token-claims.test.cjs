#!/usr/bin/env node
// @type: unit
/**
 * token-claims.test.cjs: what a sign-in token says about a person who acts for a parent shop (lib/token-claims.js). No database: a stand-in query.
 * RULE      a co-assist carries its own actor facts and access level; the parent is named when it can be read; a read that is down or refused
 *           never stops the token and never invents a name or a wider level (the server decides on the row).
 * RUN       node tests/token-claims.test.cjs
 * CARD      18-identity-sign-in-and-access/sign-in
 */
// @guard
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..');
const say = console.log.bind(console);
console.log = console.warn = console.error = () => {};
const stub = (rel, exports) => { const p = require.resolve(path.join(ROOT, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub('lib/schema', { hasColumn: async () => true });
const { parentClaims } = require(path.join(ROOT, 'lib', 'token-claims'));

let bad = 0;
const t = (name, ok, extra) => { say((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(extra))); if (!ok) bad++; };
const answers = ({ own, parent }) => async (sql) => {
  const answer = /^SELECT hat/.test(sql) ? own : parent;
  if (answer instanceof Error) throw answer;
  return { rows: answer ? [answer] : [] };
};
const actor = () => ({ identity_id: 'a1', identity_type: 'actor', parent_entity_id: 'p1', actor_key: 'k', actor_role: 'r', actor_type: 't' });

(async () => {
  const person = actor();
  const claims = await parentClaims(answers({ own: { hat: null, access_level: 'viewer' }, parent: { display_name: 'Acme', bridge_id: 'br' } }), person);
  t('a co-assist: actor facts, its own level read into the row, the parent named', claims.actor_key === 'k' && claims.access_level === 'viewer' && person.access_level === 'viewer' && claims.parent_entity_name === 'Acme' && claims.parent_bridge_id === 'br', claims);
  const other = await parentClaims(answers({ parent: { display_name: 'Acme', bridge_id: 'br' } }), { identity_type: 'store', parent_entity_id: 'p1' });
  t('another person of a parent: the parent claims only, no actor facts and no level', !('access_level' in other) && !('actor_key' in other) && other.parent_entity_id === 'p1', other);
  const down = actor();
  const without = await parentClaims(answers({ own: new Error('down'), parent: new Error('down') }), down);
  t('the reads are down: the token is still made, the shop is not named and no level is written to the row', without.parent_entity_name === null && without.parent_bridge_id === null && down.access_level === undefined && without.parent_entity_id === 'p1', without);
  say(bad ? bad + ' failed' : 'all passed');
  process.exitCode = bad ? 1 : 0;
})();
