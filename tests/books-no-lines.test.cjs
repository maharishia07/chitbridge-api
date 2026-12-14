// @guard
/**
 * tests/books-no-lines.test.cjs — ACC-NOLINES-1: A BILL WITH NO LINES IS NOT "OVER BY ₹1,180": THE ONE CHECK, THE ONE SENTENCE (lib/books-no-lines.js).
 *
 * OWNS      the proof that a till bill / counter bill I received / supplier invoice / credit note / debit note whose invoice holds totals (ValDtls) but no ItemList is queued with words that
 *           say what is missing (never "over by", never a ₹0.00 tax invoice), that a free bill (lines that really add to 0) is NOT this case, and that a line with no figure is named, never read as 0.
 * CALLED BY the test library (api T1). The pure helper is tested alone; the classify path runs on the in-memory twin (tests/support/books-harness.cjs). No database. Written red first on the
 *           laptop, NOT RUN there (server run).
 * Hand case: ValDtls TotInvVal 1180 and paid 1180, no ItemList: before, "Bill ... is over by ₹1,180.00: paid ₹1,180.00, tax invoice ₹0.00."; now one sentence naming the missing lines.
 * CARD      14-accounting/books-health-to-do-outbox
 */
'use strict';
const path = require('path');
const H = require('./support/books-harness.cjs');
const N = require(path.join(__dirname, '..', 'lib', 'books-no-lines'));

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));

const S_IN = { enabled: true, walkin_grain: 'day', country: 'IN', functional_currency: 'INR' };
const SELLER = '11111111-1111-4111-8111-111111111111', OTHER = '33333333-3333-4333-8333-333333333333';
const totalsOnly = () => ({ currency: 'INR', ValDtls: { TotInvVal: 1180, AssVal: 1000, CgstVal: 90, SgstVal: 90 } });
const lines = (list) => Object.assign(totalsOnly(), { ItemList: list });
const pay = (amount) => ({ parts: [{ how: 'Cash', amount }] });

