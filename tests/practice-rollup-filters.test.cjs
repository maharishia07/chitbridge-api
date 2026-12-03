#!/usr/bin/env node
// @guard
/** tests/practice-rollup-filters.test.cjs — the ONE parser of the firm list's column filters (lib/practice-rollup-filters), offline: every word and value is accepted, anything else is 422 in words (never ignored),
 *  no caller text ever reaches the SQL, the cursor is bound to the filters, and the keyset SQL of every sort has a value for every placeholder. The SQL itself is proved in/out per filter on a real Postgres by
 *  the realstack file of the same name. MUTANTS: parse that ignores an unknown value → "unknown value is 422"; a fragment built from the raw value → "no caller text in the SQL"; decode without f → "cursor from other filters".
 */
'use strict';
const assert = require('assert');
const F = require('../lib/practice-rollup-filters');
const R = require('../lib/practice-rollup');
let checks = 0;
const it = (what, fn) => { fn(); checks++; console.log('  ok  ' + what); };

it('every word and every whitelisted value parses (the live word role makes no SQL fragment)', () => {
  for (const word of F.WORD_LIST) for (const value of F.FILTERS[word].values) {
    const parsed = F.parse({ [word]: value });
    assert.strictEqual(parsed.key, word + '=' + value);
    assert.strictEqual(parsed.fragments.length, F.FILTERS[word].live ? 0 : 1, word + '=' + value);
    if (F.FILTERS[word].live) assert.strictEqual(parsed.role, value);
  }
});
it('fail closed: an unknown value is 422 in words, never ignored', () => {
  for (const word of F.WORD_LIST) assert.throws(() => F.parse({ [word]: 'nope' }), (e) => e.code === 'FILTER_VALUE_NOT_ALLOWED' && e.status === 422 && typeof e.words === 'string' && e.words.length > 5, word);
});
it('a word given twice (an array) or as an object is 422', () => {
  assert.throws(() => F.parse({ status: ['good', 'help'] }), (e) => e.status === 422);
  assert.throws(() => F.parse({ status: { a: 1 } }), (e) => e.status === 422);
});
it('no caller text in the SQL: an injection value is refused, and every fragment is built from a whitelisted constant', () => {
  assert.throws(() => F.parse({ status: "good' OR 1=1 --" }), (e) => e.status === 422);
  for (const word of F.WORD_LIST) for (const value of F.FILTERS[word].values) {
    if (F.FILTERS[word].live) continue;
    const fragment = F.FILTERS[word].sql(value);
    assert.ok(!/;|--|\/\*/.test(fragment), fragment);
    assert.ok(!/\$\d/.test(fragment), 'a fragment takes no parameter of its own: ' + fragment);
  }
});
it('the key is stable and cursor-binding: the same filters in any order are one key', () => {
  assert.strictEqual(F.parse({ bank: 'none', status: 'good' }).key, F.parse({ status: 'good', bank: 'none' }).key);
  assert.notStrictEqual(F.parse({ status: 'good' }).key, F.parse({ status: 'help' }).key);
});
it('a cursor from other filters is CURSOR_STALE; its own is read back', () => {
  const bound = { sort: 'urgency', held: 'all', q: '', seat: 'auditor', f: F.parse({ status: 'help' }).key };
  const cursor = R.cursorOf('urgency', bound, { status_rank: 0, action_count: 2, name_key: 'a', client_entity_id: 'c1' });
  assert.deepStrictEqual(R.decode(cursor, bound).key, [0, 2, 'a', 'c1']);
  assert.throws(() => R.decode(cursor, Object.assign({}, bound, { f: F.parse({ status: 'good' }).key })), (e) => e.code === 'CURSOR_STALE' && e.status === 400);
  assert.throws(() => R.decode(cursor, Object.assign({}, bound, { f: '' })), (e) => e.code === 'CURSOR_STALE');
});
it('matchSql names the firm and the live set and uses only $1 to $4', () => {
  const text = F.matchSql(['a = 1', 'b = 2']);
  assert.ok(text.endsWith('WHERE NOT s.pending AND a = 1 AND b = 2'));
  const used = [...new Set([...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort();
  assert.deepStrictEqual(used, [1, 2, 3, 4]);
});
it('every band tile that is a filter maps to a whitelisted word and value', () => {
  for (const [tile, [word, value]] of Object.entries(F.TILE_FILTER)) assert.ok(F.FILTERS[word] && F.FILTERS[word].values.includes(value), tile);
});
it('every sort has a value for every placeholder, first page and next, null and non-null cursor keys', () => {
  const cases = [['urgency', null], ['urgency', { key: [1, 2, 'mira', 'c4'] }], ['name', null], ['name', { key: ['mira', 'c4'] }]];
  for (const sort of ['oldest', 'due', 'ends']) cases.push([sort, null], [sort, { key: [5, 'abaco', 'c1'] }], [sort, { key: [null, 'abaco', 'c1'] }]);
  for (const [sort, cursor] of cases) {
    const { text, params } = R.pageSql(sort, cursor, 50);
    const used = new Set([...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    const highest = Math.max(...used);
    assert.strictEqual(4 + params.length, highest, sort + ' ' + JSON.stringify(cursor));
    for (let n = 5; n <= highest; n++) assert.ok(used.has(n), sort + ': $' + n + ' skipped');
    assert.strictEqual(params[0], 51);
  }
});
it('the cursor of a value sort carries the value, null kept null (the tail of the list)', () => {
  const bound = { sort: 'due', held: 'all', q: '', seat: 'auditor', f: '' };
  assert.deepStrictEqual(R.decode(R.cursorOf('due', bound, { client_entity_id: 'c9', name_key: 'z', facts: { bas: { due_in_days: 12 } } }), bound).key, [12, 'z', 'c9']);
  assert.deepStrictEqual(R.decode(R.cursorOf('due', bound, { client_entity_id: 'c9', name_key: 'z', facts: {} }), bound).key, [null, 'z', 'c9']);
});
console.log('\n  ' + checks + ' checks');
