/**
 * place-of-supply-tag.test.cjs — the tag a money-in entry keeps of the place of supply it was taxed under (L1-INV-POS, the owner 13 Dec 2026).
 * Proves: a derived place is written as ONE change-log row {v:1,state,source,assumed} on the entry (table journal_entry, field place_of_supply) with the handle it is given (the posting's own) ·
 * assumed is true only when the place says exactly true · no place (a border pack, an unregistered shop) writes nothing · a place with no state writes nothing (fail closed) · tagsOf reads it back.
 * Run: the api test runner on CI
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/place-of-supply-tag.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const assert = require('assert');
const store = require('../lib/books-store');
const tag = require('../lib/place-of-supply-tag');

(async () => {
  const written = [];
  store.logChange = async (handle, entity, change) => { written.push({ handle, entity, change }); };
  const handle = { id: 'posting-handle' };
  await tag.store(handle, 'E1', 'ENTRY1', { by: 'U1', place_of_supply: { state: '33', source: 'shop', assumed: true } });
  assert.strictEqual(written.length, 1, 'one row');
  assert.strictEqual(written[0].handle, handle, "written with the posting handle, in the entry's own transaction");
  assert.deepStrictEqual([written[0].change.table_name, written[0].change.row_id, written[0].change.field], ['journal_entry', 'ENTRY1', 'place_of_supply']);
  assert.deepStrictEqual(JSON.parse(written[0].change.new), { v: 1, state: '33', source: 'shop', assumed: true });
  await tag.store(handle, 'E1', 'ENTRY2', { place_of_supply: { state: '29', source: 'customer' } });
  assert.strictEqual(JSON.parse(written[1].change.new).assumed, false, 'assumed is true only when the place says exactly true');
  await tag.store(handle, 'E1', 'ENTRY3', {});
  await tag.store(handle, 'E1', 'ENTRY4', { place_of_supply: { source: 'shop', assumed: true } });
  assert.strictEqual(written.length, 2, 'no place, or a place with no state: nothing written');
  const db = { query: async (text, values) => ({ rows: [{ row_id: 'ENTRY1', new: written[0].change.new }].filter((r) => values[3].indexOf(r.row_id) >= 0) }) };
  const got = await tag.tagsOf(db, 'E1', ['ENTRY1', 'ENTRY9']);
  assert.deepStrictEqual([...got.entries()], [['ENTRY1', { state: '33', source: 'shop', assumed: true }]], 'read back; an untagged entry is not in the map');
  assert.strictEqual((await tag.tagsOf(db, 'E1', [])).size, 0);
  console.log('ok  place-of-supply-tag: 9 checks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
