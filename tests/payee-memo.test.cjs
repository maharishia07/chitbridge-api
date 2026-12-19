/**
 * payee-memo.test.cjs — FIN-128: the payee of a bank line booked straight to an account, kept BESIDE the entry (the owner 13 Dec 2026): a party, no money.
 * Proves: the memo is ONE change-log row written with the posting's own handle, and never a journal line or a party item (the source says so, and the writer runs no query) ·
 * attach: expense and other_income take payee_id; bank_expense_supplier takes its own supplier (a stranger supplier posts as before, no memo); payee_id beside a supplier or party, on bank_expense_supplier,
 * on any other kind, a stranger and a bad id are each refused in words · a replay: another payee, or a payee_id where none was kept, is another body; a legacy supplier replay and a replay that sends none are not ·
 * the answer's payee_id (stored for a duplicate, null for an entry posted before) · the reader asks for the survivor AND everyone merged into it, both directions, and counts the FULL number · a cost-blind seat gets
 * null money, null words and cost_hidden on every row, on a customer-only party too (the count stands) · the 409 is EVENT_REF_REUSED naming the entry.
 * Run: the api test runner on CI
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/payee-memo.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const store = require('../lib/books-store');
const db = require('../db');
const memo = require('../lib/payee-memo');
const guard = require('../lib/books-event-guard');
const view = require('../lib/dues-view');

const P1 = '11111111-1111-4111-8111-111111111111', P2 = '22222222-2222-4222-8222-222222222222', P3 = '33333333-3333-4333-8333-333333333333';
let checks = 0;
const same = (actual, expected, why) => { checks++; assert.deepStrictEqual(actual, expected, why); };
const refused = async (run, why) => { checks++; await assert.rejects(run, (error) => /Nothing was posted|Who was paid/.test(error.message), why); };

(async () => {
  /* the writer: one row, the posting's own handle, no query, nothing without a payee */
  const written = [];
  store.logChange = async (handle, entity, change) => { written.push({ handle, entity, change }); };
  const handle = { id: 'posting-handle', query: async () => { throw new Error('the writer must run no query'); } };
  await memo.store(handle, 'E1', 'ENTRY1', { by: 'U1', payee: P1.toUpperCase() });
  same(written.length, 1, 'one row');
  same(written[0].handle, handle, "written with the posting's handle, in the entry's own transaction");
  same([written[0].change.table_name, written[0].change.row_id, written[0].change.field, written[0].change.old], ['journal_entry', 'ENTRY1', 'payee', null], 'the home');
  same(JSON.parse(written[0].change.new), { v: 1, party_id: P1 }, 'party only, lower case, no money');
  await memo.store(handle, 'E1', 'ENTRY2', {});
  await memo.store(handle, 'E1', 'ENTRY3', null);
  same(written.length, 1, 'no payee: nothing written');
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'payee-memo.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  same(/INSERT INTO (journal_line|party_item)/i.test(source), false, 'the memo never writes a journal line or a party item');

  /* attach */
  const parties = { [P1]: { customer: true }, [P2]: { supplier: true }, [P3]: { customer: false, supplier: false } };
  db.withEntity = async (entity, run) => run({});
  store.partyOn = async (h, e, id) => parties[id] || null;
  const shop = { entity: 'E1' };
  const built = () => ({ kind: 'expense', ev: { type: 'expense' }, meta: {} });
  const got = await memo.attach(shop, 'expense', { payee_id: P1.toUpperCase() }, built());
  same([got.ev.payee, got.ev.payee_key], [P1, 'payee_id'], 'expense takes payee_id');
  same((await memo.attach(shop, 'other_income', { payee_id: P2 }, built())).ev.payee, P2, 'other_income takes payee_id');
  same((await memo.attach(shop, 'expense', {}, built())).ev.payee, undefined, 'no payee_id: no memo, as before');
  const legacy = await memo.attach(shop, 'bank_expense_supplier', { supplier: P2 }, built());
  same([legacy.ev.payee, legacy.ev.payee_key], [P2, 'supplier'], 'the supplier IS the payee on bank_expense_supplier');
  same((await memo.attach(shop, 'bank_expense_supplier', { supplier: P3 }, built())).ev.payee, undefined, 'a supplier not on the list posts as before, no memo');
  same((await memo.attach(shop, 'bank_expense_supplier', {}, built())).ev.payee, undefined, 'no supplier: nothing to keep');
  await refused(() => memo.attach(shop, 'expense', { payee_id: P1, supplier: P2 }, built()), 'beside a supplier');
  await refused(() => memo.attach(shop, 'expense', { payee_id: P1, party_id: P2 }, built()), 'beside a party_id');
  await refused(() => memo.attach(shop, 'bank_expense_supplier', { payee_id: P1, supplier: P2 }, built()), 'on bank_expense_supplier');
  await refused(() => memo.attach(shop, 'contra', { payee_id: P1 }, built()), 'on a kind that takes none');
  await refused(() => memo.attach(shop, 'expense', { payee_id: P3 }, built()), 'a stranger');
  await refused(() => memo.attach(shop, 'expense', { payee_id: 'not-an-id' }, built()), 'a bad id');
  same((await memo.attach(shop, 'contra', {}, built())).ev.payee, undefined, 'a kind that takes none, none sent');

  /* a replay: the stored memo against the sent one */
  const stored = (party) => ({ query: async () => ({ rows: party ? [{ row_id: 'ENTRY1', new: JSON.stringify({ v: 1, party_id: party }) }] : [] }) });
  const other = (event, party) => memo.isOther(stored(party), 'E1', event, 'ENTRY1');
  same(await other({ payee: P1, payee_key: 'payee_id' }, P1), false, 'same payee: a plain replay');
  same(await other({ payee: P2, payee_key: 'payee_id' }, P1), true, 'another payee_id: another body');
  same(await other({ payee: P2, payee_key: 'supplier' }, P1), true, 'another supplier: another body, any kind');
  same(await other({ payee: P1, payee_key: 'payee_id' }, null), true, 'payee_id sent, none kept: another body');
  same(await other({ payee: P2, payee_key: 'supplier' }, null), false, 'a legacy supplier replay stays a duplicate');
  same(await other({}, P1), false, 'stored, resent without one: the replay keeps the first');
  same(await other({}, null), false, 'nothing stored, nothing sent');

  /* the 409 names the entry */
  const eventSent = { source_ref: 'ev:expense:bank:1', payee: P2, payee_key: 'payee_id' };
  store.entry = async () => ({ entry_no: 'MJ/2026-27/000007' });
  const storedHandle = stored(P1);
  await assert.rejects(() => guard.refuseOtherPayee(storedHandle, 'E1', eventSent, { entry_id: 'ENTRY1' }), (error) => error.code === 'EVENT_REF_REUSED' && /MJ\/2026-27\/000007/.test(error.message), 'EVENT_REF_REUSED names the entry'); checks++;
  await guard.refuseOtherPayee(storedHandle, 'E1', Object.assign({}, eventSent, { payee: P1 }), { entry_id: 'ENTRY1', entry_no: 'MJ/1' }); checks++;

  /* the answer */
  const out = {};
  await memo.answer(out, 'E1', { kind: 'expense', ev: { payee: P1 } }, null);
  same(out.payee_id, P1, 'a new entry answers its payee');
  const nothing = {};
  await memo.answer(nothing, 'E1', { kind: 'expense', ev: {} }, null);
  same(nothing.payee_id, null, 'no payee: null');
  db.withEntity = async (entity, run) => run(stored(P2));
  const dup = {};
  await memo.answer(dup, 'E1', { kind: 'expense', ev: { payee: P1 } }, 'ENTRY1');
  same(dup.payee_id, P2, 'a duplicate answers the STORED payee, never the resent one');
  db.withEntity = async (entity, run) => run(stored(null));
  const old = {};
  await memo.answer(old, 'E1', { kind: 'bank_expense_supplier', ev: { payee: P2 } }, 'ENTRY0');
  same(old.payee_id, null, 'a replay of an entry posted before this release: payee_id null, nothing added');
  const tax = {};
  await memo.answer(tax, 'E1', { kind: 'tax_payment', ev: {} }, null);
  same('payee_id' in tax, false, 'a kind that takes none carries no key');

  /* the reader: survivor and everyone merged into it, both directions, the full count, the row shape */
  const seen = [];
  const reader = (merges, rows) => ({ query: async (text, values) => {
    seen.push(values);
    if (/customer_list/.test(text)) return { rows: merges };
    return { rows };
  } });
  const memoRow = { entry_id: 'ENTRY1', entry_no: 'MJ/2026-27/000002', posting_date: '2026-10-02', narration: 'Paid Rent', total_minor: '118000', n: '250', reversed: true };
  const merges = [{ party_id: P2, merged_into: P1 }];
  const survivorAsked = await memo.statementKeys(reader(merges, [memoRow]), 'E1', P1, '2026-10-01', '2026-10-31');
  same(seen[1][3].sort(), [memo.markOf(P1), memo.markOf(P2)].sort(), 'the survivor asked: its own and the merged-away id');
  same(survivorAsked, { payee_entries: [{ entry_id: 'ENTRY1', entry_no: 'MJ/2026-27/000002', date: '2026-10-02', what: 'Paid Rent', total_minor: 118000, reversed: true }], payee_count: 250 }, 'the row, the money read from the entry, the FULL count');
  seen.length = 0;
  await memo.statementKeys(reader(merges, []), 'E1', P2, '2026-10-01', '2026-10-31');
  same(seen[1][3].sort(), [memo.markOf(P1), memo.markOf(P2)].sort(), 'the merged-away id asked: its survivor too');
  seen.length = 0;
  const none = await memo.statementKeys(reader([], []), 'E1', P3, '2026-10-01', '2026-10-31');
  same([none, seen[1][3]], [{ payee_entries: [], payee_count: 0 }, [memo.markOf(P3)]], 'no memo: an empty list and a zero count, only its own id');

  /* a cost-blind seat: null money and words, cost_hidden, the count stands, a customer-only party too */
  const answer = { currency: 'INR', opening_minor: 5, closing_minor: 7, lines: [{ date: '2026-10-02', dr_minor: 7, cr_minor: 0 }], payee_entries: [{ entry_id: 'E', entry_no: 'N', date: '2026-10-02', what: 'Paid 118.00', total_minor: 118000, reversed: false }], payee_count: 1 };
  const blindCustomer = view.blindBooks('statement', answer, { roles: { customer: true, supplier: false } });
  same([blindCustomer.payee_entries[0].total_minor, blindCustomer.payee_entries[0].what, blindCustomer.payee_entries[0].cost_hidden, blindCustomer.payee_count, blindCustomer.closing_minor, blindCustomer.cost_hidden], [null, null, true, 1, 7, true], 'customer-only: the balance stands, the memo money goes');
  const blindSupplier = view.blindBooks('statement', answer, { roles: { customer: false, supplier: true } });
  same([blindSupplier.payee_entries[0].total_minor, blindSupplier.closing_minor, blindSupplier.payee_count, answer.payee_entries[0].total_minor], [null, null, 1, 118000], 'a supplier: everything hidden, the original untouched');
  const noMemo = { currency: 'INR', closing_minor: 7, lines: [], payee_entries: [], payee_count: 0 };
  same(view.blindBooks('statement', noMemo, { roles: { customer: true, supplier: false } }), noMemo, 'no memo rows on a customer-only party: the answer is as before');

  console.log('ok  payee-memo: ' + checks + ' checks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
