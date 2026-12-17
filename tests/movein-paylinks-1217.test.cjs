// @guard
'use strict';
/**
 * tests/movein-paylinks-1217.test.cjs — PAYMENT LINKS OF A MOVE-IN (lane movein-paylinks-1217, REQ-MOVEIN-CUTOVER-CASH rev 5 section 10): the report that says which invoice each payment paid.
 * Made-up shop "Example Cleaning" (AU, cash basis, books start 2026-07-01), invented contacts, hand figures written BEFORE the reader.
 * Moved-in documents (receivable): INV-1 Bondi 1,100.00 (GST 100.00) 3 Aug · INV-2 Bondi 550.00 GST-free 10 Aug · INV-3 Northside 2,200.00 (GST 200.00) 12 Aug · INV-9 Northside 330.00 (GST 30.00) a numbered open bill ·
 *   INV-10 Bondi 200.00 15 Aug. Moved-in payments on account: P1 Bondi 1,650.00 on 20 Aug · P2 Northside 800.00 on 5 Sep · P3 Northside 1,400.00 on 10 Oct · P5 Northside 330.00 on 5 Sep · P6 Bondi 500.00 on 25 Aug · P4 Bondi 300.00 on 1 Nov (no row names it).
 * The file (10 rows) → HAND: add 5 (rows 1 INV-1 1,100 · 2 INV-2 550 from ONE payment P1 · 3 INV-3 800 + 4 INV-3 1,400 a part payment · 9 INV-9 330 by number) ·
 *   hold 4 (5 contact not on the list · 6 a credit note · 7 invoice INV-8 not moved in · 10 pays 300.00 of an invoice with 200.00 unpaid) · skip 1 (8 settled before the books start). Linked = 1,100 + 550 + 800 + 1,400 + 330 = 4,180.00.
 * Through the pack's cash basis (returns.basis.read), quarter Jul-Sep: 1A = 100.00 + 72.73 (INV-3: 200.00 x 800 / 2,200 = 72.73, cumulative half up) + 30.00 = 202.73 · G1 = 1,100 + 550 + 800 + 330 = 2,780.00;
 *   quarter Oct-Dec: 1A = 200.00 - 72.73 = 127.27 · G1 = 1,400.00. With NO links (the book as it was moved in) every box reads 0: that is the gap this closes.
 * It goes red when: the reader is undone (no link planned or applied) · a row is guessed onto an invoice by amount alone · a credit note or overpayment is linked · an unmatched payment is linked · the cash read stops seeing the allocation.
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const MI = require('../lib/move-in');
const Links = require('../lib/move-in-pay-links');
const Proofs = require('../lib/move-in-proof');
const E = require('../lib/books-engines');
const AU = require('../lib/reg-au');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };

const CSV = [
  'Payment Date,Invoice Number,Contact,Amount Paid,Invoice Date,Invoice Total,Payment Type',
  '2026-08-20,INV-1,Bondi Pet Supplies,"1,100.00",2026-08-03,"1,100.00",Payment',
  '2026-08-20,INV-2,Bondi Pet Supplies,550.00,2026-08-10,550.00,Payment',
  '2026-09-05,INV-3,Northside Vet,800.00,2026-08-12,"2,200.00",Payment',
  '2026-10-10,INV-3,Northside Vet,"1,400.00",2026-08-12,"2,200.00",Payment',
  '2026-09-06,INV-5,Harbour Hardware,60.00,2026-08-01,60.00,Payment',
  '2026-09-07,INV-7,Bondi Pet Supplies,100.00,2026-08-30,100.00,Credit note',
  '2026-09-01,INV-8,Bondi Pet Supplies,77.00,2026-08-30,77.00,Payment',
  '2026-07-01,INV-0,Bondi Pet Supplies,40.00,2026-06-15,40.00,Payment',
  '2026-09-05,INV-9,Northside Vet,330.00,2026-08-20,330.00,Payment',
  '2026-08-25,INV-10,Bondi Pet Supplies,300.00,2026-08-15,200.00,Payment'
].join('\n');
const party = (id, name) => ({ party_id: id, party_no: null, name, customer: true, supplier: false });
const bill = (ref, party_id, day, gross) => ({ ref, party_id, doc_date: day, gross_minor: gross, open_minor: gross });
const pay = (ref, party_id, day, left) => ({ ref, party_id, day, left_minor: left });
const world = () => ({
  pack: AU, chart: [], parties: [party('p-b', 'Bondi Pet Supplies'), party('p-n', 'Northside Vet')],
  links: {
    firstDay: '2026-07-01',
    bills: [bill('J1', 'p-b', '2026-08-03', 110000), bill('J2', 'p-b', '2026-08-10', 55000), bill('J3', 'p-n', '2026-08-12', 220000), bill('INV-9', 'p-n', '2026-08-20', 33000), bill('J10', 'p-b', '2026-08-15', 20000)],
    payments: [pay('Q1', 'p-b', '2026-08-20', 165000), pay('Q2', 'p-n', '2026-09-05', 80000), pay('Q3', 'p-n', '2026-10-10', 140000), pay('Q5', 'p-n', '2026-09-05', 33000), pay('Q6', 'p-b', '2026-08-25', 50000), pay('Q4', 'p-b', '2026-11-01', 30000)]
  }
});
const cellsOf = () => { const parsed = MI.readFile({ csv: CSV }); return MI.cells('payment_links', parsed, MI.guess('payment_links', parsed.headers).guess.filter((x) => x.field).map((x) => ({ incoming: x.incoming, field: x.field }))); };
const planOf = () => MI.plan('payment_links', { source: 'xero', currency: 'AUD', country: 'AU', source_country: 'AU', side: 'receivable', world: world(), rows: cellsOf() });

const plan = planOf();
const by = (action) => plan.rows.filter((row) => row.action === action);
eq([by('add').length, by('hold').length, by('skip').length], [5, 4, 1], 'rows: 5 linked, 4 held, 1 settled before the books');
eq(by('add').map((row) => [row.data.against_ref, row.data.credit_ref, row.data.amount_minor]), [['J1', 'Q1', 110000], ['J2', 'Q1', 55000], ['J3', 'Q2', 80000], ['J3', 'Q3', 140000], ['INV-9', 'Q5', 33000]], 'each payment to the one invoice it paid (one payment P1 pays two invoices; INV-3 is part paid twice; INV-9 found by its number)');
eq(by('add').reduce((sum, row) => sum + row.data.amount_minor, 0), 418000, 'linked in all 4,180.00');
eq(by('hold').map((row) => row.code), ['party', 'credit_note', 'invoice', 'amount'], 'held, each with its own code: contact not on the list · credit note · invoice not moved in · pays more than is unpaid');
eq(by('skip').map((row) => row.line), [9], 'a payment of an invoice dated before the books start is settled history, counted, not a gap');
assert.ok(by('hold').every((row) => row.why && row.why.length > 20), 'every held row says why'); n++;
assert.ok(Proofs.HOLD_CODES.includes('invoice') && Proofs.HOLD_CODES.includes('payment') && Proofs.HOLD_CODES.includes('credit_note'), 'the hold codes are listed'); n++;
const proof = Proofs.build(plan, { added: 5, merged: 0, skipped: 1, held: 4 }, { currency: 'AUD', as_at: '2026-12-17' });
eq([proof.kind, proof.counts.add, proof.held.length, proof.differences], ['payment_links', 5, 4, 5], 'the proof of the import keeps the kind, the counts and the held rows');
eq(Links.rowKindOf('Credit note'), 'credit_note', 'a credit note word is read as one'); eq(Links.rowKindOf('Prepayment'), 'overpayment', 'a prepayment is read as one'); eq(Links.rowKindOf('Payment'), 'payment', 'a plain payment');

/* an unmatched moved-in payment (P4, no row) stays on account: it is in the world, never linked */
eq(by('add').some((row) => row.data.credit_ref === 'Q4' || row.data.credit_ref === 'Q6'), false, 'P4 (no row) and P6 (its row was held) are not linked');
/* two documents fit a contact + date + total: held, never picked */
const twin = world(); twin.links.bills.push(bill('J1b', 'p-b', '2026-08-03', 110000));
eq(MI.plan('payment_links', { source: 'xero', currency: 'AUD', country: 'AU', source_country: 'AU', side: 'receivable', world: twin, rows: cellsOf() }).rows[0].code, 'invoice', 'two documents fit INV-1: held, not guessed');

