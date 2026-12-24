#!/usr/bin/env node
// @guard
/**
 * cheque-return-reopens-bill.test.cjs - demo5 finding 2 (24 Dec 2026, lane chequerev-1224): reversing the receipt of a CLEARED cheque must leave the customer owing the bill again.
 * WAS: the cheque's money row is written by the cheque STEP (payment_id only, no entry_id), so the reversal writer, which undid only the rows stamped with the entry it reverses,
 *      undid nothing: the ledger owed the bill again while Dues and Collections still read it paid (cafe: ledger 176.00, dues 99.00).
 * NOW: the one reversal writer (lib/books.js writeReversalItems, lib/books-cheque-return.reversalDocumentsOf) also undoes the document the entry was posted FOR (its source_ref pay:<id>), through the engine's reverseItems.
 * Hand figures: A · Ravi: one bill 1,050.00 due 11 Aug; cheque 1,050.00 cleared 12 Oct, left on account → owed 0.00; the bank returns it 20 Oct → owed 1,050.00 again, late, dues = the customers control account.
 *               B · Mala: the same, but the cleared cheque is ALLOCATED to her bill first → the reversal names the bill it reopened; both customers together owe 2,100.00 = the control account.
 *               C · Kumar (supplier): bill 21,000.00; our cheque 21,000.00 cleared → we owe 0.00; it comes back → we owe 21,000.00 again = the suppliers control account.
 * Offline (books-harness: in-memory store, real router, real engines). Run: node tests/cheque-return-reopens-bill.test.cjs   CARD 16-finance/receivables-and-payables
 */
