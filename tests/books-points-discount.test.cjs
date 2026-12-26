/**
 * books-points-discount.test.cjs — points-1224: LOYALTY POINTS REDEEMED ARE A DISCOUNT, NEVER A PAYMENT (the owner, 24 Dec 2026, PM/ATHI-DECISIONS.md).
 *
 *   A bill part-paid with points posts the sale at the NET price and the tax on the net: the points are the bill's own discount (the frozen invoice's
 *   Discount), the tenders add up to what the customer paid, and the books post that bill with the rule they always had. No "Points" payment mode, no
 *   "Points" ledger, in any country pack. A bill saved BEFORE the change (a 'Points' tender, its invoice taxed on the full price) is never re-worked: it
 *   waits with a sentence that says what happened and the code POINTS_TENDER_OLD, on my own bill and on the buyer's copy alike (one helper).
 *
 *   HAND FIGURES (AU, price includes GST at 10%, tax = net ÷ 11 rounded half-up, taxable = net − tax):
 *     22.00 with 5.00 of points → net 17.00 · GST 17.00 ÷ 11 = 1.5454… → 1.55 · taxable 15.45   ledger: Dr Cash 17.00 · Cr Sales 15.45 · Cr GST 1.55
 *     the same bill the old way  → net 22.00 · GST 2.00 · taxable 20.00, paid Cash 17.00 + Points 5.00 (it parked)
 *   The checks compare CARRIED figures (the invoice's total, the tenders, the posted lines) with these literals; nothing is worked out twice.
 *   Runs on the in-memory twin (tests/support/books-harness.cjs). No database.
 * Run: node tests/books-points-discount.test.cjs
 */
'use strict';
// @guard
const path = require('path');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));

const BUYER = '22222222-2222-4222-8222-222222222222', SELLER = '33333333-3333-4333-8333-333333333333';
const S_AU = { enabled: true, walkin_grain: 'day', country: 'AU', functional_currency: 'AUD' };
const AU_PARTY = { LglNm: 'Clove and Crate - demo', Country: 'AU', RegType: 'regular', Gstin: '' };
const WALK_IN = { LglNm: 'Walk-in', Country: 'AU', RegType: 'unregistered' };
const parts = (list) => ({ parts: list.map(([how, amount]) => ({ how, amount })) });
const minor = (major) => Math.round(Number(major) * 100);

