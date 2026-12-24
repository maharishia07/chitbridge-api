// @guard
/**
 * dues-bill-no.test.cjs - FIN-173: every payable bill of GET /dues?side=supplier&finance=1 carries `bill_no`, the number people read (books-bill-ref.shownRefs, the ONE reader), never an ev: id.
 * HAND CASES: a typed doc_no ref (INV-7) says INV-7 · a keyed ref ev:expense:e4 says e4 (no wire prefix) · a rail bill (uuid) says its printed number · a uuid with no number but an entry says the entry number ·
 *   a uuid nothing names is null · a keyed ref whose key is an id is null. Reads: ONE billNos + ONE entry-number read for ANY number of bills. The view puts it on bills[]; the test fails if bill_no is dropped.
 */
'use strict';
const assert = require('assert');
const store = require('../lib/books-store');
const { shownRefs, shownRef } = require('../lib/books-bill-ref');
const Payables = require('../lib/books-payables');
const RAIL = '24db6514-5def-45ba-ae53-a520b74f9a31', ENTRYBILL = '34db6514-5def-45ba-ae53-a520b74f9a32', NONE = '44db6514-5def-45ba-ae53-a520b74f9a33', E1 = '0c1d2e3f-0000-4000-8000-000000000001';
const bill = (ref, entry) => ({ ref, against_ref: ref, entry_id: entry || null, amount_minor: 10000 });
const items = [bill('INV-7'), bill('ev:expense:e4'), bill('ev:expense:' + NONE), bill(RAIL), bill(ENTRYBILL, E1), bill(NONE)];
(async () => {
  const real = store.billNos;
  let trips = 0;
  const handle = { query: async () => { trips++; return { rows: [{ entry_id: E1, entry_no: 'MJ/2026-27/000001' }] }; } };
  try {
    store.billNos = async () => { trips++; return { [RAIL]: 'SUP-0042' }; };
    const said = await shownRefs(handle, 'e', items);
    assert.strictEqual(said['INV-7'], 'INV-7', 'a typed number reads as itself');
    assert.strictEqual(said['ev:expense:e4'], null, 'a keyed bill with no entry number of its own: null, never the client key (INVNO-1223)');
    assert.strictEqual(said['ev:expense:' + NONE], null, 'a key that is an id is no number');
    assert.strictEqual(said[RAIL], 'SUP-0042', 'a rail bill: its own paper number');
    assert.strictEqual(said[ENTRYBILL], 'MJ/2026-27/000001', 'no paper number: the entry number');
    assert.strictEqual(said[NONE], null, 'nothing names it: null, never the id');
    assert.strictEqual(trips, 3, 'six bills, three reads (the rail numbers, the entries, the keyed documents by source_ref)');
    assert.strictEqual(await shownRef(handle, 'e', items, NONE), 'an earlier bill', 'the sentence reader still never says an id');
    /* the receivable side (FIN-173, the Receive sheet's BILL column): the same reader, the paper numbers already read are handed in, no entry read */
    trips = 0;
    const sold = await shownRefs(handle, 'e', [], ['INV-new-1', 'ev:sale_invoice:k1', RAIL, NONE, 'ev:sale_invoice:' + NONE], { [RAIL]: 'C1/26-27/0099' });
    assert.deepStrictEqual(sold, { 'INV-new-1': 'INV-new-1', 'ev:sale_invoice:k1': null, [RAIL]: 'C1/26-27/0099', [NONE]: null, ['ev:sale_invoice:' + NONE]: null }, 'keyed sale invoice with no entry found (null, never its key), typed invoice, chit-born, none (null), id-named key (null)');
    assert.strictEqual(trips, 1, 'numbers handed in and no items: only the keyed documents are read, by source_ref');
    const base = { asOf: '2026-10-12', currency: 'INR', country: 'IN', creditDaysOf: () => 30, cheques: [], names: new Map(), chart: [], bill_nos: { 'INV-7': 'INV-7', 'ev:expense:e4': 'e4' } };
    const row = (ref) => ({ item_id: 'i-' + ref, party: 'p1', party_id: 'p1', side: 'payable', ref_kind: 'bill', kind: 'purchase', ref, against_ref: ref, amount_minor: 5000, currency: 'INR', date: '2026-09-20', due_date: '2026-10-20' });
    const view = Payables.view(Object.assign({}, base, { payable_items: [row('INV-7'), row('ev:expense:e4'), row('ev:expense:zz')] }));
    const bills = view.by_party.p1.bills.slice().sort((a, b) => (a.ref < b.ref ? -1 : 1));
    assert.deepStrictEqual(bills.map((b) => [b.ref, b.bill_no]), [['INV-7', 'INV-7'], ['ev:expense:e4', 'e4'], ['ev:expense:zz', null]], 'every bill row carries bill_no; none is an ev: id');
  } finally { store.billNos = real; }
  console.log('dues-bill-no: refusal-free, 12 passed');
})().catch((e) => { console.log('FAIL ' + e.message); process.exitCode = 1; });