/* the same links read by the pack's cash basis: GST released by amount paid; none without the links */
const sale = (ref, date, lines) => ({ ref, kind: 'sale', date, lines, posted: lines.filter((line) => line.role !== 'debtors') });
const docs = [
  sale('J1', '2026-08-03', [{ role: 'sales', cr_minor: 100000, dr_minor: 0 }, { role: 'gst_collected', cr_minor: 10000, dr_minor: 0 }, { role: 'debtors', dr_minor: 110000, cr_minor: 0 }]),
  sale('J2', '2026-08-10', [{ role: 'sales_gst_free', cr_minor: 55000, dr_minor: 0 }, { role: 'debtors', dr_minor: 55000, cr_minor: 0 }]),
  sale('J3', '2026-08-12', [{ role: 'sales', cr_minor: 200000, dr_minor: 0 }, { role: 'gst_collected', cr_minor: 20000, dr_minor: 0 }, { role: 'debtors', dr_minor: 220000, cr_minor: 0 }]),
  sale('INV-9', '2026-08-20', [{ role: 'sales', cr_minor: 30000, dr_minor: 0 }, { role: 'gst_collected', cr_minor: 3000, dr_minor: 0 }, { role: 'debtors', dr_minor: 33000, cr_minor: 0 }])
];
const timeline = [{ from: '1900-01-01', basis: 'cash' }];
const boxes = (start, end, allocations) => {
  const held = [].concat(...docs.filter((doc) => doc.date >= start && doc.date <= end).map((doc) => doc.posted)); /* the host's door: a period holds the posted rows of the invoices dated in it, the engine replaces them by the paid share */
  const read = AU.returns.basis.read(held, { start, end, timeline, documents: docs.map((doc) => Object.assign({}, doc, { gross_minor: doc.lines.find((l) => l.role === 'debtors').dr_minor, posted: doc.date >= start && doc.date <= end ? doc.posted : [] })), allocations });
  assert.strictEqual(read.ok, true);
  const labels = AU.returns.bas({ period: start < '2026-10-01' ? '2026-Q1' : '2026-Q2', simpler: false }, read.rows).labels;
  return [Number(labels['1A'].minor), Number(labels.G1.minor)];
};
const allocations = by('add').map((row) => ({ doc: row.data.against_ref, on: row.data.date, amount_minor: row.data.amount_minor }));
eq(boxes('2026-07-01', '2026-09-30', allocations), [20273, 278000], 'Jul-Sep with the links: 1A 202.73 and G1 2,780.00');
eq(boxes('2026-10-01', '2026-12-31', allocations), [12727, 140000], 'Oct-Dec with the links: 1A 127.27 (200.00 - 72.73) and G1 1,400.00');
eq(boxes('2026-07-01', '2026-09-30', []), [0, 0], 'with NO links (as moved in) the same quarter reads nothing: the gap');
/* the write: each link is ONE allocation through the books' door (stubbed here), a refusal holds that row only */
(async () => {
  const Books = require('../lib/books'), real = Books.postEntry, calls = [], queries = [];
  Books.postEntry = async (handle, entity, event) => { calls.push([event.type, event.credit_ref, event.allocations[0].against_ref, event.allocations[0].amount_minor]); if (event.credit_ref === 'Q5') throw new Error('refused by the books'); return { ok: true }; };
  try {
    const out = { added: 0, skipped: 0, held: 0, rows: [], notes: [] };
    await Links.applyLinks({ query: async (text) => queries.push(text) }, 'shop', { rows: plan.rows.filter((row) => row.action !== 'hold') }, { currency: 'AUD' }, out);
    eq(calls, [['allocation', 'Q1', 'J1', 110000], ['allocation', 'Q1', 'J2', 55000], ['allocation', 'Q2', 'J3', 80000], ['allocation', 'Q3', 'J3', 140000], ['allocation', 'Q5', 'INV-9', 33000]], 'the write: one allocation per link, payment to invoice, in file order');
    eq([out.added, out.skipped, out.held], [4, 1, 1], 'a refused link is held on its own (the savepoint rolled back), the rest stand');
    eq(queries.filter((text) => /^ROLLBACK TO SAVEPOINT/.test(text)).length, 1, 'only the refused link rolled back');
  } finally { Books.postEntry = real; }
  console.log('movein-paylinks-1217: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
