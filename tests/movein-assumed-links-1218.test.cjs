// @guard
'use strict';
/**
 * tests/movein-assumed-links-1218.test.cjs — ASSUMED PAYMENT LINKS FOR SALES (lane cash-bas-links-1218; the owner 18 Dec 2026; PM/verify/CASH-BAS-ASSUMED-LINKS-1218.md).
 * Made-up contacts and figures, written BEFORE the rule. Minor units. Per contact, in date order:
 *   A: invoices I1 100.00 (1 Jul) · I2 200.00 (2 Jul) · I3 300.00 (3 Jul) · I4 150.00 (4 Jul); receipts R1 200.00 (10 Jul) → rule a (I2 is exactly 200.00) · R2 400.00 (11 Jul) → rule b (I1 + I3 are consecutive open invoices, 100 + 300)
 *      · R3 100.00 (12 Jul) → rule c (nothing equals it, no run: part-pays I4, which then owes 50.00)
 *   B: invoices J1 500.00 (1 Jul) · J2 300.00 (2 Jul); receipt P1 600.00 (5 Jul) → rule c (J1 500, J2 100) · a REVERSAL of 600.00 (6 Jul) undoes P1 (no link stands, J1 and J2 are open again)
 *      · receipt P2 800.00 (7 Jul) → rule b (J1 + J2 = 800.00). Without the undo P1 would have used them and P2 (800.00 > 200.00 open) would be on account: G1 would count 600 + 0, not 800.
 *   C: invoice K1 100.00 (1 Jul) · credit note 40.00 (2 Jul: K1 owes 60.00) · receipt Z1 250.00 (3 Jul) → more than the 60.00 open: ON ACCOUNT, not linked · receipt Z2 60.00 (4 Jul) → rule a
 * HAND: links = 7 allocations; 6 payments linked (R1 R2 R3 P2 Z2 → 5 receipts, P2 two rows) → payments 5; on account 1 (Z1); reversed 1.
 * It goes red when: a rule is dropped (the matching changes) · the reversal is not undone (B counts twice) · a receipt larger than what is open is linked · a credit note is treated as a payment · bills (the payable side) are linked · the stamp is lost · the cash read stops seeing the allocations.
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Assumed = require('../lib/move-in-assumed-links');
const Ledger = require('../lib/move-in-ledger');
const AU = require('../lib/reg-au');
const E = require('../lib/books-engines');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };

let seq = 0;
const ev = (kind, party_id, ref, day, amount) => ({ kind, party_id, ref, day, amount, seq: seq++ });
const events = [
  ev('inv', 'A', 'I1', '2026-07-01', 10000), ev('inv', 'A', 'I2', '2026-07-02', 20000), ev('inv', 'A', 'I3', '2026-07-03', 30000), ev('inv', 'A', 'I4', '2026-07-04', 15000),
  ev('pay', 'A', 'R1', '2026-07-10', 20000), ev('pay', 'A', 'R2', '2026-07-11', 40000), ev('pay', 'A', 'R3', '2026-07-12', 10000),
  ev('inv', 'B', 'J1', '2026-07-01', 50000), ev('inv', 'B', 'J2', '2026-07-02', 30000),
  ev('pay', 'B', 'P1', '2026-07-05', 60000), ev('unpay', 'B', 'U1', '2026-07-06', 60000), ev('pay', 'B', 'P2', '2026-07-07', 80000),
  ev('inv', 'C', 'K1', '2026-07-01', 10000), ev('cn', 'C', 'CN1', '2026-07-02', 4000), ev('pay', 'C', 'Z1', '2026-07-03', 25000), ev('pay', 'C', 'Z2', '2026-07-04', 6000)
];
const plan = Assumed.planAssumed(events.slice().reverse(), 'AUD'); /* the order of the input is not the order of the books: the plan sorts by day */
const shown = plan.links.map((link) => [link.credit_ref, link.against_ref, link.amount_minor, link.rule]).sort();
eq(shown, [
  ['P2', 'J1', 50000, 'b'], ['P2', 'J2', 30000, 'b'],
  ['R1', 'I2', 20000, 'a'], ['R2', 'I1', 10000, 'b'], ['R2', 'I3', 30000, 'b'], ['R3', 'I4', 10000, 'c'],
  ['Z2', 'K1', 6000, 'a']
], 'each receipt to its invoices by the rule that fits it first');
eq([plan.payments, plan.onAccount.map((row) => [row.ref, row.minor]), plan.reversed], [5, [['Z1', 25000]], 1], '5 receipts linked, the one larger than what is open stays on account, 1 reversal undone');
eq(plan.links.some((link) => link.credit_ref === 'P1'), false, 'the reversed receipt P1 leaves no link (else G1 counts it twice)');
eq(plan.settled.map((row) => [row.credit_ref, row.against_ref, row.amount_minor, row.rule]), [['P1', 'U1', 60000, 'u']], 'the reversed receipt is set against the entry that reversed it, so no note says it waits for an invoice');
eq(plan.links.filter((link) => link.credit_ref === 'R1' || link.credit_ref === 'R2').reduce((sum, link) => sum + link.amount_minor, 0), 60000, 'linked amounts add to the receipts (200.00 + 400.00), integer cents');
eq(Assumed.planAssumed([], 'AUD').links, [], 'nothing to do');

