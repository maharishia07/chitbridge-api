// @guard
/**
 * ts-settle.test.cjs - TS-1 and TS-3 (the owner, 5 Dec 2026: the two-sided run of 4 Dec).
 * TS-1: a SUPPLIER credit note waits for the buyer's accept, through the SAME buyerGate an invoice uses. Hand figures (AUD): bill 350.00; note 100.00 + 10.00 GST = 110.00.
 *   pending -> waits, posts nothing; accepted -> one purchase_return of 110.00 (payable 350.00 - 110.00 = 240.00); disputed -> waits for the settlement; rejected/cancelled -> never posts.
 *   Mutation: take the gate out of creditNoteVerdict and "pending waits" goes red.
 * TS-1 lists: the statuses the books treat as the buyer's acceptance equal the statuses rail-status treats as "the buyer took it" (one list, so the sender's refusal is true).
 * TS-3: a line marked adjustment:'price' is amount-only. Hand figures: bill 10 Widget x 20.00; 2 came back; 8 left. A price fix of 10 x 2.00 marked price: not refused; the same line unmarked: refused with the way out named.
 *   Hostile: marked price with qty 99 passes the QUANTITY judge by design (amount-only); the amount cap (lib/credit-cap, tests/acc-286) still judges its money. A real over-quantity unmarked line is still refused.
 */
'use strict';
const path = require('path');
const Q = require('../lib/credit-qty');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));
const BUYER = '11111111-1111-4111-8111-aaaaaaaa0501', SELLER = '55555555-5555-4555-8555-aaaaaaaa0501';
const S_AU = { enabled: true, walkin_grain: 'bill', country: 'AU', functional_currency: 'AUD', timezone: 'Australia/Sydney' };

console.log('\n== TS-3 · a price adjustment line is amount-only ==');
const bill = [{ particulars: 'Widget', quantity: 10, price: 20 }];
const earlier = [{ particulars: 'Widget returned', quantity: 2, price: 20 }];
eq('helper: marked price is a price adjustment', [Q.isPriceAdjustment({ adjustment: 'price' }), Q.isPriceAdjustment({ particulars: 'Widget' }), Q.isPriceAdjustment(null)], [true, false, false]);
eq('a price fix marked price (10 x 2.00) after 2 came back: not refused', Q.quantityRefusal(bill, earlier, [{ particulars: 'Widget', quantity: 10, price: 2, adjustment: 'price' }]), null);
const clerk = Q.quantityRefusal(bill, earlier, [{ particulars: 'Widget', quantity: 10, price: 2 }]);
ok('the same line unmarked is refused, and the sentence names the price adjustment line', /only 8 can be credited/.test(clerk || '') && /price adjustment/.test(clerk || '') && /amount only/.test(clerk || ''), clerk);
eq('HOSTILE: marked price with qty 99 is not judged on quantity (the amount cap judges its money)', Q.quantityRefusal(bill, earlier, [{ particulars: 'Widget', quantity: 99, price: 0.01, adjustment: 'price' }]), null);
ok('a real over-quantity (9 returned, 8 left) is still refused', /only 8 can be credited/.test(Q.quantityRefusal(bill, earlier, [{ particulars: 'Widget returned', quantity: 9, price: 20 }]) || ''));
eq('an earlier PRICE line took no goods back: 10 can still return', Q.quantityRefusal(bill, [{ particulars: 'Widget', quantity: 10, price: 2, adjustment: 'price' }], [{ particulars: 'Widget returned', quantity: 10, price: 20 }]), null);

console.log('\n== TS-1 · the two lists of "the buyer took it" are one ==');
const K = require(path.join(H.API, 'lib', 'books-hooks'));
const RS = require('../lib/rail-status');
eq('books ACCEPTED source = rail-status TAKEN source', K.ACCEPTED.source, RS.TAKEN.source);

(async () => {
  console.log('\n== TS-1 · a supplier credit note waits for the buyer ==');
  const X = H.load();
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); return summary(); }
  const TAX = require(path.join(H.API, 'lib', 'tax'));
  const party = () => ({ Abn: '12345679016', LglNm: 'X', Country: 'AU', RegType: 'regular' });
  const invoice = Object.assign(TAX.determine({ seller: party(), buyer: party(), country: 'AU', lines: [{ name: 'Part', qty: 1, unit_price: 100, rate: 10, kind: 'standard' }] }), { currency: 'AUD' });
  const entry = { sells: false, seller: { entity_id: SELLER, LglNm: 'G Components' }, buyer: { entity_id: BUYER }, me: { entity_id: BUYER }, invoice };
  const chit = (status) => ({ chit_id: 'n1', created_at: '2026-11-22T05:00:00Z', purpose: 'credit_note', current_status: status, business_json: { against: { chit_id: 'b1', bill_no: 'N-b1' }, refund: { parts: [] } } });
  const verdict = (status, extra) => K.classify(Object.assign({ chit: chit(status), entry, setting: S_AU, status }, extra || {}));
  const pending = verdict('pending');
  ok('pending: waits for the buyer, posts nothing', pending.kind === 'queue' && pending.wait === 'acceptance' && pending.todo === 'accept', JSON.stringify(pending));
  ok('pending: the words say credit note and name the seller', /credit note/.test(pending.why) && /G Components/.test(pending.why) && !/goods/.test(pending.why), pending.why);
  const accepted = verdict('accepted');
  ok('accepted: one purchase_return', accepted.kind === 'post' && accepted.event.type === 'purchase_return', JSON.stringify(accepted).slice(0, 300));
  const rows = (accepted.event && accepted.event.by_rate) || [];
  eq('accepted: the return carries 100.00 taxable and 10.00 GST', [rows.reduce((total, row) => total + (row.taxable || 0), 0), rows.reduce((total, row) => total + (row.gst || 0), 0)], [100, 10]);
  ok('in_progress and partial post as accepted does', verdict('in_progress').kind === 'post' && verdict('partial').kind === 'post');
  const disputed = verdict('accepted', { disputed: true });
  ok('disputed: waits for the settlement', disputed.kind === 'queue' && disputed.wait === 'dispute', JSON.stringify(disputed));
  for (const status of ['rejected', 'cancelled']) ok(status + ': never posts', verdict(status).kind === 'none', JSON.stringify(verdict(status)));
  eq('a second classify of the accepted note gives the same source_ref (the writer is idempotent on it)', [verdict('accepted').event.source_ref, accepted.event.source_ref], ['chit:n1', 'chit:n1']);
  const invoiceVerdict = K.classify({ chit: Object.assign(chit('pending'), { purpose: 'invoice', business_json: { invoice } }), entry, setting: S_AU, status: 'pending' });
  ok('an invoice still waits on the same words (one gate, goods wording unchanged)', invoiceVerdict.kind === 'queue' && /confirm the goods were received/.test(invoiceVerdict.why), invoiceVerdict.why);
  summary();
})().catch((e) => { console.log('   CRASH ' + (e && e.stack)); process.exitCode = 1; });
function summary() { console.log('\n   ' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0; }
