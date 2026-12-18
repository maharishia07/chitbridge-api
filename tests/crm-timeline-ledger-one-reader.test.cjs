'use strict';
/**
 * tests/crm-timeline-ledger-one-reader.test.cjs — R8-03 (net-gross sweep, 29 Nov): the CRM party timeline's ledger rows ARE the party's Ledger-section rows.
 * The shape is Harbour Cafe on sit-au (AU R8 walk): bill 1,100.00 (20 Jul) · receipt 600.00 (10 Sep) · invoice 220.00 (12 Oct) · receipt 500.00 (25 Oct), balance 220.00.
 * The old read (party_item) held each receipt as three rows (advance −, allocation +, allocation −): 8 rows, the screen's first five summed −880.00 against the header 220.00.
 * Pure node: the journal lines are the books-store.ledgerLines row shape; the statement is the engine's own partyStatement, the one the Ledger section reads.
 */
const assert = require('assert');
const E = require('../lib/books-engines');
const Timeline = require('../lib/crm-timeline-ledger');
const Rows = require('../lib/crm-timeline-rows');
const Daybook = require('../lib/books-daybook');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (err) { console.error('  XX  ' + name + '\n' + (err && err.stack)); process.exit(1); } };

const PARTY = 'abc7cf8a-7309-4d8b-8d9b-6bd1c4066335', pack = E.packs().packFor('AU');
const chart = [{ code: '1300', role: 'debtors' }, { code: '2100', role: 'creditors' }];
const line = (no, day, event, dr, cr, code) => ({ entry_id: 'je-' + no, entry_no: no, posting_date: day, fiscal_year: E.packs().fiscalYearOf(day, pack), period: E.packs().periodOf(day, pack), is_opening: false, source_ref: null, narration: null, source_chit_id: null, event_type: event, reverses_entry_id: null, line_no: 1, code: code || '1300', party_id: PARTY, dr_minor: dr, cr_minor: cr, currency: 'AUD', reversed_by: null, reversed_narration: null });
const harbour = [line('SV/2026-27/000003', '2026-07-20', 'sale_bill', 110000, 0), line('RV/2026-27/000001', '2026-09-10', 'receipt', 0, 60000), line('SV/2026-27/000009', '2026-10-12', 'sale_bill', 22000, 0), line('RV/2026-27/000002', '2026-10-25', 'receipt', 0, 50000)];
const statementOf = (lines) => E.ledger().partyStatement({ pack, balances: [], lines: lines.map(E.lineOf), party: PARTY, from: '2026-07-01', to: '2026-11-29' });
const sum = (entries) => entries.reduce((total, entry) => total + entry.amount_minor, 0);