(async () => {
  console.log('\n══ ACC-NOLINES-1 — a missing list is named, never zero ══\n');

  console.log('── N1 · problemOf: missing list, empty list, a line with no figure; a free bill is not this case ──');
  eq('no invoice at all', N.problemOf(null), { kind: 'no_lines' });
  eq('a missing list (totals only)', N.problemOf(totalsOnly()), { kind: 'no_lines' });
  eq('an empty list', N.problemOf(lines([])), { kind: 'no_lines' });
  eq('a list that is not a list', N.problemOf(lines('x')), { kind: 'no_lines' });
  eq('a line with no figure at all is named, 1-based, with its item', N.problemOf(lines([{ GstRt: 18, AssAmt: 100 }, { PrdDesc: 'Tea', GstRt: 5 }])), { kind: 'line_no_amount', at: 2, name: 'Tea' });
  eq('an empty line object is named too', N.problemOf(lines([{}])), { kind: 'line_no_amount', at: 1, name: '' });
  eq('a FREE bill: lines that really add to 0 (AssAmt 0) are not a missing amount', N.problemOf(lines([{ PrdDesc: 'Sample', GstRt: 0, AssAmt: 0, CgstAmt: 0, SgstAmt: 0, IgstAmt: 0 }])), null);
  eq('UnitPrice, TotAmt or TotItemVal WITHOUT AssAmt is not an amount: the books add up AssAmt (sumIntoRow_), so it would count as 0', [N.problemOf(lines([{ PrdDesc: 'A', UnitPrice: 100 }])), N.problemOf(lines([{ PrdDesc: 'B', TotAmt: 100 }])), N.problemOf(lines([{ PrdDesc: 'C', TotItemVal: 118 }]))], [{ kind: 'line_no_amount', at: 1, name: 'A' }, { kind: 'line_no_amount', at: 1, name: 'B' }, { kind: 'line_no_amount', at: 1, name: 'C' }]);
  eq('one good line and one with only UnitPrice: the second is named', N.problemOf(lines([{ PrdDesc: 'Good', AssAmt: 100, GstRt: 18 }, { PrdDesc: 'Bad', UnitPrice: 50, TotAmt: 50, GstRt: 18 }])), { kind: 'line_no_amount', at: 2, name: 'Bad' });
  const assetUses = { lines: [{ use: 'resale' }, { use: 'asset' }] };
  eq('ACC-207: an ASSET line with no amount is left to "What did … cost?" (the owner can answer it), so it is not this problem', N.problemOf(lines([{ PrdDesc: 'Tea', AssAmt: 10 }, { PrdDesc: 'Laptop', UnitPrice: 900 }]), assetUses), null);
  eq('a NON-asset line with no amount still gets the generic wait, even beside an asset line', N.problemOf(lines([{ PrdDesc: 'Tea', UnitPrice: 10 }, { PrdDesc: 'Laptop', UnitPrice: 900 }]), assetUses), { kind: 'line_no_amount', at: 1, name: 'Tea' });
  eq('a bill with no lines at all always waits, whatever it is for', N.problemOf(totalsOnly(), { lines: [{ use: 'asset' }] }), { kind: 'no_lines' });
  eq('a tax-only line WITHOUT AssAmt is named; with AssAmt 0 and tax it is known (byRateOf adds the tax)', [N.problemOf(lines([{ GstRt: 18, CgstAmt: 9, SgstAmt: 9 }])).kind, N.problemOf(lines([{ GstRt: 18, AssAmt: 0, CgstAmt: 9, SgstAmt: 9 }]))], ['line_no_amount', null]);
  eq('lines with amounts', N.problemOf(lines([{ GstRt: 18, AssAmt: 1000, CgstAmt: 90, SgstAmt: 90 }])), null);

  console.log('\n── N2 · the one sentence, per side ──');
  const mine = N.wordsOf({ noun: 'Bill', ref: 'C1-0001', mine: true, problem: { kind: 'no_lines' }, stated: '₹1,180.00' });
  eq('mine, a total stated', mine, 'Bill C1-0001 has a total of ₹1,180.00 but no lines, so nothing can be posted from it. Withdraw it and bill it again with its items, or record it by hand in the Day book.');
  ok('mine: never asks "the sender" (the person is the sender)', !/sender/i.test(mine));
  const received = N.wordsOf({ noun: 'Bill', ref: 'S-7', mine: false, problem: { kind: 'no_lines' }, stated: '' });
  eq('received', received, 'Bill S-7 carries no lines, so there is nothing to post. Ask the sender to send it again with its lines, or reject it and record their bill by hand.');
  ok('the sentence of a supplier invoice keeps its true words (carries no lines, nothing to post, ask the sender)', /carries no lines, so there is nothing to post\. Ask the sender to send it again with its lines/.test(received));
  ok('a bill id is never said: a uuid reads "with no number"', /^Bill with no number /.test(N.wordsOf({ noun: 'Bill', ref: '3b2f2a40-1111-4111-8111-111111111111', mine: true, problem: { kind: 'no_lines' }, stated: '' })));
  eq('a line with no figure: named, nothing posted, a way out', N.wordsOf({ noun: 'Bill', ref: 'C1-2', mine: true, problem: { kind: 'line_no_amount', at: 2, name: 'Tea' }, stated: '' }),
    'Bill C1-2 line 2 (Tea) carries no amount, so what the bill adds to is not known and nothing is posted. Withdraw it and bill it again with its items, or record it by hand in the Day book.');
  ok('a credit note I issued: "issue it again"', /Withdraw it and issue it again/.test(N.wordsOf({ noun: 'Credit note', ref: 'CN-1', mine: true, problem: { kind: 'no_lines' }, stated: '' })));
  ok('never says over by, short by, or a ₹0.00 tax invoice', !/over by|short by|tax invoice ₹0/.test(mine + received));

  const unreadable = N.verdict({ copy: { purpose: 'invoice' }, entry: { sells: false }, base: { ref: 'S-1' }, currency: 'INR' }, { get ValDtls() { throw new Error('unreadable'); } });
  ok('it fails closed: a total that cannot be read is left out of the sentence, the bill is still refused (queued), never posted', unreadable.kind === 'queue' && /carries no lines/.test(unreadable.why) && !unreadable.event, JSON.stringify(unreadable));

  console.log('\n── N3 · who sent it: the one side test ──');
  ok('I sold and I sent it: mine', N.isMine({ sender_entity_id: SELLER }, { sells: true, me: { entity_id: SELLER } }) === true);
  ok('a buyer copy that reads "sells" but another shop sent it: not mine', N.isMine({ sender_entity_id: OTHER }, { sells: true, me: { entity_id: SELLER } }) === false);
  ok('a bill I bought: not mine', N.isMine({ sender_entity_id: OTHER }, { sells: false, me: { entity_id: SELLER } }) === false);
  ok('sentByOther needs both ids', N.sentByOther({ sender_entity_id: OTHER }, { me: {} }) === false && N.sentByOther({ sender_entity_id: OTHER }, { me: { entity_id: SELLER } }) === true);

  console.log('\n── N4 · classify, on the twin: the three cases and the notes, before any gap is judged ──');
  const X = H.load();
  if (!X.src.dir) { console.log('   SKIP: ' + X.src.why); console.log('\n' + pass + ' passed, ' + fail + ' failed (classify part skipped)'); process.exitCode = fail ? 1 : 0; return; }
  const K = require(path.join(H.API, 'lib', 'books-hooks'));
  const till = (invoice, extra) => K.classify(Object.assign({ chit: { chit_id: 'c1', purpose: 'order', currency_code: 'INR', sender_entity_id: SELLER, business_json: { bill_no: 'C1-0001', till: { id: 'C1' }, billed_at: '2026-10-17T05:00:00Z', payment: pay(1180) } }, entry: { sells: true, invoice, me: { entity_id: SELLER } }, setting: S_IN }, extra || {}));
  const myBill = till(totalsOnly());
  ok('my own till bill, totals but no ItemList: QUEUED (never posted), the todo kind is the same waiting row (record)', myBill.kind === 'queue' && !myBill.event && myBill.todo === undefined, JSON.stringify(myBill));
  ok('…in words that name the missing lines, not a gap: "has a total of ₹1,180.00 but no lines"', /^Bill C1-0001 has a total of ₹1,180\.00 but no lines/.test(myBill.why) && !/over by|tax invoice ₹0/.test(myBill.why), myBill.why);
  ok('…and gives my way out (withdraw, bill again, or by hand), never "ask the sender"', /Withdraw it and bill it again/.test(myBill.why) && !/sender/.test(myBill.why));
  ok('…with no gap_minor (a gap was never judged)', myBill.gap_minor === undefined);

  const bought = K.classify({ chit: { chit_id: 'c2', purpose: 'order', currency_code: 'INR', sender_entity_id: OTHER, business_json: { bill_no: 'C1-0002', till: { id: 'C1' }, billed_at: '2026-10-17T05:00:00Z', payment: pay(1180) } }, entry: { sells: false, invoice: totalsOnly(), me: { entity_id: SELLER }, seller: { entity_id: OTHER } }, setting: S_IN, status: 'accepted' });
  ok('a counter bill I received, totals but no ItemList: queued with the received words', bought.kind === 'queue' && /^Bill C1-0002 carries no lines, so there is nothing to post\. Ask the sender/.test(bought.why) && !/over by/.test(bought.why), bought.why);

  const supplier = K.classify({ chit: { chit_id: 'c3', purpose: 'invoice', currency_code: 'INR', sender_entity_id: OTHER, business_json: { invoice_no: 'S-9', billed_at: '2026-10-17T05:00:00Z' } }, entry: { sells: false, invoice: totalsOnly(), me: { entity_id: SELLER }, seller: { entity_id: OTHER } }, setting: S_IN, status: 'accepted' });
  ok('a supplier invoice with no lines keeps its true words', supplier.kind === 'queue' && /carries no lines, so there is nothing to post\. Ask the sender to send it again with its lines/.test(supplier.why), supplier.why);

  const empty = till(lines([]));
  ok('an EMPTY list is the same case', empty.kind === 'queue' && /but no lines/.test(empty.why), empty.why);
  const noFigure = till(lines([{ PrdDesc: 'Tea', GstRt: 5 }]));
  ok('a line with no figure is named, never 0', noFigure.kind === 'queue' && /line 1 \(Tea\) carries no amount/.test(noFigure.why) && !/over by|short by/.test(noFigure.why), noFigure.why);
  const free = till(lines([{ PrdDesc: 'Sample', GstRt: 0, AssAmt: 0, CgstAmt: 0, SgstAmt: 0, IgstAmt: 0, CesAmt: 0 }]), { chit: { chit_id: 'c4', purpose: 'order', currency_code: 'INR', sender_entity_id: SELLER, business_json: { bill_no: 'C1-0004', till: { id: 'C1' }, billed_at: '2026-10-17T05:00:00Z', payment: { parts: [] } } } });
  ok('a FREE bill (lines that add to 0, nothing paid) is NOT this case: it is judged as before, never "no lines"', !/no lines|no amount/.test(free.why || ''), JSON.stringify(free));
  const withLines = till(lines([{ GstRt: 18, AssAmt: 1000, CgstAmt: 90, SgstAmt: 90, IgstAmt: 0, CesAmt: 0 }]));
  ok('a bill with its lines, paid 1180 on a 1180 invoice: posts (waits for its day) as before', withLines.kind === 'walkin' || withLines.kind === 'post', JSON.stringify(withLines));
  const gap = till(lines([{ GstRt: 18, AssAmt: 1000, CgstAmt: 90, SgstAmt: 90, IgstAmt: 0, CesAmt: 0 }]), { chit: { chit_id: 'c5', purpose: 'order', currency_code: 'INR', sender_entity_id: SELLER, business_json: { bill_no: 'C1-0005', till: { id: 'C1' }, billed_at: '2026-10-17T05:00:00Z', payment: pay(1100) } } });
  ok('a real gap on a bill that HAS lines still says the gap (the payment words stay for the case they are true for)', gap.kind === 'queue' && /short by ₹80\.00: paid ₹1,100\.00, tax invoice ₹1,180\.00/.test(gap.why), gap.why);

  const note = K.classify({ chit: { chit_id: 'c6', purpose: 'credit_note', currency_code: 'INR', sender_entity_id: SELLER, business_json: { bill_no: 'CN-1', till: { id: 'C1' }, billed_at: '2026-10-17T05:00:00Z', refund: pay(1180) } }, entry: { sells: true, invoice: totalsOnly(), me: { entity_id: SELLER } }, setting: S_IN });
  ok('a credit note I issued with totals but no lines: named, not "refund is not the note\'s total ₹0.00"', note.kind === 'queue' && /^Credit note CN-1 has a total of ₹1,180\.00 but no lines/.test(note.why), note.why);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('   FAIL crashed: ' + e.stack); process.exitCode = 1; });
