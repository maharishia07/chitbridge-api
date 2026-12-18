// @guard
'use strict';
/**
 * tests/books-reversed-linked.test.cjs — queue 9zs part b: an invoice still shown paid by a receipt the bank paid back is NAMED, one note per invoice, and nothing is changed.
 * UNIT      lib/books-reversed-linked.js (pairOf, reversedLinkedIn over a stand-in handle, notesOf)
 * CARD      14-accounting/README
 * HAND CASE contact A (code C-7): receipt R1 of 436.68 on 3 Mar linked in an older pass to I1 300.00 and I2 136.68 (assumed:b); the bank paid 436.68 back on 9 Mar (reversal U1) → TWO notes, 436.68 in all.
 *           contact B: receipt R2 of 50.00 linked to I3, NO reversal → no note. contact C: receipt R3 of 80.00 linked to I4 and already set against its reversal (assumed:u) → no note.
 * It goes red when: a reversed receipt names no invoice · a receipt with no reversal is named · a settled one is named twice · a note leaves out the reminder · the reader writes (any statement but SELECT) · a pair crosses contacts or amounts.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const L = require('../lib/books-reversed-linked');
let n = 0;
const eq = (a, b, why) => { assert.deepStrictEqual(a, b, why); n++; };
const alloc = (party, receipt, invoice, minor, total, day, note) => ({ party_id: party, receipt_ref: receipt, invoice_ref: invoice, minor, total_minor: total, receipt_day: day, note: note || 'assumed:b', invoice_entry: 'e-' + invoice });
const stored = [
  alloc('A', 'R1', 'I1', 30000, 43668, '2026-03-03'), alloc('A', 'R1', 'I2', 13668, 43668, '2026-03-03'),
  alloc('B', 'R2', 'I3', 5000, 5000, '2026-03-04'),
  alloc('C', 'R3', 'I4', 8000, 8000, '2026-03-05'), alloc('C', 'R3', 'U3', 8000, 8000, '2026-03-05', 'assumed:u')
];
const reversals = [{ ref: 'U1', party_id: 'A', day: '2026-03-09', amount: 43668 }, { ref: 'U3', party_id: 'C', day: '2026-03-10', amount: 8000 }];
const pairs = L.pairOf(reversals, stored);
eq(pairs.map((p) => [p.reversal.ref, p.receipt_ref, p.links.map((l) => l.invoice_ref)]), [['U1', 'R1', ['I1', 'I2']]], 'the reversed receipt names its two invoices; the settled one (u) is not named; the receipt with no reversal (B) is not named');
eq(L.pairOf([{ ref: 'U9', party_id: 'A', day: '2026-03-09', amount: 43667 }], stored), [], 'not the exact amount: no pair');
eq(L.pairOf([{ ref: 'U9', party_id: 'B', day: '2026-03-09', amount: 43668 }], stored), [], 'another contact: no pair');
eq(L.pairOf([{ ref: 'U9', party_id: 'A', day: '2026-03-02', amount: 43668 }], stored), [], 'a reversal before the receipt cancels nothing');
eq(L.pairOf(reversals.slice(0, 1).concat([{ ref: 'U2', party_id: 'A', day: '2026-03-11', amount: 43668 }]), stored).length, 1, 'a receipt is taken once');
eq(L.pairOf([], stored), [], 'no reversal, no note');
eq(L.pairOf([{ ref: 'U8', party_id: 'A', day: '2026-06-02', amount: 43668 }], stored), [], 'same amount but 91 days after the receipt: the planner leaves it for the owner, so no note');
eq(L.pairOf([{ ref: 'U8', party_id: 'A', day: '2026-06-01', amount: 43668 }], stored).length, 1, '90 days after: still paired');

(async () => {
  const seen = [];
  const handle = { query: async (sql) => { seen.push(sql); return { rows: sql.includes('party_no') ? [{ no: 'C-7' }] : stored }; } };
  const rows = await L.reversedLinkedIn(handle, 'E', reversals.map((r) => ({ ref: r.ref, party_id: r.party_id, day: r.day, open_minor: r.amount, currency: 'AUD' })), 'AUD');
  eq(await L.reversedLinkedIn({ query: async () => { throw new Error('other currency must not be read'); } }, 'E', [{ ref: 'U1', party_id: 'A', day: '2026-03-09', open_minor: 43668, currency: 'NZD' }], 'AUD'), [], 'a reversal in another currency is not worded in this one');
  eq(rows.map((r) => [r.invoice_ref, r.minor, r.currency, r.receipt_ref, r.receipt_day, r.reversal_ref, r.party_no]), [['I1', 30000, 'AUD', 'R1', '2026-03-03', 'U1', 'C-7'], ['I2', 13668, 'AUD', 'R1', '2026-03-03', 'U1', 'C-7']], 'one row per invoice, each with its contact code, receipt and date');
  eq(rows.reduce((sum, r) => sum + r.minor, 0), 43668, 'the invoices add to the receipt that was paid back (436.68)');
  eq(seen.every((sql) => /^\s*SELECT/i.test(sql)) && seen.length >= 1, true, 'the reader only SELECTs: it never alters an allocation');
  eq(await L.reversedLinkedIn({ query: async () => { throw new Error('no read without a reversal'); } }, 'E', [], 'AUD'), [], 'no reversal: no read at all');
  await assert.rejects(L.reversedLinkedIn({ query: async () => { throw new Error('read failed'); } }, 'E', [{ ref: 'U1', party_id: 'A', day: '2026-03-09', open_minor: 43668, currency: 'AUD' }], 'AUD'), /read failed/); n++; /* fails closed: a read that fails is an error, never an empty list that says nothing is wrong */
  const money = (minor) => 'A$' + (minor / 100).toFixed(2);
  const notes = L.notesOf(rows, { A: 'Harbour Walk' }, money);
  eq(notes.length, 2, 'one note per invoice');
  eq(notes[0], 'Invoice I1 of Harbour Walk (C-7) still shows A$300.00 paid by the receipt R1 of 2026-03-03, but that money was paid back on 2026-03-09. Check it, and if the customer still owes it reopen the invoice through receivables release. Nothing was changed for you.', 'the words, with the reminder');
  const many = Array.from({ length: 23 }, (_, i) => ({ invoice_ref: 'X' + i, party_id: 'A', minor: 100, currency: 'AUD', receipt_ref: 'R', receipt_day: '2026-03-03', reversal_day: '2026-03-09' }));
  const cut = L.notesOf(many, {}, money);
  eq([cut.length, cut[20]], [21, '3 more invoices (A$3.00) show paid by receipts that were paid back. Open receivables to see each one.'], 'past 20 the rest is counted, never dropped');
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-reversed-linked.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  eq(/\b(INSERT|UPDATE|DELETE)\b/.test(source), false, 'the file holds no write statement');
  eq(fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-return-tax-basis.js'), 'utf8').includes('books-reversed-linked'), true, 'the return reads it (one notes path, excessNote)');
  console.log('books-reversed-linked: ' + n + ' checks ok');
})().catch((error) => { console.error(error); process.exitCode = 1; });
