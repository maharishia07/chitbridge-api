// @guard
/**
 * msc-answer-keys-1214.test.cjs — MSC-003 · MSC-005 · MSC-006: three additive answer keys, each the figure the one existing calculation already holds (the web stops subtracting, netting and counting in the browser).
 * CARD      14-accounting/gst-returns
 * UNIT      lib/books-period.js paidFigures · lib/books-period-carried.js subtractPaidSince · lib/books-opening.js byAccountOf · lib/bank-statement-page.js monthsDueOf
 * MIN unit-per-rule
 * MIN refusal-path
 * HAND-COMPUTED
 *   MSC-003  rcm_minor { igst: 10000 } owed, a payment named for the period paid 4000 on the igst reverse-charge role, forward heads (igst 0, cgst 0) all paid → still_to_pay_rcm_minor { igst: 6000 }, total 6000 (= 0 + 6000).
 *            Paid 12000 (more than owed) → { igst: 0 } (never negative), total 0. Nothing paid → { igst: 10000 }. A closed period replayed with 1000 more paid since the close → { igst: 5000 }.
 *            A pack with no reverse-charge head → {}. A close with NO rcm_minor (an ordinary month: setOffOf passes reverse charge only when a reverse-charge ledger holds an amount) → { each head: 0 }, no note, total as before.
 *   MSC-005  a line with no amount on a side → that ledger net_minor null. bank 1500 holds opening lines Dr 10000 and Cr 2500 → by_account['1500'].net_minor 7500; a debtors line WITH a party (Dr 3000) is not in it; a ledger whose only lines have a party has no key; no lines → {} (not 0).
 *   MSC-006  books start 2026-07-01, today 2026-12-14, answer months 2026-07 .. 2026-12 → 5 (Jul to Nov ended; Dec is in progress). Books start 2026-09-01 → Jul and Aug are before the books: 3 (Sep, Oct, Nov).
 *            No books start known → null (not known, never a guess that no month is before it). Shop's day unknown → null (never 0). No months → 0.
 * Run: node tests/msc-answer-keys-1214.test.cjs
 */
'use strict';
const assert = require('assert');
const path = require('path');
const lib = (name) => require(path.join(__dirname, '..', 'lib', name));
let checks = 0;
const ok = (cond, what) => { assert.ok(cond, what); checks += 1; };
const same = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' · got ' + JSON.stringify(got)); checks += 1; };

/* MSC-003 */
const Period = lib('books-period.js');
const pack = { taxHeads: ['igst', 'cgst'], taxLedgers: { igst: { output: 'igst_out', rcm: 'igst_rcm' }, cgst: { output: 'cgst_out' } } };
const owed = { payable_minor: { igst_minor: 0, cgst_minor: 0 }, rcm_minor: { igst: 10000 } };
const paid = (rcmPaid) => ({ output: {}, rcm: rcmPaid, inSpan: { output: {}, rcm: {} }, entries: [], lastDate: null });
const four = Period.paidFigures(pack, owed, paid({ igst: 4000 }), 'INR');
same(four.still_to_pay_rcm_minor, { igst: 6000 }, 'igst 10000 owed, 4000 paid → 6000');
ok(four.still_to_pay_total_minor === 6000 && four.still_to_pay_total_minor === 0 + 0 + four.still_to_pay_rcm_minor.igst, 'the total carries the same figure (forward 0 + reverse charge 6000)');
same(Period.paidFigures(pack, owed, paid({ igst: 12000 }), 'INR').still_to_pay_rcm_minor, { igst: 0 }, 'paid above what is owed → 0, never negative');
same(Period.paidFigures(pack, owed, paid({}), 'INR').still_to_pay_rcm_minor, { igst: 10000 }, 'nothing paid → the whole amount');
same(Period.paidFigures({ taxHeads: ['gst'], taxLedgers: { gst: { output: 'gst_out' } } }, { payable_minor: { gst_minor: 500 }, rcm_minor: {} }, paid({}), 'INR').still_to_pay_rcm_minor, {}, 'a pack with no reverse-charge head → {}');
const Carried = require(path.join('..', 'lib', 'books-period-carried.js'))({ headsOf: (p) => p.taxHeads.map((head) => Object.assign({ head }, p.taxLedgers[head])), rcmHeadsOf: (p) => p.taxHeads.filter((head) => p.taxLedgers[head].rcm), minorMap: (map, names, suffix) => names.reduce((out, name) => Object.assign(out, { [name + suffix]: map[name] || 0 }), {}), lineAmount: (map, key) => (map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : 0) });
const replay = { still_to_pay_minor: { igst_minor: 0, cgst_minor: 0 }, rcm_minor: { igst: 10000 } };
Carried.subtractPaidSince(replay, pack, { paid_rcm: { igst: 4000 } }, {}, { igst: 1000 }, 'INR');
same(replay.still_to_pay_rcm_minor, { igst: 5000 }, 'a closed period replayed: 4000 at the close + 1000 since → 5000');
ok(replay.still_to_pay_total_minor === 5000, 'the replay total is the same figure');

