/**
 * books-unregistered-bill.test.cjs — R16 finding F1 (19 Dec 2026): a supplier bill keyed by hand on a shop that is NOT registered for GST must not be asked for the supplier's tax number
 * (it cannot claim), and must book no input credit; a registered shop with a taxed line still asks. Real express + the in-memory ledger.
 * HAND FIGURES (NZD, 15% GST, price includes tax): bill NZ$115.00 = 100.00 + 15.00.
 *   unregistered shop, 0% line  NZ$100.00 -> posts with no supplier number; Dr expense 100.00 · Cr creditors 100.00; no GST paid row.
 *   unregistered shop, 15% line NZ$115.00 -> posts with no supplier number; the bill carries input_credit:false (the purchase hook's own rule, books-hooks.withBuyerCredit), so the engine puts the 15.00
 *     into the cost: Dr expense 115.00 · Cr creditors 115.00; no GST paid row.
 *   unregistered shop, debit note NZ$23.00 (20.00 + 3.00) on that bill -> posts, no supplier number; the 3.00 goes into the cost of the return (input_credit:false), no GST paid row either way.
 *   registered shop, 15% line, no supplier number -> 400 asking supplier_gstin, nothing posted (the old behaviour, unchanged).
 *   registered shop, all-0% line, no number -> posts (nothing is claimed, so nothing to ask); a line with NO rate stated is still asked its rate (never read as 0%).
 * Run: the api test runner on a SIT box or CI (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-manual-bill-tax.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const { rig, counter, SUPP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();
const NZ = { country: 'NZ', currency_code: 'NZD', gstn: null, timezone: 'Pacific/Auckland', policy_flags: {} };

(async () => {
  console.log('\n══ R16 F1 · an unregistered shop is not asked to claim; a registered one still is ══\n');
  const R = await rig(NZ);
  if (!R) return;
  const { X, q } = R, T = X.T, setup = require('../lib/country-setup');
  const bill = (rate, ref, price) => ({ kind: 'supplier_bill', supplier: SUPP, class: 'electricity', doc_no: ref, date: '2026-10-06', due_date: '2026-11-05', price_includes_tax: true, lines: [{ name: 'Power', qty: 1, unit_price: price || (rate ? 115 : 100), gst_rate: rate }], client_ref: ref });
  const paidRows = () => (T.entries || T.journal || []).flatMap((e) => e.lines || []).filter((l) => /GST paid|Input/i.test(l.name || l.account_name || ''));
  setup.registrationOfShop = async () => 'unregistered';
  const a = await q('POST', '/events', bill(0, 'u0'));
  ok('unregistered, 0% line, no supplier number: posts (2xx)', a.status === 200 && a.body.entry_id, a.status + ' ' + JSON.stringify(a.body).slice(0, 200));
  const b = await q('POST', '/events', bill(15, 'u15'));
  ok('unregistered, 15% line, no supplier number: posts (2xx), not asked', b.status === 200 && b.body.entry_id, b.status + ' ' + JSON.stringify(b.body).slice(0, 200));
  eq('unregistered: no input credit row booked', paidRows().length, 0);
  const pv = await q('POST', '/preview', bill(15, 'u15p'));
  ok('unregistered: the preview puts the whole 115.00 in the expense (100.00 + the 15.00 tax in its cost), no GST paid line', pv.body.ok !== false && (pv.body.lines || []).filter((l) => l.code === '6030').reduce((n, l) => n + l.dr_minor, 0) === 11500 && !(pv.body.lines || []).some((l) => /GST|Input/i.test(l.ledger || '')), JSON.stringify(pv.body).slice(0, 240));
  const dn = await q('POST', '/events', { kind: 'debit_note', supplier: SUPP, against_ref: 'u15', reason: 'other', date: '2026-10-07', price_includes_tax: true, lines: [{ name: 'Credit', qty: 1, unit_price: 23, gst_rate: 15 }], client_ref: 'dn1' });
  ok('unregistered: a debit note of 23.00 (20.00 + 3.00) on that bill posts, no supplier number asked', dn.status === 200 && dn.body.entry_id, dn.status + ' ' + JSON.stringify(dn.body).slice(0, 220));
  eq('unregistered: the debit note reverses no input credit (still no GST paid row)', paidRows().length, 0);
  setup.registrationOfShop = async () => 'regular';
  const c = await q('POST', '/events', bill(15, 'r15', 1150)); /* a gross of 1150.00: above the credit rule's line below which no supplier number is asked */
  ok('registered, 15% line, no supplier number: asked (400 needs supplier_gstin), nothing posted', c.status === 400 && c.body.needs === 'supplier_gstin', c.status + ' ' + JSON.stringify(c.body).slice(0, 200));
  const d = await q('POST', '/events', bill(0, 'r0'));
  ok('registered, all-0% line, no number: posts (nothing claimed, nothing to ask)', d.status === 200 && d.body.entry_id, d.status + ' ' + JSON.stringify(d.body).slice(0, 200));
  const blank = bill(0, 'rb'); delete blank.lines[0].gst_rate;
  const e = await q('POST', '/events', blank);
  ok('registered, a line with no rate stated: still asked (4xx), nothing posted', e.status >= 400 && e.status < 500, e.status + ' ' + JSON.stringify(e.body).slice(0, 200));
  R.close(); done();
})();
