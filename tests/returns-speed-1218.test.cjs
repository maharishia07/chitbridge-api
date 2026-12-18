// @guard
/**
 * returns-speed-1218.test.cjs — GET /api/books/returns on a cash-basis book of 43,000 documents (xero3 sandbox: 3 to 15 s a month, 509 s for its 48 periods; after: 226 s, 48 of 48 answers byte-identical).
 * WHAT IT HOLDS (no database; the statements are inspected and answered by a stand-in):
 *   1. while a read-only caller keeps its reads (taxReturn does), the cash documents of a return (bills, open payments, allocations, lines) are read ONCE for the period's read and the two pending readings (it was three times a request), and a narrower ask is cut from the wider one to the same documents as a read of its own;
 *   2. outside the keeping every ask reads the database (a read after a write must see the write);
 *   3. the pending reader over slices of the documents answers the same rows, in the same order, as the whole (the engine joined every document's rows onto a growing list: 5 s of 3 returns);
 *   4. a ledger's split hands the cash reader only the documents with a line on that ledger (it read every document once per ledger).
 * Mutation: with bookRows reading every time, check 1 fails (12 statements, not 4); with pendingInChunks passing the whole list, the slice count fails; with documentsOn returning every document, check 4 fails.
 * OWNER cb-speed · CALLS lib/books-cash-docs.cashInputs · lib/books-return-tax-basis.pendingInChunks · lib/books-return-split.documentsOn · lib/reg-au-v106.pending
 */
'use strict';
const path = require('path');
process.env.DATABASE_URL = '';
const lib = (name) => require(path.join(__dirname, '..', 'lib', name));
const Docs = lib('books-cash-docs.js'), Waits = lib('books-credit-waits.js'), Basis = lib('books-return-tax-basis.js'), Split = lib('books-return-split.js'), Engine = lib('reg-au-v106.js');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const E = '11111111-1111-4111-8111-111111111111';
const days = (n) => new Date(Date.UTC(2025, 0, 1 + n)).toISOString().slice(0, 10);
const BILLS = [], PAYS = [], ALLOCS = [], LINES = [];
for (let i = 0; i < 40; i++) { /* a bill a day, each with a debtors, a sales and a GST line, the first twenty paid a day later */
  const ref = 'INV-' + i, entry = 'e' + i, day = days(i);
  BILLS.push({ ref, side: 'receivable', party_id: 'p1', entry_id: entry, currency: 'AUD', amount_minor: 1100, kind: 'invoice', doc_day: day, posting_day: day, reversed: false });
  LINES.push({ entry_id: entry, code: '1100', dr_minor: 1100, cr_minor: 0, tax_rate: null }, { entry_id: entry, code: '4000', dr_minor: 0, cr_minor: 1000, tax_rate: 10 }, { entry_id: entry, code: '2100', dr_minor: 0, cr_minor: 100, tax_rate: 10 });
  if (i < 20) ALLOCS.push({ doc: ref, payer: 'RCPT-' + i, item_id: 'i' + i, currency: 'AUD', amount_minor: 1100, day: days(i + 1), payer_kind: 'receipt', reversed: false });
}
PAYS.push({ party_id: 'p2', side: 'receivable', currency: 'AUD', amount_minor: 500, day: days(5) }, { party_id: 'p2', side: 'receivable', currency: 'AUD', amount_minor: 700, day: days(30) });
const ctx = { pack: { id: 'AU', returns: {} }, chart: [{ code: '1100', role: 'debtors' }, { code: '4000', role: 'sales' }, { code: '2100', role: 'gst_collected' }, { code: '4000', role: 'later_duplicate' }] };
const seen = [];
const db = {
  query: async (text, params) => {
    seen.push(text);
    if (/ref_kind = 'bill'/.test(text)) return { rows: BILLS.filter((b) => b.doc_day <= params[1]) };
    if (/ref_kind = 'on_account'/.test(text)) return { rows: PAYS.filter((p) => p.day <= params[1]) };
    if (/a\.ref_kind = 'allocation'/.test(text)) return { rows: ALLOCS.filter((a) => params[1].includes(a.doc)) };
    if (/FROM journal_line l JOIN ledger_account/.test(text)) return { rows: LINES.filter((l) => params[1].includes(l.entry_id)) };
    return { rows: [] };
  }
};
const read = (start, end) => Docs.cashInputs(db, E, ctx, start, end);

