// @guard
/**
 * cash-docs-payer-kind-order-1223.test.cjs — THE KIND OF THE PAYER A CASH SALE WAS PAID BY DOES NOT DEPEND ON THE ORDER THE DATABASE HANDS ITS ROWS BACK (lane repeatable-links-1223, Fable walk 7: xero2 loaded twice gave 2026-Q4 G1 882.40 and 477.65).
 * WHAT IT HOLDS (no database; a stand-in answers the statements of cashInputs, as tests/cash-docs-built-once-1218.test.cjs does, and EVALUATES the payer_kind subquery of allocationRows over a physical row list):
 *   The payer of a link has more than one party_item row under its ref: its own document row (ref_kind advance, kind 'payment') and the allocation half the link wrote (ref_kind 'allocation', kind NULL, ref = against_ref).
 *   1. the paid sale reads the same whichever of the two rows the database lists first: not held, its payment counted (hand: one invoice of 404.75 paid by one receipt of 404.75 the same day, G1 sees 40475 paid)
 *   2. a payer whose document row is a credit note still holds the sale as 'credit_note' in both orders (the fix must not turn a credit note into a payment)
 *   3. a payer with NO document row at all (only the allocation half) still holds the sale as 'unallocated' in both orders (said, never guessed)
 *   4. the subquery names the payer's document kinds and an ORDER BY, so no other order can matter (source guard)
 * Mutation: with the `ref_kind IN (...)` and `ORDER BY` taken out of lib/books-cash-docs.js payer_kind, checks 1 and 4 fail.
 * OWNER cb-accounting · CALLS lib/books-cash-docs.cashInputs
 */
'use strict';
process.env.DATABASE_URL = '';
const fs = require('fs');
const path = require('path');
const Docs = require('../lib/books-cash-docs.js');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const E = '22222222-2222-4222-8222-222222222222';
const DAY = '2026-05-14';

/** the party_item rows under the payer's ref, as a database lists them; `docKind` = the kind of its own document row, null = it has none */
function payerRows(docKind, ordering) {
  const own = docKind ? [{ item_id: 1, ref: 'PAY-1', against_ref: 'PAY-1', ref_kind: docKind === 'credit_note' ? 'on_account' : 'advance', kind: docKind }] : [];
  const half = [{ item_id: 2, ref: 'PAY-1', against_ref: 'PAY-1', ref_kind: 'allocation', kind: null }, { item_id: 3, ref: 'PAY-1', against_ref: 'INV-1', ref_kind: 'allocation', kind: null }];
  return ordering === 'document-first' ? own.concat(half) : half.concat(own);
}
/** the payer_kind subquery of the allocation statement, run over `rows` the way the database runs it: the filter the text states, the ORDER BY it states, else the physical order; LIMIT 1 */
function payerKindOf(text, rows) {
  const sub = (/LEFT JOIN LATERAL \(SELECT p\.kind, p\.entry_id[\s\S]*?WHERE([\s\S]*?)\) payer ON true/.exec(text) || [])[1] || '';
  const documentsOnly = /p\.ref_kind IN \('bill', ?'on_account', ?'advance'\)/.test(sub);
  const ordered = /ORDER BY/.test(sub);
  const hits = rows.filter((row) => row.ref === 'PAY-1' && row.ref === row.against_ref && (documentsOnly ? ['bill', 'on_account', 'advance'].includes(row.ref_kind) : row.ref_kind !== 'status'));
  const sorted = ordered ? hits.slice().sort((a, b) => a.item_id - b.item_id) : hits;
  return sorted.length ? sorted[0].kind : null;
}
const BILL = { ref: 'INV-1', side: 'receivable', party_id: 'p1', entry_id: 'e1', currency: 'AUD', amount_minor: 40475, kind: 'invoice', doc_day: '2026-05-09', posting_day: '2026-05-09', reversed: false };
const LINES = [{ entry_id: 'e1', code: '1100', dr_minor: 40475, cr_minor: 0, tax_rate: null }, { entry_id: 'e1', code: '4000', dr_minor: 0, cr_minor: 40475, tax_rate: null }];
function dbOf(rows) {
  return {
    query: async (text, params) => {
      if (/ref_kind = 'bill'/.test(text)) return { rows: [BILL] };
      if (/a\.ref_kind = 'allocation'/.test(text)) return { rows: [{ doc: 'INV-1', payer: 'PAY-1', item_id: 3, currency: 'AUD', amount_minor: 40475, day: DAY, payer_kind: payerKindOf(text, rows), reversed: false }] };
      if (/FROM journal_line l JOIN ledger_account/.test(text)) return { rows: LINES.filter((line) => params[1].includes(line.entry_id)) };
      return { rows: [] };
    }
  };
}
const chart = [{ code: '1100', role: 'debtors', nature: 'asset' }, { code: '4000', role: 'sales_gst_free', nature: 'income' }, { code: '2100', role: 'gst_collected', nature: 'liability' }];
const ctx = { pack: { id: 'AU', version: '1.0.15', returns: {}, taxLedgers: { gst: { output: 'gst_collected', input: 'gst_paid' } } }, chart };
const heldWhen = async (docKind, ordering) => (await Docs.cashInputs(dbOf(payerRows(docKind, ordering)), E, ctx, '2026-04-01', '2026-06-30')).documents[0].held;

(async () => {
  const paidA = await heldWhen('payment', 'document-first'), paidB = await heldWhen('payment', 'allocation-first');
  ok('a paid sale is not held, whichever row the database lists first', paidA === undefined && paidB === undefined, 'document first: ' + paidA + ' · allocation first: ' + paidB);
  const creditA = await heldWhen('credit_note', 'document-first'), creditB = await heldWhen('credit_note', 'allocation-first');
  ok('a credit note payer still holds the sale as credit_note in both orders', creditA === 'credit_note' && creditB === 'credit_note', creditA + ' · ' + creditB);
  const noneA = await heldWhen(null, 'document-first'), noneB = await heldWhen(null, 'allocation-first');
  ok('a payer with no document row still holds the sale as unallocated in both orders', noneA === 'unallocated' && noneB === 'unallocated', noneA + ' · ' + noneB);
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-cash-docs.js'), 'utf8');
  const sub = (/LEFT JOIN LATERAL \(SELECT p\.kind, p\.entry_id[\s\S]*?WHERE([\s\S]*?)\) payer ON true/.exec(source) || [])[1] || '';
  ok('the payer row (read once for kind, entry and posting day) names the payer document kinds and an ORDER BY', /p\.ref_kind IN \('bill', ?'on_account', ?'advance'\)/.test(sub) && /ORDER BY/.test(sub), sub.trim().slice(0, 200));
  console.log('cash-docs-payer-kind-order-1223: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