/* a receipt entered, reversed and entered again ON THE SAME DAY (xero3 2026-03-10, 8,103.48): read in the order the books were written, the second one links; read receipts-before-reversals it would not */
const sameDay = Assumed.planAssumed([ev('inv', 'S', 'S1', '2026-03-01', 810348), ev('pay', 'S', 'SP1', '2026-03-10', 810348), ev('unpay', 'S', 'SU1', '2026-03-10', 810348), ev('pay', 'S', 'SP2', '2026-03-10', 810348)], 'AUD');
eq(sameDay.settled.map((row) => [row.credit_ref, row.against_ref]), [['SP1', 'SU1']], 'the first receipt is settled against its reversal');
eq(sameDay.links.map((link) => [link.credit_ref, link.against_ref, link.amount_minor, link.rule]), [['SP2', 'S1', 810348, 'a']], 'the re-entered receipt pays the invoice; the reversed one leaves no link');

/* what a row of the debtors control is: from its sign and the ledgers its journal touched, never from a word */
const row = (over) => Object.assign({ ref_kind: 'bill', kind: 'debit_note', amount_minor: 100, dr_asset: false, cr_asset: false, has_other: true }, over);
eq(Assumed.kindOfRow(row({})), 'inv', 'a debit with income is an invoice');
eq(Assumed.kindOfRow(row({ has_other: true, cr_asset: true })), 'inv', 'a debit that credits an asset AND carries GST or income (an invoice re-posted against a loan ledger, xero3 50219) is an invoice, not a reversed receipt');
eq(Assumed.kindOfRow(row({ has_other: false, cr_asset: true })), 'unpay', 'a debit that credits the bank and touches no income is a reversed receipt');
eq(Assumed.kindOfRow(row({ kind: 'opening_balance' })), null, 'the carried-in opening balance is not an invoice here');
eq(Assumed.kindOfRow(row({ ref_kind: 'advance', kind: 'payment', amount_minor: -100 })), 'pay', 'a credit filed as a payment (an advance) is a receipt');
eq(Assumed.kindOfRow(row({ ref_kind: 'on_account', amount_minor: -100, dr_asset: true })), 'pay', 'a credit against a bank debit is a receipt');
eq(Assumed.kindOfRow(row({ ref_kind: 'on_account', amount_minor: -100 })), 'cn', 'a credit with no bank side is a credit note');
eq(Assumed.stampOf('b'), 'assumed:b', 'the stamp'); eq([Assumed.isAssumed('assumed:c'), Assumed.isAssumed('hello'), Assumed.isAssumed(null)], [true, false, false], 'the one reader of the stamp');
eq(Assumed.noteOf(plan), '5 payments matched to sales invoices by assumption, check them: the books were moved in without the report that says which invoice each payment paid. 1 larger than what the customer had open stay on account.', 'the owner sentence');
eq(Assumed.noteOf({ payments: 0, onAccount: [] }), null, 'no sentence when nothing was matched');

/* a receipt read from its lines (the journal export has no source word) */
eq(Ledger.receiptOf([{ role: 'debtors', party_id: 'A', cr_minor: 100, dr_minor: 0 }, { role: null, nature: 'asset', dr_minor: 100, cr_minor: 0 }]), true, 'Dr bank / Cr debtors is a receipt');
eq(Ledger.receiptOf([{ role: 'debtors', party_id: 'A', cr_minor: 100, dr_minor: 0 }, { role: null, nature: 'income', dr_minor: 100, cr_minor: 0 }]), false, 'Dr sales / Cr debtors is a credit note');
eq(Ledger.receiptOf([{ role: 'debtors', party_id: 'A', cr_minor: 100, dr_minor: 0 }, { role: null, nature: 'expense', dr_minor: 100, cr_minor: 0 }]), false, 'a write-off is not a receipt');

