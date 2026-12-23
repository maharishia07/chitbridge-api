/**
 * books-bill-shown-ref.test.cjs - P2-12 (R4 walk 28 Nov): a debit note's narration says the bill's NUMBER, never the raw id the rail bill is held under ("Goods returned against bill 24db6514-...").
 * HAND CASES: a bill held under its chit id 24db6514-5def-45ba-ae53-a520b74f9a31 whose printed number is INV-0042 -> "INV-0042" (the bill's own number);
 *   a manual bill held under ev:expense:e4 -> "e4"; a held id with no printed number but a posting entry MJ/2026-27/000001 -> that entry number; a ref that is readable already stays.
 * The held ref itself is untouched: it is the link the note settles the bill by (against_ref), shown is only the words.
 * Run: node tests/books-bill-shown-ref.test.cjs
 */
'use strict';
const assert = require('assert');
const store = require('../lib/books-store');
const { shownRef } = require('../lib/books-bill-ref');
const ID = '24db6514-5def-45ba-ae53-a520b74f9a31', ENTRY = '0c1d2e3f-0000-4000-8000-000000000001';
const items = [{ ref: ID, entry_id: ENTRY, amount_minor: 10000 }];
const handle = { query: async () => ({ rows: [{ entry_id: ENTRY, entry_no: 'MJ/2026-27/000001' }] }) };
(async () => {
  const real = store.billNos;
  try {
    store.billNos = async () => ({ [ID]: 'INV-0042' });
    assert.strictEqual(await shownRef(handle, 'e', items, ID), 'INV-0042', 'the bill number as printed');
    store.billNos = async () => ({});
    assert.strictEqual(await shownRef(handle, 'e', items, ID), 'MJ/2026-27/000001', 'no printed number: the entry number');
    assert.strictEqual(await shownRef(handle, 'e', [], 'ev:expense:e4'), 'an earlier bill', 'a keyed bill with no number of its own: never the client key (INVNO-1223), the sentence reader says so');
    assert.strictEqual(await shownRef(handle, 'e', [], 'SUP-77'), 'SUP-77', 'a readable ref stays');
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(await shownRef(handle, 'e', items, ID)), 'never a raw id when the books can name the bill');
  } finally { store.billNos = real; }
  console.log('books-bill-shown-ref: refusal-free, 5 passed');
})().catch((e) => { console.log('FAIL ' + e.message); process.exit(1); });