'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = '11111111-1111-4111-8111-111111111111', CUST = '22222222-2222-4222-8222-222222222222', MALA = '33333333-3333-4333-8333-333333333333', KUMAR = '44444444-4444-4444-8444-444444444444';
const BILL_MINOR = 105000, SUPPLIER_MINOR = 2100000;
const OWNER = { identity_id: SHOP, identity_type: 'entity', display_name: 'Mayur Bhavan' };
const authStub = Object.assign((req, res, next) => { req.identity = OWNER; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
let attempts = 0;
const call = (port, method, p, body) => new Promise((done) => {
  const b = JSON.stringify(body || {});
  const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b), 'Idempotency-Key': 'attempt-' + ++attempts } },
    (res) => { let raw = ''; res.on('data', (c) => raw += c); res.on('end', () => { let j = {}; try { j = JSON.parse(raw || '{}'); } catch (_) { /* not json */ } done({ status: res.statusCode, body: j }); }); });
  r.end(b);
});
(async () => {
  console.log('\n== a cleared cheque that comes back: the customer owes the bill again ==\n');
  const X = H.load({ auth: authStub });
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return; }
  const IDS = { [SHOP]: { identity_id: SHOP, display_name: 'Mayur Traders', country: 'IN', policy_flags: {} } };
  const q0 = X.dbStub.query;
  X.dbStub.query = async (t, p) => /FROM identities WHERE identity_id = ANY/.test(String(t)) ? { rows: p[0].map((id) => IDS[id]).filter(Boolean) } : q0(t, p);
  const K = require(path.join(H.API, 'lib', 'books-hooks'));
  const realDay = K.dayOf; const DAY = '2026-10-28';
  K.dayOf = (ts, c) => (ts instanceof Date && Math.abs(ts.getTime() - Date.now()) < 5000 ? DAY : realDay(ts, c));
  const app = express(); app.use(express.json()); app.use('/api/books', require(path.join(H.API, 'routes', 'books')));
  const srv = app.listen(0); const port = srv.address().port;
  const q = (m, p, b) => call(port, m, '/api/books' + p, b);
  await X.store.saveSetting(X.db, SHOP, { enabled: false });
  ok('the ledger is on', (await q('POST', '/enable', {})).status === 200);
  X.T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'P-00001', name: 'Ravi Stores', customer: true, credit_days: 10 });
  const debtors = X.T.accounts.find((a) => a.entity_id === SHOP && a.role === 'debtors');
  const controlNet = () => X.T.lines.filter((l) => l.account_id === debtors.account_id).reduce((net, l) => net + Number(l.dr_minor) - Number(l.cr_minor), 0); /* the test's own read of the control account, to compare the product's two answers */
  const owed = async (party) => { const r = await q('GET', '/dues?asOf=' + DAY); return (r.body.parties || []).find((p) => p.party_id === (party || CUST)) || { balance_minor: 0 }; };
  const undoRows = (payId) => X.T.items.filter((i) => i.ref === 'pay:' + payId && i.ref_kind === 'reversal');

  await X.B.postEntry(X.db, SHOP, { type: 'sale_bill', date: '2026-08-01', currency: 'INR', party: CUST, source_chit_id: 'c0000000-0000-4000-8000-00000000000a', source_ref: 'chit:a',
    by_rate: [{ rate: 5, taxable: 1000, cgst: 25, sgst: 25, igst: 0 }], paid: {}, round_off: 0 });
  const open = await owed();
  ok('the bill is owed: dues 1,050.00 = the control account', open.balance_minor === BILL_MINOR && controlNet() === BILL_MINOR, JSON.stringify(open) + ' control ' + controlNet());

  const rec = await q('POST', '/payments', { party_id: CUST, direction: 'in', amount_minor: BILL_MINOR, currency: 'INR', mode: 'cheque', cheque_no: '100123', received_at: '2026-10-12', acknowledge: ['just_settled', 'same_again'] });
  const payId = (rec.body.payment || {}).payment_id;
  ok('the cheque is recorded (held)', rec.status === 200 && !!payId, JSON.stringify(rec.body));
  await q('POST', '/cheques/' + payId + '/status', { status: 'deposited', date: '2026-10-12' });
  const clr = await q('POST', '/cheques/' + payId + '/status', { status: 'cleared', date: '2026-10-12' });
  ok('the cheque clears: the receipt posts', clr.status === 200 && !!(clr.body.posted && clr.body.posted.entry_id), JSON.stringify(clr.body));
  const paid = await owed();
  ok('cleared: dues 0.00 = the control account 0.00', paid.balance_minor === 0 && controlNet() === 0, JSON.stringify(paid) + ' control ' + controlNet());

  const receiptId = clr.body.posted.entry_id;
  const rev = await q('POST', '/entries/' + receiptId + '/reverse', { reason: 'Cheque 100123 came back unpaid after it had cleared', date: '2026-10-20' });
  ok('the reversal posts', rev.status === 200 && rev.body.ok === true, JSON.stringify(rev.body));
  const after = await owed();
  ok('the control account owes 1,050.00 again', controlNet() === BILL_MINOR, String(controlNet()));
  ok('the party list owes 1,050.00 again (hand 1,050.00): dues = the ledger', after.balance_minor === BILL_MINOR, JSON.stringify(after));
  ok('the bill reads late again: the same oldest due day and the same age buckets as before the cheque', !!open.oldest_due && after.oldest_due === open.oldest_due && JSON.stringify(after.buckets) === JSON.stringify(open.buckets), 'after ' + JSON.stringify([after.oldest_due, after.buckets]) + ' open ' + JSON.stringify([open.oldest_due, open.buckets]));
  const undo = undoRows(payId);
  ok('ONE reversal row undoes the cheque money row, stamped with the reversal entry', undo.length === 1 && Math.abs(Number(undo[0].amount_minor)) === BILL_MINOR && undo[0].entry_id === rev.body.entry_id, JSON.stringify(undo));
  ok('the cheque reads bounced (one status row)', X.T.items.filter((i) => i.ref === 'pay:' + payId && i.ref_kind === 'status' && i.status === 'bounced').length === 1);
  const twice = await q('POST', '/entries/' + receiptId + '/reverse', { reason: 'again', date: '2026-10-20' });
  ok('a second reverse is refused and writes no second undo', twice.status === 409 && undoRows(payId).length === 1, JSON.stringify(twice.body));

  /* ── B · the cleared cheque was allocated to the bill before it came back ── */
  X.T.parties.push({ owner: SHOP, party_id: MALA, party_no: 'P-00002', name: 'Mala Stores', customer: true, credit_days: 10 });
  await X.B.postEntry(X.db, SHOP, { type: 'sale_bill', date: '2026-08-01', currency: 'INR', party: MALA, source_chit_id: 'c0000000-0000-4000-8000-00000000000b', source_ref: 'chit:b',
    by_rate: [{ rate: 5, taxable: 1000, cgst: 25, sgst: 25, igst: 0 }], paid: {}, round_off: 0 });
  const malaBill = (X.T.items.find((i) => i.party_id === MALA && i.ref_kind === 'bill') || {}).ref;
  const recB = await q('POST', '/payments', { party_id: MALA, direction: 'in', amount_minor: BILL_MINOR, currency: 'INR', mode: 'cheque', cheque_no: '100124', received_at: '2026-10-12', acknowledge: ['just_settled', 'same_again'] });
  const payB = (recB.body.payment || {}).payment_id;
  await q('POST', '/cheques/' + payB + '/status', { status: 'deposited', date: '2026-10-12' });
  const clrB = await q('POST', '/cheques/' + payB + '/status', { status: 'cleared', date: '2026-10-12' });
  const allocB = await q('POST', '/payments/' + payB + '/confirm', { allocations: [{ against_ref: malaBill, amount_minor: BILL_MINOR }] });
  ok('B: the cleared cheque is allocated to the bill', !!malaBill && clrB.status === 200 && allocB.status === 200 && allocB.body.allocated_minor === BILL_MINOR, JSON.stringify(allocB.body));
  const malaPaid = await owed(MALA);
  ok('B: allocated: Mala owes 0.00', malaPaid.balance_minor === 0, JSON.stringify(malaPaid));
  const revB = await q('POST', '/entries/' + ((clrB.body.posted || {}).entry_id) + '/reverse', { reason: 'Cheque 100124 came back unpaid', date: '2026-10-20' });
  ok('B: the reversal names the bill it reopened', revB.status === 200 && JSON.stringify((revB.body.reopened || []).map((r) => r.against_ref)) === JSON.stringify([malaBill]), JSON.stringify(revB.body));
  const malaAfter = await owed(MALA);
  ok('B: Mala owes 1,050.00 again; both customers 2,100.00 = the control account (hand 2,100.00)', malaAfter.balance_minor === BILL_MINOR && controlNet() === 2 * BILL_MINOR, JSON.stringify(malaAfter) + ' control ' + controlNet());

  /* ── C · a cheque we WROTE to a supplier clears, then comes back ── */
  X.T.parties.push({ owner: SHOP, party_id: KUMAR, party_no: 'P-00003', name: 'Kumar Supplies', supplier: true, credit_days: 30 });
  await X.B.postEntry(X.db, SHOP, { type: 'purchase_bill', date: '2026-09-01', currency: 'INR', party: KUMAR, source_chit_id: 'c0000000-0000-4000-8000-00000000000c', source_ref: 'chit:k',
    by_rate: [{ rate: 5, taxable: 20000, cgst: 500, sgst: 500, igst: 0 }], paid: {}, round_off: 0 });
  const creditors = X.T.accounts.find((a) => a.entity_id === SHOP && a.role === 'creditors');
  const weOweLedger = () => X.T.lines.filter((l) => l.account_id === creditors.account_id).reduce((net, l) => net + Number(l.cr_minor) - Number(l.dr_minor), 0); /* the test's own read of the suppliers control account */
  const weOwe = async () => { const r = await q('GET', '/dues?side=supplier&asOf=' + DAY); return Math.abs(((r.body.parties || []).find((p) => p.party_id === KUMAR) || { balance_minor: 0 }).balance_minor); };
  const owedC = await weOwe();
  ok('C: we owe Kumar 21,000.00: dues = the suppliers control account', owedC === SUPPLIER_MINOR && weOweLedger() === SUPPLIER_MINOR, owedC + ' control ' + weOweLedger());
  const recC = await q('POST', '/payments', { party_id: KUMAR, direction: 'out', amount_minor: SUPPLIER_MINOR, currency: 'INR', mode: 'cheque', cheque_no: '200001', received_at: '2026-10-12', acknowledge: ['just_settled', 'same_again'] });
  const payC = (recC.body.payment || {}).payment_id;
  await q('POST', '/cheques/' + payC + '/status', { status: 'deposited', date: '2026-10-12' });
  const clrC = await q('POST', '/cheques/' + payC + '/status', { status: 'cleared', date: '2026-10-12' });
  const paidC = await weOwe();
  ok('C: our cheque clears: we owe 0.00 in dues and in the ledger', clrC.status === 200 && !!(clrC.body.posted && clrC.body.posted.entry_id) && paidC === 0 && weOweLedger() === 0, JSON.stringify(clrC.body).slice(0, 300) + ' dues ' + paidC + ' control ' + weOweLedger());
  const revC = await q('POST', '/entries/' + ((clrC.body.posted || {}).entry_id) + '/reverse', { reason: 'Our cheque 200001 came back', date: '2026-10-20' });
  const backC = await weOwe();
  ok('C: it comes back: we owe 21,000.00 again, dues = the suppliers control account (hand 21,000.00)', revC.status === 200 && backC === SUPPLIER_MINOR && weOweLedger() === SUPPLIER_MINOR, JSON.stringify(revC.body).slice(0, 300) + ' dues ' + backC + ' control ' + weOweLedger());

  K.dayOf = realDay; srv.close();
  console.log('\n   ' + pass + ' ok, ' + fail + ' failed\n');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.error(err); process.exitCode = 1; });