const twoHeads = { taxHeads: ['igst', 'cgst'], taxLedgers: { igst: { output: 'igst_out', rcm: 'igst_rcm' }, cgst: { output: 'cgst_out', rcm: 'cgst_rcm' } } };
same(Period.paidFigures(twoHeads, { payable_minor: {}, rcm_minor: { igst: 10000, cgst: 5000 } }, paid({ igst: 4000 }), 'INR').still_to_pay_rcm_minor, { igst: 6000, cgst: 5000 }, 'two reverse-charge heads, only igst paid');
const replayOver = { still_to_pay_minor: { igst_minor: 0, cgst_minor: 0 }, rcm_minor: { igst: 10000 } };
Carried.subtractPaidSince(replayOver, pack, { paid_rcm: { igst: 10000 } }, {}, { igst: 500 }, 'INR');
same(replayOver.still_to_pay_rcm_minor, { igst: 0 }, 'a replay that paid more than owed → 0, never negative');
const periodSource = require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'books-period.js'), 'utf8');
ok(/'still_to_pay_minor', 'still_to_pay_rcm_minor', 'still_to_pay_total_minor'/.test(periodSource), 'a close whose paid figures are not shown drops the reverse-charge key with the others');

/* Athi 14 Dec 2026: not known is never 0 */
const noRcm = Period.paidFigures(pack, { payable_minor: { igst_minor: 0, cgst_minor: 0 } }, paid({}), 'INR');
same(noRcm.still_to_pay_rcm_minor, { igst: 0 }, 'an ordinary close has NO rcm_minor (setOffOf passes reverse charge only when a reverse-charge ledger holds an amount): a known nothing, { igst: 0 }, never null');
ok(!('still_to_pay_rcm_note' in noRcm), 'and no note key');
ok(noRcm.still_to_pay_total_minor === 0, 'the total is as before (0)');
same(Period.paidFigures(pack, { payable_minor: {}, rcm_minor: {} }, paid({}), 'INR').still_to_pay_rcm_minor, { igst: 0 }, 'a PRESENT rcm_minor without the head = no such tax, a known nothing: 0');
const replayNone = { still_to_pay_minor: { igst_minor: 0, cgst_minor: 0 } };
Carried.subtractPaidSince(replayNone, pack, { paid_rcm: {} }, {}, { igst: 1000 }, 'INR');
same(replayNone.still_to_pay_rcm_minor, { igst: 0 }, 'an older closed period with no rcm_minor, replayed → { igst: 0 } (a known nothing), and the total is as before');

