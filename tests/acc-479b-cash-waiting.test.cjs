#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/acc-479b-cash-waiting.test.cjs — AU cash-basis BAS: a bill whose payment arrived as an UNALLOCATED payment on account is NAMED in cash_waiting, never dropped silently (probe 7 Dec, move-in scenario B).
 * Contract: lib/books-cash-docs.js heldOf holds a bill with nothing applied as 'unallocated' (the engine's own R13 code) when its party has an unapplied payment on account, same side and currency, no bigger than the bill;
 *   the payment itself is named by books-return-tax-basis unmatchedNotes (one reader, one sentence each). NO figure moves: a bill with nothing applied counts 0 either way (BAS and the GST close are the same).
 * Hand figures (A$, cents). Move-in scenario B read as parties and journals: INV-2001 Bondi 110000 (sales 100000 + GST 10000), INV-2002 Northside 220000 (200000 + 20000), S-77 Southern 66000 (60000 + 6000),
 *   S-81 Southern 55000 (50000 + 5000), a GST-free cash sale 30000. Payments on account: Bondi 110000 (24 Oct), Southern 66000 (20 Nov); no allocation rows.
 *   Named: INV-2001 (Bondi's 110000 is no bigger than 110000) and S-77 (66000 is no bigger than 66000). NOT named: INV-2002 (Northside has no payment), S-81 (55000 is smaller than Southern's 66000, so size alone does not match it).
 *   cash_waiting count 2, amount 110000 + 66000 = 176000. BAS G1 30000 / 1A 0 / 1B 0 with and without the naming (the audit's 1,400 / 100 / 60 needs the allocation: the move-in lane).
 * OWNS      the stored test of the naming.   CALLED BY scripts/guards.cjs.   CARD 14-accounting
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const E = require('../lib/books-engines');
const docs = require('../lib/books-cash-docs');
const taxBasis = require('../lib/books-return-tax-basis');
const au = E.packs().packFor('AU');
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('  ok   ' + name); };

const BONDI = 'party-bondi', NORTH = 'party-north', SOUTH = 'party-south';
const chart = [{ code: '1300', role: 'debtors' }, { code: '2100', role: 'creditors' }, { code: '4000', role: 'sales' }, { code: '2200', role: 'gst_collected' }, { code: '5101', role: 'purchases' }, { code: '1220', role: 'gst_paid' }];
const bills = [
  { ref: 'INV-2001', side: 'receivable', party_id: BONDI, entry_id: 'e1', currency: 'AUD', amount_minor: '110000', kind: 'debit_note', doc_day: '2026-10-10', posting_day: '2026-10-10', reversed: false },
  { ref: 'INV-2002', side: 'receivable', party_id: NORTH, entry_id: 'e2', currency: 'AUD', amount_minor: '220000', kind: 'debit_note', doc_day: '2026-11-03', posting_day: '2026-11-03', reversed: false },
  { ref: 'S-77', side: 'payable', party_id: SOUTH, entry_id: 'e3', currency: 'AUD', amount_minor: '66000', kind: 'debit_note', doc_day: '2026-11-12', posting_day: '2026-11-12', reversed: false },
  { ref: 'S-81', side: 'payable', party_id: SOUTH, entry_id: 'e4', currency: 'AUD', amount_minor: '55000', kind: 'debit_note', doc_day: '2026-11-25', posting_day: '2026-11-25', reversed: false }
];
const line = (entry, code, dr, cr) => ({ entry_id: entry, code, dr_minor: String(dr), cr_minor: String(cr), tax_rate: null });
const lines = [
  line('e1', '1300', 110000, 0), line('e1', '4000', 0, 100000), line('e1', '2200', 0, 10000),
  line('e2', '1300', 220000, 0), line('e2', '4000', 0, 200000), line('e2', '2200', 0, 20000),
  line('e3', '5101', 60000, 0), line('e3', '1220', 6000, 0), line('e3', '2100', 0, 66000),
  line('e4', '5101', 50000, 0), line('e4', '1220', 5000, 0), line('e4', '2100', 0, 55000)
];
const payments = [
  { party_id: BONDI, side: 'receivable', currency: 'AUD', amount_minor: '110000' },
  { party_id: SOUTH, side: 'payable', currency: 'AUD', amount_minor: '66000' }
];
/** the one handle the reader asks: each statement answered by the table it reads (the SQL itself is proved on a SIT box, not here) */
const handleOf = (paymentRows) => ({
  query: async (sql) => {
    if (/p\.ref_kind IN \('on_account', 'advance'\)/.test(sql)) return { rows: paymentRows };
    if (/FROM party_item b JOIN journal_entry/.test(sql)) return { rows: bills };
    if (/a\.ref_kind = 'allocation'/.test(sql)) return { rows: [] };
    if (/FROM journal_line l JOIN ledger_account/.test(sql)) return { rows: lines };
    throw new Error('unexpected statement: ' + sql.slice(0, 60));
  }
});
const timeline = [{ from: '1900-01-01', basis: 'cash' }];
const cashSale = [{ role: 'sales_gst_free', dr_minor: 0, cr_minor: 30000 }];
const postedMoney = () => lines.filter((l) => !['1300', '2100'].includes(l.code)).map((l) => ({ role: chart.find((c) => c.code === l.code).role, dr_minor: Number(l.dr_minor), cr_minor: Number(l.cr_minor) })).concat(cashSale);

(async () => {
  await ok('heldOf: a bill with nothing applied and a same-party payment no bigger than it is named; every other shape is not', () => {
    const bill = { kind: 'debit_note', party_id: BONDI, side: 'receivable', currency: 'AUD', amount_minor: '110000' };
    const pay = (extra) => Object.assign({ party_id: BONDI, side: 'receivable', currency: 'AUD', amount_minor: '110000' }, extra);
    assert.strictEqual(docs.heldOf(bill, [], [pay()]), 'unallocated');
    assert.strictEqual(docs.heldOf(bill, [], [pay({ amount_minor: '50000' })]), 'unallocated', 'a smaller payment on account is still named');
    assert.strictEqual(docs.heldOf(bill, [], [pay({ amount_minor: '110001' })]), null, 'a bigger payment is not matched by size');
    assert.strictEqual(docs.heldOf(bill, [], [pay({ party_id: NORTH })]), null, 'another party');
    assert.strictEqual(docs.heldOf(bill, [], [pay({ currency: 'USD' })]), null, 'another currency');
    assert.strictEqual(docs.heldOf(bill, [], [pay({ side: 'payable' })]), null, 'the other side');
    assert.strictEqual(docs.heldOf(bill, [], []), null, 'no payment on account: plainly unpaid');
    assert.strictEqual(docs.heldOf(bill, [{ payer_kind: 'payment' }], [pay()]), null, 'a bill with a real payment applied keeps counting its paid share');
    assert.strictEqual(docs.heldOf(Object.assign({}, bill, { kind: 'opening_balance' }), [], [pay()]), 'opening', 'the carried-in hold stays first');
  });

  await ok('cashInputs: scenario B names INV-2001 and S-77 only (the bill the party never paid, and the bill bigger than the payment, stay plain)', async () => {
    const inputs = await docs.cashInputs(handleOf(payments), 'e', { chart }, '2026-10-01', '2026-12-31');
    const held = Object.fromEntries(inputs.documents.map((doc) => [doc.ref, doc.held || null]));
    assert.deepStrictEqual(held, { 'INV-2001': 'unallocated', 'INV-2002': null, 'S-77': 'unallocated', 'S-81': null });
  });

  await ok('the return: cash_waiting lists the two bills (count 2, 176000) and no BAS figure moves against the same shop without the naming', async () => {
    const run = async (paymentRows) => {
      const inputs = await docs.cashInputs(handleOf(paymentRows), 'e', { chart }, '2026-10-01', '2026-12-31');
      const read = au.returns.basis.read(postedMoney(), { start: '2026-10-01', end: '2026-12-31', timeline, documents: inputs.documents, allocations: inputs.allocations });
      assert.strictEqual(read.ok, true);
      return { read, labels: au.returns.bas({ period: '2026-Q2' }, read.rows).labels };
    };
    const named = await run(payments), plain = await run([]);
    assert.strictEqual(named.read.answer.cash_waiting.count, 2);
    assert.strictEqual(named.read.answer.cash_waiting.amount_minor, 176000);
    assert.deepStrictEqual(named.read.answer.cash_waiting.items.map((item) => [item.ref, item.code]), [['INV-2001', 'unallocated'], ['S-77', 'unallocated']]);
    assert.strictEqual(plain.read.answer.cash_waiting.count, 0, 'without a payment on account nothing was named (the develop behaviour)');
    ['G1', '1A', '1B', '9'].forEach((code) => assert.strictEqual(named.labels[code].minor, plain.labels[code].minor, code + ' does not move'));
    assert.strictEqual(named.labels.G1.minor, 30000);
    assert.strictEqual(named.labels['1A'].minor, 0);
    assert.strictEqual(named.labels['1B'].minor, 0);
  });

  await ok('the GST close: the named bills leave what is pending exactly as before (nothing moves)', async () => {
    const pendingOf = async (paymentRows) => {
      const inputs = await docs.cashInputs(handleOf(paymentRows), 'e', { chart }, '1900-01-01', '2026-11-30');
      return au.returns.basis.pending({ asOf: '2026-11-30', timeline, documents: inputs.documents, allocations: inputs.allocations }).rows;
    };
    assert.deepStrictEqual(await pendingOf(payments), await pendingOf([]));
  });

  await ok('unmatchedNotes: a payment on account is named in words (the source reads on_account rows; one sentence, no figure moves)', async () => {
    const handle = { query: async () => ({ rows: [{ party_id: BONDI, side: 'receivable', currency: 'AUD', open_minor: '110000' }, { party_id: SOUTH, side: 'payable', currency: 'AUD', open_minor: '66000' }] }) };
    const notes = await taxBasis.unmatchedNotes(handle, 'e', { start: '2026-10-01', end: '2026-12-31' }, 'AUD');
    assert.strictEqual(notes.length, 2);
    assert.ok(/received from/.test(notes[0]) && /paid to/.test(notes[1]) && notes.every((note) => /not matched to an invoice/.test(note)));
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-unmatched-receipts.js'), 'utf8'); /* the ONE reader of unmatched receipts holds the SQL since REQ-CASH-UNLINKED-RECEIPTS S1 */
    assert.ok(/p\.ref_kind = 'on_account' AND \$\{require\('\.\/books-allocation-sql'\)\.notCreditNoteSql\('p'\)\}/.test(source), 'the reader takes the on_account payments of a move-in, not its credit notes (through the one credit-note fragment)');
  });

  console.log(pass + ' passed');
})().catch((error) => { console.log('  FAIL ' + error.message); process.exitCode = 1; });