/* the same links read by the pack's cash basis (one calculation, not here): GST released by what was paid; nothing without the links */
const sale = (ref, date, net, gst) => ({ ref, kind: 'sale', date, lines: [{ role: 'sales', cr_minor: net, dr_minor: 0 }, { role: 'gst_collected', cr_minor: gst, dr_minor: 0 }, { role: 'debtors', dr_minor: net + gst, cr_minor: 0 }] });
const docs = [sale('I1', '2026-08-03', 100000, 10000), sale('I2', '2026-08-10', 200000, 20000)];
const asLinks = Assumed.planAssumed([ev('inv', 'A', 'I1', '2026-08-03', 110000), ev('inv', 'A', 'I2', '2026-08-10', 220000), ev('pay', 'A', 'R1', '2026-08-20', 110000), ev('pay', 'A', 'R2', '2026-09-05', 100000)], 'AUD');
eq(asLinks.links.map((link) => [link.against_ref, link.amount_minor, link.rule]), [['I1', 110000, 'a'], ['I2', 100000, 'c']], 'a whole invoice (a), then half of the next (c)');
const boxes = (allocations) => {
  const timeline = [{ from: '1900-01-01', basis: 'cash' }];
  const held = [].concat(...docs.map((doc) => doc.lines.filter((line) => line.role !== 'debtors')));
  const read = AU.returns.basis.read(held, { start: '2026-07-01', end: '2026-09-30', timeline, documents: docs.map((doc) => Object.assign({}, doc, { gross_minor: doc.lines.find((l) => l.role === 'debtors').dr_minor, posted: doc.lines.filter((line) => line.role !== 'debtors') })), allocations });
  assert.strictEqual(read.ok, true);
  const labels = AU.returns.bas({ period: '2026-Q1', simpler: false }, read.rows).labels;
  return [Number(labels['1A'].minor), Number(labels.G1.minor)];
};
eq(boxes(asLinks.links.map((link) => ({ doc: link.against_ref, on: link.date, amount_minor: link.amount_minor }))), [19091, 210000], 'with the assumed links: G1 2,100.00 (1,100 + 1,000 paid), 1A 190.91 (100 + 200 x 1,000 / 2,200 half up)');
eq(boxes([]), [0, 0], 'without links (as moved in) the same quarter reads nothing: the gap this closes');

/* the stamp rides on the allocation's party rows: named by within(), read by the row writer, never leaking out of it */
const Stamp = require('../lib/books-item-stamp');
const half = { party: 'A', ref: 'R1', against_ref: 'I1', ref_kind: 'allocation', amount_minor: -100, currency: 'AUD' };
eq(E.itemRow(half, 'acc', {}).note, null, 'outside within: no note');
eq(Stamp.within('assumed:b', () => E.itemRow(half, 'acc', {}).note), 'assumed:b', 'inside within: the row carries the stamp');
eq(Stamp.within('assumed:b', () => E.itemRow(half, 'acc', { note: 'their own word' }).note), 'their own word', 'a note the caller gave the row wins');
eq(Stamp.within('', () => Stamp.current()), null, 'a blank note names nothing');
eq(Stamp.within('x'.repeat(400), () => Stamp.current().length), 300, 'a long note is cut at 300');
eq([Stamp.within('assumed:a', () => Stamp.within('assumed:c', () => Stamp.current())), Stamp.current()], ['assumed:c', null], 'the inner note wins inside, nothing is left outside');

/* an unlinked receipt (filed as an advance) still names the invoice that waits on it: books-cash-docs openPayments reads advances as well as on_account rows */
(async () => {
  const CashDocs = require('../lib/books-cash-docs');
  const bill = { ref: 'I9', side: 'receivable', party_id: 'A', entry_id: 'e1', currency: 'AUD', amount_minor: 110000, kind: 'debit_note', doc_day: '2026-08-03', posting_day: '2026-08-03', reversed: false };
  const handle = { query: async (text) => ({ rows: /ref_kind = 'bill'/.test(text) ? [bill] : /ref_kind IN \('on_account', 'advance'\)/.test(text) ? [{ party_id: 'A', side: 'receivable', currency: 'AUD', amount_minor: 50000 }] : [] }) };
  const read = await CashDocs.cashInputs(handle, 'shop', { pack: AU, chart: [] }, '2026-07-01', '2026-09-30');
  eq(read.documents.map((doc) => [doc.ref, doc.held]), [['I9', 'unallocated']], 'an invoice with no link while its customer holds an unlinked advance is held "unallocated", not silently unpaid');
})().catch((error) => { console.error(error); process.exitCode = 1; });