/* a head that IS there with no amount refuses: owed, paid at the close, paid since */
const noValue = (fn, what) => { assert.throws(fn, (error) => error.code === 'MONEY_AMOUNT_INVALID', what); checks += 1; };
const closed = (owedIgst) => ({ still_to_pay_minor: { igst_minor: 0, cgst_minor: 0 }, rcm_minor: { igst: owedIgst } });
for (const blank of [null, undefined, '']) {
  noValue(() => Carried.subtractPaidSince(closed(blank), pack, { paid_rcm: {} }, {}, {}, 'INR'), 'owed with no amount (' + String(blank) + ')');
  noValue(() => Carried.subtractPaidSince(closed(10000), pack, { paid_rcm: { igst: blank } }, {}, {}, 'INR'), 'paid at the close with no amount (' + String(blank) + ')');
  noValue(() => Carried.subtractPaidSince(closed(10000), pack, { paid_rcm: {} }, {}, { igst: blank }, 'INR'), 'paid since with no amount (' + String(blank) + ')');
}

/* MSC-005 */
const Opening = lib('books-opening.js');
const line = (code, dr, cr, party) => ({ code, dr_minor: dr, cr_minor: cr, party_id: party || null });
const rows = [line('1500', 10000, 0), line('1500', 0, 2500), line('1300', 3000, 0, 'p1'), line('3000', 0, 7500)];
const byAccount = Opening.byAccountOf(rows, 'INR');
ok(byAccount['1500'].net_minor === 7500, 'bank 1500: Dr 10000 less Cr 2500 → 7500');
ok(byAccount['3000'].net_minor === -7500, 'equity 3000: Cr 7500 → -7500');
ok(!('1300' in byAccount), 'a ledger with only party lines has no key');
const noAmount = Opening.byAccountOf([line('1500', 10000, 0), { code: '1500', party_id: null, dr_minor: undefined, cr_minor: 2500 }, line('3000', 0, 100)], 'INR');
ok(noAmount['1500'].net_minor === null && noAmount['3000'].net_minor === -100, 'a line with no Dr on its side → that ledger net is null, never a sum that looks complete; other ledgers stand');
same(Opening.byAccountOf([], 'INR'), {}, 'no lines → {} (nothing saved, not 0)');
same(Opening.byAccountOf([line('1500', 5000, 0), line('1500', 0, 5000)], 'INR'), { '1500': { net_minor: 0 } }, 'lines that net to 0 → { net_minor: 0 }, the key stays (saved, balanced)');

/* MSC-006 */
const Page = lib('bank-statement-page.js');
const half = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
ok(Page.monthsDueOf(half, '2026-07-01', '2026-12-14') === 5, 'start 1 Jul, today 14 Dec → Jul to Nov = 5');
ok(Page.monthsDueOf(half, '2026-09-01', '2026-12-14') === 3, 'start 1 Sep → Jul and Aug are before the books: 3');
ok(Page.monthsDueOf(half, null, '2026-12-14') === null, 'no books start known (books not switched on) → not known: null, never a count that guesses no month is before it');
ok(Page.monthsDueOf(half, '2026-07-01', null) === null, "the shop's day unknown → null, never 0");
ok(Page.monthsDueOf([], '2026-07-01', '2026-12-14') === 0, 'no months → 0');
ok(Page.monthsDueOf(['2026-05', '2026-06'], null, '2026-12-14') === null, 'no books start known: past months are not counted either (null)');
ok(Page.monthsDueOf(half, '2026-07-01', '2026-12-31') === 5 && Page.monthsDueOf(half, '2026-07-01', '2027-01-01') === 6, 'a month is due once its last day is before today: 31 Dec still 5, 1 Jan 6');

/* the reader named: months_due asks the one rule (books-start.isBefore), never a date compare of its own */
const source = require('fs').readFileSync(path.join(__dirname, '..', 'lib', 'bank-statement-page.js'), 'utf8');
ok(/require\('\.\/books-start'\)/.test(source) && /isBefore\(last, booksStart\)/.test(source), 'monthsDueOf asks lib/books-start isBefore');
const route = require('fs').readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8');
ok(/months_due: bankStatementPage\.monthsDueOf\(/.test(route), 'GET /bank/statement-files answers months_due from monthsDueOf');
console.log('msc-answer-keys-1214: ' + checks + ' checks ok');
