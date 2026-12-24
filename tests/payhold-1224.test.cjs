// @guard
/**
 * payhold-1224.test.cjs — MONEY A DISPUTE HOLDS IS NEVER OFFERED AS AN ADVANCE WITHOUT A QUESTION (rehearse2-1224 P1; the owner, 24 Dec 2026: "a dispute holds the bill from payment").
 * Hand figures (the sit-x5 Harbourline Cafe case, demo5 seed rb24; AU shop, AUD):
 *   Quillfield Studio — ONE open bill S-C12 880.00, in an open rail dispute. Payable now 0.00, held 880.00.
 *   Tallowood Wholesale — W-C11 1,100.00 and W-C12 1,100.00, W-C12 in an open rail dispute. Payable now 1,100.00, held 1,100.00.
 *   H1  the proposal says both figures: payable_minor (the bills not held) and held { minor, bills, words }; open_minor still counts every open bill.
 *   H2  the held sentence names the bill: "A$880.00 is held by a dispute on S-C12 and is not offered" (two or three bills are named too; a bill with no number is counted, not named).
 *   H3  Quillfield: 880.00 meant for bills is ASKED (W1 nothing_owed, the dispute named), never a silent advance.
 *   H9  "keep it as an advance" and a cheque (allocate none) are ASKED too while a dispute holds a bill (the coordinator's default of 25 Dec, fail closed; the owner's ruling is asked for): Quillfield 880.00 → W1, Tallowood 2,200.00 → W2 with no "would stay" half, Tallowood 500.00 → nothing; the unacknowledged cheque is refused, nothing posted; with no dispute an advance is asked nothing, as before.
 *   H10 ONLY the Pay sheet's own request (question.sheet, set by routes/books.js) is asked that: a chit's Mark paid on an ORDER (lib/books-hooks sends allocate none with its warn, no sheet flag) still posts with every bill held, asked nothing; and W1/W2 of every caller without the flag compare with the whole open, as on develop (a chit Mark paid by cheque of 1,500.00 to Tallowood is asked nothing).
 *   H4  Tallowood: 2,200.00 is ASKED (W2 excess 1,100.00 over the 1,100.00 payable now, the dispute named); 1,100.00 is asked nothing.
 *   H5  the one-call record refuses the unacknowledged 880.00 with the same words, nothing posted.
 *   H6  resolved on the rail: nothing is held, 880.00 settles the bill and is asked nothing.
 *   H11 every HTTP caller of POST /api/books/payments is the Pay sheet's request (routes/books.js writes sheet: true whatever the body holds), so a BANK LINE recorded through it to a supplier whose bills are held is asked too, whatever it sends for allocate (nothing at all included); acknowledged, it posts (noted by the cb-api signer).
 *   H8  payables only (the owner's line is "a bill we owe"): a receipt answers payable_minor null and held null, and W1/W2 read every open invoice as before.
 *   H7  no dispute: W2's words are the ones before ("… is more than the A$880.00 open …"); a payment that names its own bills is asked about those bills, with no hold named.
 * Red first: on develop before this change (books.openFor read open_minor, no books-pay-held) H1 to H5 fail: no held key, and 880.00 against a held bill raised no warning.
 * OWNS      the proof of the held part of a pay proposal and its question · CALLED BY scripts/guards.cjs (the @guard marker) · CARD 16-finance/README
 */