t('one row per movement: four journal entries are four timeline rows, never three per payment', () => {
  const rows = Timeline.entriesOf(harbour, chart);
  assert.strictEqual(rows.length, 4);
  assert.deepStrictEqual(rows.map((row) => row.ref), harbour.map((l) => l.entry_no));
  assert.deepStrictEqual(rows.map((row) => row.ledger_kind), ['bill', 'receipt', 'bill', 'receipt']);
});
t('the timeline rows add up to the Ledger section closing balance (the engine statement), and to the header 220.00', () => {
  const statement = statementOf(harbour), rows = Timeline.entriesOf(harbour, chart);
  assert.strictEqual(statement.closing_minor, 22000);
  assert.strictEqual(sum(rows), statement.closing_minor);
  assert.deepStrictEqual(rows.map((row) => row.ref), statement.rows.map((row) => row.jv_no), 'the same entries, in the statement\'s order');
  assert.deepStrictEqual(rows.map((row) => row.amount_minor), statement.rows.map((row) => row.dr_minor - row.cr_minor));
});
t('a reversal is its own row, as in the Ledger: bill + reversal + the re-posted bill still add up to the statement', () => {
  const reversed = harbour.concat([line('RJ/2026-27/000001', '2026-10-26', 'reversal', 0, 22000), line('SV/2026-27/000010', '2026-10-27', 'sale_bill', 22000, 0)]);
  assert.strictEqual(sum(Timeline.entriesOf(reversed, chart)), statementOf(reversed).closing_minor);
});
t('a supplier (creditors) bill is a Cr; the entry still reads Dr less Cr, as the statement', () => {
  const supplierLines = [line('PB/1', '2026-09-01', 'purchase_bill', 0, 90000, '2100'), line('PV/1', '2026-09-20', 'payment', 40000, 0, '2100')];
  const rows = Timeline.entriesOf(supplierLines, chart);
  assert.deepStrictEqual(rows.map((row) => row.ledger_kind), ['bill', 'receipt']);
  assert.strictEqual(sum(rows), statementOf(supplierLines).closing_minor);
});
t('two entries on one day keep the books order and a page cursor cannot cut the day in two (distinct at)', () => {
  const day = [line('SV/1', '2026-10-01', 'sale_bill', 100, 0), line('SV/2', '2026-10-01', 'sale_bill', 200, 0)];
  const rows = Timeline.entriesOf(day, chart);
  assert.notStrictEqual(rows[0].at, rows[1].at);
  assert.ok(rows[1].at > rows[0].at, 'the later entry sorts newer');
});
t('fail-closed: the shaped entry keeps its slots (kind, at, ref, ledger_kind, source, amount_minor, currency, doc_date) and a blind reader gets the amount null, never the figure', () => {
  const [row] = Timeline.entriesOf([harbour[0]], chart), entry = Rows.ledgerEntry(row, false, { customer: true }, false);
  assert.deepStrictEqual(Object.keys(entry).sort(), ['amount_minor', 'at', 'currency', 'doc_date', 'kind', 'ledger_kind', 'ledger_side', 'ref', 'source']);
  assert.strictEqual(entry.doc_date, '2026-07-20');
  assert.strictEqual(Rows.ledgerEntry(row, true, { supplier: true }, false).amount_minor, null);
});
t('ledger_side: a customer's rows are in (the shop issued the invoice), a supplier's rows are out (the shop received the bill); a blind reader keeps the side', () => {
  const customer = Timeline.entriesOf(harbour, chart), supplier = Timeline.entriesOf([line('PB/1', '2026-09-01', 'purchase_bill', 0, 90000, '2100'), line('PV/1', '2026-09-20', 'payment', 40000, 0, '2100')], chart);
  assert.deepStrictEqual(customer.map((row) => row.ledger_side), ['in', 'in', 'in', 'in']);
  assert.deepStrictEqual(supplier.map((row) => row.ledger_side), ['out', 'out']);
  assert.strictEqual(Rows.ledgerEntry(supplier[0], true, { supplier: true }, false).ledger_side, 'out');
});
t('GUARD: the timeline route reads its ledger rows from the journal reader, never party_item', () => {
  const route = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'crm.js'), 'utf8');
  const timeline = route.slice(route.indexOf("router.get('/parties/:id/timeline'"), route.indexOf("router.get('/parties/:id/timeline'") + 9000);
  assert.ok(/crm-timeline-ledger/.test(timeline), 'the timeline calls lib/crm-timeline-ledger');
  assert.ok(!/FROM party_item/.test(timeline), 'no party_item read inside the timeline (a receipt is three rows there)');
});
t('C7 hand figures: one party, 3 entries, a part payment - the timeline reads the books Dr/Cr/net per entry, never sums its own, and equals the statement', () => {
  /* bill 1,000.00 (Dr 100000) · part payment 400.00 (Cr 40000) · bill 250.00 (Dr 25000): hand: net +100000, -40000, +25000; closing 85000 */
  const part = [line('SV/C7/1', '2026-11-01', 'sale_bill', 100000, 0), line('RV/C7/1', '2026-11-05', 'receipt', 0, 40000), line('SV/C7/2', '2026-11-09', 'sale_bill', 25000, 0)];
  const ledger = Daybook.partyEntries(part, chart), rows = Timeline.entriesOf(part, chart), statement = statementOf(part);
  assert.deepStrictEqual(ledger.map((entry) => [entry.dr_minor, entry.cr_minor, entry.net_minor]), [[100000, 0, 100000], [0, 40000, -40000], [25000, 0, 25000]]);
  assert.deepStrictEqual(rows.map((row) => row.amount_minor), ledger.map((entry) => entry.net_minor), 'the timeline row IS the books net for the entry');
  assert.deepStrictEqual(rows.map((row) => row.amount_minor), statement.rows.map((row) => row.dr_minor - row.cr_minor), 'and the statement own Dr less Cr per row');
  assert.strictEqual(statement.closing_minor, 85000);
  assert.strictEqual(sum(rows), statement.closing_minor);
});
t('C7 GUARD: lib/crm-timeline-ledger.js sums nothing itself (the Dr/Cr/net come from books-daybook.partyEntries)', () => {
  const source = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'crm-timeline-ledger.js'), 'utf8');
  assert.ok(/Daybook\.partyEntries\(/.test(source) && !/\+=|debit - credit|dr_minor\)/.test(source.replace(/\/\*[\s\S]*?\*\//g, '')));
});
t('C7 two party lines on ONE entry (Dr 30000, Cr 10000) are one row with net 20000, Dr and Cr from the books', () => {
  const two = [line('SV/C7/3', '2026-11-12', 'sale_bill', 30000, 0), Object.assign(line('SV/C7/3', '2026-11-12', 'sale_bill', 0, 10000), { line_no: 2 })];
  const [entry] = Daybook.partyEntries(two, chart), rows = Timeline.entriesOf(two, chart);
  assert.deepStrictEqual([entry.dr_minor, entry.cr_minor, entry.net_minor], [30000, 10000, 20000]);
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].amount_minor, 20000);
});
console.log('  ' + pass + ' checks');