/* the unmatched-receipt notes: one sentence per receipt left unlinked, none for a credit note on account (it is not money received) and none for a reversed receipt (set against its reversal) */
(async () => {
  const Basis = require('../lib/books-return-tax-basis'), Parties = require('../lib/books-store-parties'), realNames = Parties.partyNames;
  let sql = '';
  const three = [{ party_id: 'p1', side: 'receivable', currency: 'AUD', open_minor: '15190' }, { party_id: 'p1', side: 'receivable', currency: 'AUD', open_minor: '15190' }, { party_id: 'p2', side: 'receivable', currency: 'AUD', open_minor: '500' }];
  Parties.partyNames = async () => ({ p1: 'Contact C0033', p2: 'Contact C0034' });
  try {
    const notes = await Basis.unmatchedNotes({ query: async (text) => { sql = text; return { rows: three }; } }, 'shop', { start: '2024-01-01', end: '2024-01-31' }, 'AUD');
    eq(notes.length, 3, 'three unlinked receipts, three sentences: one each, never doubled');
    assert.ok(/p\.ref_kind = 'on_account' AND p\.kind IS DISTINCT FROM 'credit_note'/.test(sql), 'a credit note on account is left out of the receipt notes'); n++;
    assert.ok(!/ref_kind = 'allocation' OR/.test(sql) && /GROUP BY p\.ref,/.test(sql), 'one group per receipt'); n++;
  } finally { Parties.partyNames = realNames; }
})().catch((error) => { console.error(error); process.exitCode = 1; });

/* the write: sales only, cash basis only, one allocation per link on the one writer with the stamp, a refusal holds that link alone */
(async () => {
  const Tax = require('../lib/books-return-tax-basis'), Store = require('../lib/books-store'), realCash = Tax.isCashNow, realItems = Store.items, realAllocate = Ledger.allocateTo;
  const calls = [], rows = [
    { item_id: 1, ref: 'INV-1', party_id: 'A', ref_kind: 'bill', kind: 'sale', amount_minor: 10000, day: '2026-07-01', dr_asset: false, cr_asset: false, has_other: true },
    { item_id: 2, ref: 'PAY-1', party_id: 'A', ref_kind: 'on_account', kind: 'payment', amount_minor: -10000, day: '2026-07-05', dr_asset: true, cr_asset: false, has_other: false },
    { item_id: 3, ref: 'INV-2', party_id: 'B', ref_kind: 'bill', kind: 'sale', amount_minor: 5000, day: '2026-07-01', dr_asset: false, cr_asset: false, has_other: true },
    { item_id: 4, ref: 'PAY-2', party_id: 'B', ref_kind: 'on_account', kind: 'payment', amount_minor: -5000, day: '2026-07-06', dr_asset: true, cr_asset: false, has_other: false }
  ];
  const handle = { query: async () => ({ rows }) }, chart = [{ role: 'debtors', account_id: 'acc-d' }, { role: 'creditors', account_id: 'acc-c' }];
  Store.items = async (h, e, party, account) => { eq(account, 'acc-d', 'only the debtors (sales) control is read, never the creditors (bills)'); return rows.map((one) => ({ ref: one.ref, against_ref: one.ref, ref_kind: one.ref_kind, amount_minor: one.amount_minor })); };
  Ledger.allocateTo = async (h, e, ctx, mark, link) => { calls.push([link.side, link.credit_ref, link.against_ref, link.amount_minor, link.note]); if (link.credit_ref === 'PAY-2') throw new Error('refused by the books'); };
  try {
    Tax.isCashNow = async () => false;
    const accrual = { notes: [] };
    eq(await Assumed.applyAssumed(handle, 'shop', { world: { chart }, currency: 'AUD' }, accrual), null, 'an accrual shop is not touched');
    eq(calls.length, 0, 'no allocation on an accrual shop');
    Tax.isCashNow = async () => true;
    const out = { notes: [], rows: [] };
    const done = await Assumed.applyAssumed(handle, 'shop', { world: { chart }, currency: 'AUD' }, out);
    eq(calls, [['receivable', 'PAY-1', 'INV-1', 10000, 'assumed:a'], ['receivable', 'PAY-2', 'INV-2', 5000, 'assumed:a']], 'one allocation per link, receivable side, each stamped with its rule');
    eq([done.added, done.refused.length], [1, 1], 'a refused link is held on its own, the other stands');
    eq(out.assumed, { links: 1, payments: 2, refused: 1, on_account: 0, reversed: 0 }, 'the counts kept on the answer');
    eq(out.notes.length, 1, 'ONE sentence for the owner (the one dialog shows the answer notes)');
    eq(out.rows.map((row) => row.code), ['refused'], 'the refused link is listed with the books own reason');
    assert.ok(/^1 payment matched to sales invoices by assumption, check them/.test(out.notes[0]), 'the sentence says it is an assumption: ' + out.notes[0]); n++;
  } finally { Tax.isCashNow = realCash; Store.items = realItems; Ledger.allocateTo = realAllocate; }
  console.log('movein-assumed-links-1218: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
