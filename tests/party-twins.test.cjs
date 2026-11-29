/**
 * Cold walk 2026-11-29 finding 5: one supplier twice on the Parties list ("Bean Co Roasters" + "Bean Co Roasters Pty Ltd (SIT AU R5)").
 * lib/party-twins names a possible duplicate on BOTH rows (same tax id, or the same normalised name), lib/crm.list carries it as
 * `possible_duplicates`, and the create path (local-identity.mint) still answers the same row for a name typed with other case/spacing.
 * Run: node tests/party-twins.test.cjs
 */
'use strict';
const assert = require('assert');
const path = require('path');
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const { nameKey, twinsOf } = require(path.join(__dirname, '..', 'lib', 'party-twins'));
const P = (id, name, extra) => Object.assign({ party_id: id, party_no: 'P-' + id, display_name: name, tax_ids: [] }, extra || {});

/* the walk's pair: same name once the legal suffix and the "(SIT AU R5)" note go */
assert.strictEqual(nameKey('Bean Co Roasters'), nameKey('Bean Co Roasters Pty Ltd (SIT AU R5)'));
let t = twinsOf([P('3', 'Bean Co Roasters'), P('4', 'Bean Co Roasters Pty Ltd (SIT AU R5)'), P('5', 'Corner Hardware')]);
assert.deepStrictEqual(t.get('3').map((x) => [x.party_id, x.why]), [['4', 'name']]);
assert.deepStrictEqual(t.get('4').map((x) => [x.party_id, x.why]), [['3', 'name']]);
assert.ok(!t.has('5'), 'an unrelated party is not flagged');

/* the same ABN under two different names is a twin by tax id (the stronger reason comes first) */
const abn = [{ scheme: 'ABN', value: '51 824 753 556' }];
t = twinsOf([P('1', 'Acme Trading', { tax_ids: abn }), P('2', 'A. C. Trading Co', { tax_ids: [{ scheme: 'ABN', value: '51824753556' }] })]);
assert.strictEqual(t.get('1')[0].why, 'tax_id');

/* thin names never match: "Ace" and "Ace Ltd" are not evidence, and one party is never its own twin */
assert.strictEqual(nameKey('Ace Ltd'), '');
assert.strictEqual(twinsOf([P('1', 'Ace'), P('2', 'Ace Ltd')]).size, 0);
assert.strictEqual(twinsOf([P('1', 'Bean Co Roasters')]).size, 0);

/* MIN fail-closed: bad input answers no twins, never a throw or a guess */
assert.strictEqual(twinsOf(null).size, 0);
assert.strictEqual(twinsOf([null, {}, { party_id: 'x' }]).size, 0);
assert.strictEqual(nameKey(undefined), '');

/* the list answers it: assemble() output through crm.list is covered by the real-stack walk; here the source line is pinned */
assert.ok(require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'crm.js'), 'utf8').includes("party-twins').mark(parties"), 'crm.list must call party-twins mark');

/* the create path: the same name in other case / spacing is the SAME row (no second party); a different name is the hint's job, not a block */
(async () => {
  const { mint } = require(path.join(__dirname, '..', 'lib', 'local-identity'));
  const rows = [{ identity_id: 'i1', bridge_id: 'b1', display_name: 'Bean Co Roasters', user_id: '~shop.sup-0001' }];
  const query = async (sql, args) => {
    if (/FROM identities WHERE identity_id/.test(sql)) return { rows: [{ user_id: 'shop', bridge_id: 'x' }] };
    if (/lower\(btrim\(display_name\)\) = \$3/.test(sql)) return { rows: rows.filter((r) => r.display_name.toLowerCase() === args[2]) };
    throw new Error('mint tried to INSERT a second party for the same name: ' + sql.slice(0, 60));
  };
  const a = await mint('o1', '  BEAN   co roasters ', { query, ownerHandle: 'shop' });
  assert.strictEqual(a.created, false);
  assert.strictEqual(a.identity_id, 'i1');
  console.log('party-twins: 14 checks');
})().catch((e) => { console.error(e); process.exit(1); });