(async () => {
  console.log('\n══ points-1224 · points redeemed are a discount: sale = net, tax on the net ══\n');
  const X = H.load();
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why + '\n\n0 checks'); return; }
  const K = require(path.join(H.API, 'lib', 'books-hooks'));
  const TAX = require(path.join(H.API, 'lib', 'tax'));
  const WAITS = require(path.join(H.API, 'lib', 'books-sale-waits'));

  /* the invoice as the ONE engine freezes it: the points are the line's discount (what the till hands CBTax.determine) */
  const invoiceOf = (discount) => TAX.determine({ seller: AU_PARTY, buyer: WALK_IN, priceIncludesTax: true, asOf: '2026-12-24',
    lines: [{ id: 'rice', name: 'Rice 5 kg', qty: 1, unit_price: 22, discount, gst_rate: 10 }] });
  const sale = (invoice, pay, more) => K.classify(Object.assign({ chit: { chit_id: 'c1', purpose: 'order', currency_code: 'AUD',
    business_json: Object.assign({ bill_no: 'C1-0007', till: { id: 'C1' }, billed_at: '2026-12-24T03:00:00Z', payment: pay }, more || {}) }, entry: { sells: true, invoice }, setting: S_AU }));

  /* ── the new way: 22.00 with 5.00 of points, the rest in cash ── */
  const net = invoiceOf(5);
  eq('the frozen invoice carries the points as its discount: total 17.00, discount 5.00', [minor(net.ValDtls.TotInvVal), minor(net.ValDtls.Discount)], [1700, 500]);
  const posted = sale(net, parts([['Cash', 17]]));
  eq('a walk-in bill with redeemed points waits for its day like any cash bill (it no longer parks)', [posted.kind, posted.bill && posted.bill.pay], ['walkin', { cash: 17 }]);
  const row = (posted.bill && posted.bill.taxes && posted.bill.taxes[0]) || {};
  eq('the sale is the NET and the GST is on the net: taxable 15.45, GST 1.55 at 10%', [row.rate, minor(row.taxable), minor(row.gst)], [10, 1545, 155]);
  eq('what was paid equals the tax invoice total (two carried totals), no round-off', [minor(posted.bill && posted.bill.pay.cash), minor(posted.bill && posted.bill.round_off)], [minor(net.ValDtls.TotInvVal), 0]);
  const named = sale(net, parts([['Card', 17]]), { customer: { name: 'Asha', party_id: BUYER } });
  eq('to a known customer it is a sale_bill at the net, paid in full by card', [named.kind, named.event && named.event.type, named.event && named.event.paid, minor(named.event && named.event.by_rate[0].taxable)], ['post', 'sale_bill', { card: 17 }, 1545]);

  /* ── points are never a payment mode, in any pack ── */
  eq('"Points" is not a tender the posting rules know', [K.modeOf('Points'), K.modeOf('points'), K.modeOf('Reward points')], [null, null, null]);
  const packs = require(path.join(H.API, 'lib', 'accounts-packs'));
  const withPoints = ['IN', 'AU', 'AE', 'NZ'].filter((country) => {
    let chart = null;
    try { chart = packs.packFor(country); } catch (error) { console.log('   note  no books pack read for ' + country + ': ' + error.message); }
    return /points/i.test(JSON.stringify((chart && chart.chart && chart.chart.paymentModes) || (chart && chart.paymentModes) || {}));
  });
  eq('no country pack names a points payment mode or ledger', withPoints, []);

  /* ── a bill saved the old way is not re-worked: it waits, in words, with a code ── */
  const gross = invoiceOf(0);
  eq('the old bill\'s invoice is taxed on the full price: total 22.00, GST 2.00', [minor(gross.ValDtls.TotInvVal), minor(gross.ItemList[0].TotItemVal) - minor(gross.ItemList[0].AssAmt)], [2200, 200]);
  const old = sale(gross, parts([['Cash', 17], ['Points', 5]]));
  eq('my own bill with a Points tender WAITS with the code', [old.kind, old.code], ['queue', WAITS.POINTS_TENDER_OLD]);
  ok('…the sentence says the money, the points, that the invoice is unchanged and who records it',
    /C1-0007 was paid A\$17\.00 in money and A\$5\.00 with points, under the old way/.test(old.why || '') && /tax invoice charged tax on the full price and is not changed/.test(old.why || '') && /accountant records this bill by hand/.test(old.why || ''), old.why);
  ok('…and it no longer promises a ledger that will never exist', !/no ledger yet/.test(old.why || ''), old.why);
  const bought = K.classify({ chit: { chit_id: 'c2', purpose: 'order', currency_code: 'AUD', sender_entity_id: SELLER,
    business_json: { bill_no: 'S9-0003', till: { id: 'S9' }, billed_at: '2026-12-24T03:00:00Z', payment: parts([['Cash', 17], ['Points', 5]]) } },
    entry: { sells: false, invoice: gross, seller: { entity_id: SELLER } }, setting: S_AU, accepted: true });
  ok('the buyer\'s copy of such a bill says the same thing through the same helper (or stops earlier at its own gate, never as "no ledger yet")',
    bought.kind !== 'post' && !/no ledger yet/.test(bought.why || ''), JSON.stringify(bought).slice(0, 300));
  const other = sale(gross, parts([['Cash', 17], ['Voucher', 5]]));
  eq('any other unknown tender waits as it always did, with no code', [other.kind, other.code, /Paid by "Voucher", which has no ledger yet\./.test(other.why || '')], ['queue', undefined, true]);
  eq('tenderWait: every tender known → nothing to say', WAITS.tenderWait({ unknown: [] }, parts([['Cash', 17]]), 'AUD', 'C1-0007'), null);

  console.log('\n' + (pass + fail) + ' checks · ' + pass + ' ok · ' + fail + ' failed\n');
  if (fail) process.exitCode = 1;
})().catch((error) => { console.error(error); process.exitCode = 1; });