(async () => {
  /* 1 · one read for the three asks of a return */
  seen.length = 0;
  let kept;
  await Waits.withKeptReads(db, async () => {
    kept = [await read('2025-01-15', days(30)), await read('1900-01-01', days(30)), await read('1900-01-01', days(14))];
  });
  ok('kept reads: three cash reads of one return make four statements (bills, payments, allocations, lines), not twelve', seen.length === 4, 'statements ' + seen.length);

  /* the narrower ask is the same documents as a read of its own, and outside the keeping every ask reads */
  seen.length = 0;
  const own = await read('1900-01-01', days(14));
  ok('outside the keeping every ask reads the database again (a read after a write sees the write)', seen.length === 4, 'statements ' + seen.length);
  ok('a narrower ask cut from the wider read is the same documents, allocations and held flags as a read of its own', JSON.stringify(kept[2]) === JSON.stringify(own), 'cut ' + kept[2].documents.length + ' docs, own ' + own.documents.length);
  ok('the day filter cuts: 15 of the 40 bills are dated on or before the 14th day', own.documents.length === 15 && kept[0].documents.length === 31, 'own ' + own.documents.length + ' wide ' + kept[0].documents.length);
  ok('a ledger code that repeats in the chart reads its FIRST account (as find did)', own.documents[0].lines.some((line) => line.code === '4000' && line.role === 'sales'));
  seen.length = 0;
  await Waits.withKeptReads(db, async () => { await read('1900-01-01', days(10)); await read('1900-01-01', days(30)); });
  ok('a later ask WIDER than the kept read reads again (no day is missing from it)', seen.length === 8, 'statements ' + seen.length);

  /* 3 · the pending reader over slices */
  const docs = [], allocs = [];
  for (let i = 0; i < Basis.PENDING_CHUNK * 2 + 123; i++) {
    const ref = 'D' + i;
    docs.push({ ref, kind: i % 3 ? 'sale' : 'purchase', date: days(i % 200), currency: 'AUD', gross_minor: 1100, lines: [{ role: 'sales', code: '4000', dr_minor: 0, cr_minor: 1000, label: 'taxable' }, { role: 'gst_collected', code: '2100', dr_minor: 0, cr_minor: 100, label: 'taxable' }], posted: [] });
    if (i % 4 === 0) allocs.push({ doc: ref, on: days((i % 200) + 2), amount_minor: i % 8 === 0 ? 1100 : 500, currency: 'AUD', reversed: false });
  }
  const rule = Engine.overlay({ returns: {} }).returns.basis;
  const given = { asOf: '2025-12-31', timeline: [{ from: '1900-01-01', basis: 'cash' }], documents: docs, allocations: allocs };
  let calls = 0;
  const counting = { pending: (input) => { calls++; return rule.pending(input); } };
  const whole = rule.pending(given), sliced = Basis.pendingInChunks(counting, given);
  ok('pending over slices: the same rows in the same order as the whole', whole.ok && whole.rows.length > 1000 && JSON.stringify(sliced) === JSON.stringify(whole), 'rows ' + whole.rows.length + ' vs ' + (sliced.rows || []).length);
  ok('pending over slices: the reader is asked once per slice', calls === 3, 'calls ' + calls);
  calls = 0;
  const few = Object.assign({}, given, { documents: docs.slice(0, 50) });
  ok('pending: a short list is one ask of the reader, unchanged', JSON.stringify(Basis.pendingInChunks(counting, few)) === JSON.stringify(rule.pending(few)) && calls === 1, 'calls ' + calls);
  const refused = Basis.pendingInChunks({ pending: () => ({ ok: false, why: 'no day' }) }, given);
  ok('pending: a refusal of the reader is passed on as it is', refused.ok === false && refused.why === 'no day');

  /* 4 · a ledger's own documents */
  const two = [{ ref: 'a', lines: [{ code: '4000' }, { code: '2100' }] }, { ref: 'b', lines: [{ code: '4100' }, { code: '2100' }] }, { ref: 'c', lines: [{ code: null }] }];
  ok('split: a document with no line on the ledger is not handed to the cash reader for it', JSON.stringify(Split.documentsOn(two, '4000').map((doc) => doc.ref)) === '["a","c"]');
  ok('split: the GST ledger keeps every document that carries tax', Split.documentsOn(two, '2100').length === 3);
  ok('split: what is not a list of documents is passed on unchanged', Split.documentsOn(undefined, '4000') === undefined);

  console.log('\nreturns-speed-1218: ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