'use strict';
const path = require('path');
const H = require('./support/books-harness.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const SHOP = '11111111-1111-4111-8111-000000001225', QUILL = '22222222-2222-4222-8222-000000001225', TALLOW = '22222222-2222-4222-8222-000000001226';
const CHIT = { SC12: 'c0000000-0000-4000-8000-000000001201', WC11: 'c0000000-0000-4000-8000-000000001202', WC12: 'c0000000-0000-4000-8000-000000001203' };
const NOW = '2026-12-24T03:00:00Z';

/** Harbourline Cafe with Quillfield's one bill and Tallowood's two, each posted from its own chit */
async function shop() {
  const X = H.load();
  require(path.join(H.API, 'lib', 'shop-clock')).set(NOW);
  X.T.parties.push({ owner: SHOP, party_id: QUILL, party_no: 'P-00001', name: 'Quillfield Studio', supplier: true }, { owner: SHOP, party_id: TALLOW, party_no: 'P-00002', name: 'Tallowood Wholesale', supplier: true });
  X.T.identities.push({ identity_id: SHOP, display_name: 'Harbourline Cafe', country: 'AU', currency_code: 'AUD', timezone: 'Australia/Sydney', policy_flags: {} });
  await X.store.saveSetting(X.db, SHOP, { enabled: true, walkin_grain: 'day', country: 'AU', functional_currency: 'AUD' });
  await X.B.enable(X.db, SHOP, { by: SHOP, today: '2026-11-20' });
  for (const [party, ref, key, amount, date] of [[QUILL, 'S-C12', 'SC12', 880, '2026-12-10'], [TALLOW, 'W-C11', 'WC11', 1100, '2026-11-14'], [TALLOW, 'W-C12', 'WC12', 1100, '2026-12-14']])
    await X.B.postEntry(X.db, SHOP, { type: 'purchase_bill', ref, date, currency: 'AUD', party, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_chit_id: CHIT[key], source_ref: 'chit:' + CHIT[key] });
  return X;
}
const raise = (X, chit) => { const row = { dispute_id: 'd-' + chit.slice(-4), entity_id: SHOP, chit_id: chit, role: 'raiser', raised_by_entity_id: SHOP, status: 'open', created_at: '2026-12-23T22:00:00Z', resolved_at: null }; X.T.disputes.push(row); return row; };
const ask = (X, party, amount) => X.dbStub.withEntity(SHOP, (db) => X.B.proposeFor(db, SHOP, { party, direction: 'out', amount_minor: amount, currency: 'AUD' }));
/** the W1 to W4 list for one question, as the preview and the one-call record both ask it */
const warn = (X, party, name, amount, more) => X.dbStub.withEntity(SHOP, async (db) => {
  const question = Object.assign({ party, direction: 'out', amount_minor: amount, allocate: 'oldest_first', country: 'AU', sheet: true }, more); /* sheet: the Pay sheet's own request, as routes/books.js marks it */
  return X.B.duplicateWarnings(db, SHOP, question, await X.B.proposeFor(db, SHOP, { party, direction: 'out', amount_minor: amount, currency: 'AUD' }), name);
});
const codes = (list) => list.map((item) => item.code).join();
const pay = (X, party, more) => X.dbStub.withEntity(SHOP, (db) => X.B.recordPayment(db, SHOP, Object.assign({ party_id: party, direction: 'out', currency: 'AUD', mode: 'bank', received_at: '2026-12-24', by: SHOP, strict_date: false }, more)));

(async () => {
  console.log('\n== payhold-1224 · held money is never offered as an advance without a question ==\n');
  if (!H.enginesSrc().dir) { console.log('   SKIP: ' + H.enginesSrc().why + '\n\n0 checks'); process.exit(1); }
  const PayHeld = require(path.join(H.API, 'lib', 'books-pay-held'));

  /* H2: the sentence, from rows as proposeFor builds them (the twin keeps no bill numbers, so the naming is proved on the rows themselves) */
  const row = (bill_no, open_minor, disputed) => ({ against_ref: 'r-' + bill_no, bill_no, open_minor, apply_minor: 0, disputed });
  const one = PayHeld.partOf([row('S-C12', 88000, true)], 'AUD', 'out');
  ok('H2 one held bill: payable 0.00, held 880.00, named', one.payable_minor === 0 && one.held.minor === 88000 && /^\D*880\.00 is held by a dispute on S-C12 and is not offered$/.test(one.held.words) && one.held.bills.length === 1 && one.held.bills[0].bill_no === 'S-C12', JSON.stringify(one));
  const two = PayHeld.partOf([row('W-C11', 110000, false), row('W-C12', 110000, true)], 'AUD', 'out');
  ok('H2 one of two held: payable 1,100.00, held 1,100.00 on W-C12', two.payable_minor === 110000 && two.held.minor === 110000 && /1,100\.00 is held by a dispute on W-C12 and is not offered$/.test(two.held.words), JSON.stringify(two));
  const many = PayHeld.partOf([row('A-1', 100, true), row('A-2', 200, true), row('A-3', 300, true), row(null, 400, true)], 'AUD', 'out');
  ok('H2 several held: every one counted (10.00), the numbered ones named "A-1, A-2 and A-3"', many.held.minor === 1000 && / on A-1, A-2 and A-3 and is not offered$/.test(many.held.words) && many.held.bills.length === 4, JSON.stringify(many.held));
  const none = PayHeld.partOf([row('A-1', 100, false)], 'AUD', 'out');
  ok('H2 nothing held: held is null and payable is the open', none.held === null && none.payable_minor === 100, JSON.stringify(none));
  ok('H2 a held bill with no number is said without a number', /\.00 is held by a dispute and is not offered$/.test(PayHeld.partOf([row(null, 400, true)], 'AUD', 'out').held.words));

  const X = await shop();
  raise(X, CHIT.SC12); raise(X, CHIT.WC12);
  const quill = await ask(X, QUILL, 88000);
  ok('H1 Quillfield: payable now 0.00, held 880.00, nothing applied; the owed figure does not move (880.00)', quill.payable_minor === 0 && !!quill.held && quill.held.minor === 88000 && quill.apply_minor === 0 && quill.open_minor === 88000, JSON.stringify([quill.payable_minor, quill.held, quill.apply_minor, quill.open_minor]));
  const tallow = await ask(X, TALLOW, 220000);
  ok('H1 Tallowood: payable now 1,100.00, held 1,100.00, 1,100.00 applied of the 2,200.00 owed', tallow.payable_minor === 110000 && !!tallow.held && tallow.held.minor === 110000 && tallow.apply_minor === 110000 && tallow.open_minor === 220000, JSON.stringify([tallow.payable_minor, tallow.held, tallow.apply_minor, tallow.open_minor]));

  const w1 = await warn(X, QUILL, 'Quillfield Studio', 88000);
  ok('H3 Quillfield 880.00 for bills is asked: W1 nothing_owed, 880.00 over, the dispute named', codes(w1) === 'nothing_owed' && w1[0].over_minor === 88000 && /^Nothing is payable to Quillfield Studio now: \D*880\.00 is held by a dispute\b/.test(w1[0].words), JSON.stringify(w1));
  const advance = await warn(X, QUILL, 'Quillfield Studio', 88000, { allocate: 'none', sheet: true });
  const hook = await warn(X, QUILL, 'Quillfield Studio', 88000, { allocate: 'none', sheet: undefined });
  const hookCheque = await warn(X, TALLOW, 'Tallowood Wholesale', 150000, { allocate: undefined, sheet: undefined });
  ok('H10 a chit Mark paid by cheque (no allocate, no list, no sheet flag): 1,500.00 to Tallowood is under the 2,200.00 open and is asked nothing, as on develop', hookCheque.length === 0, JSON.stringify(hookCheque));
  ok('H10 allocate none with no sheet flag (a chit Mark paid on an order) is asked nothing under a hold', hook.length === 0, JSON.stringify(hook));
  ok('H9 "keep it as an advance" (allocate none) of 880.00 to Quillfield is asked: W1, the dispute named', codes(advance) === 'nothing_owed' && /^Nothing is payable to Quillfield Studio now: \D*880\.00 is held by a dispute\b/.test(advance[0].words), JSON.stringify(advance));
  const keptOver = await warn(X, TALLOW, 'Tallowood Wholesale', 220000, { allocate: 'none', sheet: true });
  ok('H9 an advance of 2,200.00 to Tallowood is asked: W2, the dispute named, no "would stay" half', codes(keptOver) === 'excess' && /2,200\.00 is more than the \D*1,100\.00 payable now \(\D*1,100\.00 is held by a dispute\)\.$/.test(keptOver[0].words), JSON.stringify(keptOver));
  const keptSmall = await warn(X, TALLOW, 'Tallowood Wholesale', 50000, { allocate: 'none', sheet: true });
  ok('H9 an advance of 500.00 to Tallowood (under the 1,100.00 payable) is asked nothing', keptSmall.length === 0, JSON.stringify(keptSmall));
  const w2 = await warn(X, TALLOW, 'Tallowood Wholesale', 220000);
  ok('H4 Tallowood 2,200.00 is asked: W2 excess 1,100.00 over the 1,100.00 payable now, the dispute named', codes(w2) === 'excess' && w2[0].over_minor === 110000 && /2,200\.00 is more than the \D*1,100\.00 payable now \(\D*1,100\.00 is held by a dispute\) — \D*1,100\.00 would stay with Tallowood Wholesale as an advance\.$/.test(w2[0].words), JSON.stringify(w2));
  const exact = await warn(X, TALLOW, 'Tallowood Wholesale', 110000);
  ok('H4 Tallowood 1,100.00 (what is payable) is asked nothing', exact.length === 0, JSON.stringify(exact));

  const entriesBefore = X.T.entries ? X.T.entries.length : null;
  const refused = await pay(X, QUILL, { amount_minor: 88000, client_ref: 'payhold-quill', allocate: 'oldest_first', warn: { acknowledge: [], country: 'AU', name: 'Quillfield Studio', sheet: true } }).then((out) => out, (e) => e);
  ok('H5 the one-call record refuses the unacknowledged 880.00 with the dispute named', refused instanceof Error && /Nothing is payable to Quillfield Studio now/.test(String(refused.message)) && codes(refused.warnings || []) === 'nothing_owed', String(refused && (refused.message || JSON.stringify(refused))));
  ok('H5 …and posted no entry', entriesBefore === null || X.T.entries.length === entriesBefore, String(X.T.entries && X.T.entries.length) + ' vs ' + entriesBefore);

  const cheque = await pay(X, QUILL, { amount_minor: 88000, client_ref: 'payhold-quill-chq', mode: 'cheque', cheque: { no: '000123', bank: 'Test Bank', date: '2026-12-24' }, allocate: 'none', warn: { acknowledge: [], country: 'AU', name: 'Quillfield Studio', sheet: true } }).then((out) => out, (e) => e);
  ok('H9 the unacknowledged cheque of 880.00 to Quillfield is refused with the dispute named, nothing posted', cheque instanceof Error && /Nothing is payable to Quillfield Studio now/.test(String(cheque.message)) && (entriesBefore === null || X.T.entries.length === entriesBefore), String(cheque && (cheque.message || JSON.stringify(cheque))));

  const order = await pay(X, QUILL, { amount_minor: 88000, client_ref: 'payhold-quill-order', allocate: 'none', warn: { acknowledge: [], country: 'AU', name: 'Quillfield Studio' } }).then((out) => out, (e) => e);
  ok('H10 a Mark paid on an order (allocate none, warn with no sheet flag, as books-hooks sends it) still POSTS with every bill held', !(order instanceof Error) && !!order.payment && order.payment.status === 'recorded' && (entriesBefore === null || X.T.entries.length > entriesBefore), String(order && (order.message || JSON.stringify(order.payment))));

  const bankLine = { amount_minor: 88000, client_ref: 'payhold-quill-bankline', mode: 'bank', reference: 'bank line 24 Dec' }; /* as a bank line records it: no allocate, no list */
  const lineRefused = await pay(X, QUILL, Object.assign({}, bankLine, { warn: { acknowledge: [], country: 'AU', name: 'Quillfield Studio', sheet: true } })).then((out) => out, (e) => e);
  const beforeLine = X.T.entries ? X.T.entries.length : null;
  ok('H11 a bank line of 880.00 to Quillfield through POST /payments (no allocate sent) is refused unacknowledged, the dispute named', lineRefused instanceof Error && codes(lineRefused.warnings || []) === 'nothing_owed' && /held by a dispute/.test(String(lineRefused.message)), String(lineRefused && (lineRefused.message || JSON.stringify(lineRefused.payment))));
  const lineTaken = await pay(X, QUILL, Object.assign({}, bankLine, { warn: { acknowledge: [{ code: 'nothing_owed', over_minor: 88000 }], country: 'AU', name: 'Quillfield Studio', sheet: true } })).then((out) => out, (e) => e);
  ok('H11 acknowledged, the same bank line posts', !(lineTaken instanceof Error) && !!lineTaken.payment && (beforeLine === null || X.T.entries.length > beforeLine), String(lineTaken && (lineTaken.message || JSON.stringify(lineTaken.payment))));
  const routeText = require('fs').readFileSync(path.join(H.API, 'routes', 'books.js'), 'utf8');
  ok('H11 the route writes the flag itself on both questions and never reads it from the body', (routeText.match(/sheet: true/g) || []).length === 2 && !/body\.sheet\b|\(req\.body \|\| \{\}\)\.sheet\b/.test(routeText));

  const Y = await shop();
  const plain = await warn(Y, QUILL, 'Quillfield Studio', 99000, { allocate: 'none', sheet: true });
  ok('H9 no dispute: an advance (allocate none) is asked nothing, as before', plain.length === 0, JSON.stringify(plain));
  const open = raise(Y, CHIT.SC12);
  ok('H6 held while open: payable 0.00', (await ask(Y, QUILL, 88000)).payable_minor === 0);
  open.status = 'resolved'; open.resolved_at = '2026-12-24T02:30:00Z';
  const freed = await ask(Y, QUILL, 88000);
  const freedWarn = await warn(Y, QUILL, 'Quillfield Studio', 88000);
  ok('H6 resolved on the rail: 880.00 is offered again (payable 880.00, applied 880.00, nothing held) and asked nothing', freed.payable_minor === 88000 && freed.apply_minor === 88000 && freed.held === null && freedWarn.length === 0, JSON.stringify([freed.payable_minor, freed.apply_minor, freed.held, freedWarn]));

  const over = await warn(Y, QUILL, 'Quillfield Studio', 100000);
  ok('H7 no dispute: W2 says what it said before ("… is more than the A$880.00 open — …")', codes(over) === 'excess' && over[0].over_minor === 12000 && /1,000\.00 is more than the \D*880\.00 open — \D*120\.00 would stay with Quillfield Studio as an advance\.$/.test(over[0].words), JSON.stringify(over));
  const refOfC11 = tallow.proposal.find((item) => !item.disputed).against_ref;
  const named = await warn(X, TALLOW, 'Tallowood Wholesale', 120000, { allocate: undefined, allocations: [{ against_ref: refOfC11, amount_minor: 120000 }] });
  ok('H7 a payment that names W-C11 is asked about W-C11 alone (100.00 over its 1,100.00), no hold named', codes(named) === 'excess' && named[0].over_minor === 10000 && !/held by a dispute/.test(named[0].words), JSON.stringify(named));

  /* H8: the owner's line covers a bill WE OWE: the Receive side answers as before (no held key, no payable figure, W1/W2 against every open invoice) */
  const receipt = PayHeld.partOf([row('INV-1', 33000, true)], 'AUD', 'in');
  ok('H8 a receipt is not judged by this rule: payable_minor null, held null', receipt.payable_minor === null && receipt.held === null, JSON.stringify(receipt));
  ok('H8 books.openFor falls back to every open bill when the proposal names no payable figure', X.B.openFor({ sheet: true }, { open_minor: 33000, payable_minor: null }) === 33000 && X.B.openFor({ sheet: true }, { open_minor: 33000, payable_minor: 0 }) === 0);
  ok('H10 books.openFor without the sheet flag is the whole open, as on develop, whatever the proposal says is payable', X.B.openFor({}, { open_minor: 33000, payable_minor: 0 }) === 33000);

  console.log('\n' + (fail ? '  FAIL ' + fail + ' failed' : '  ok ' + pass + ' passed') + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
