// @guard
'use strict';
/**
 * tests/movein-assumed-links-reversal-number-1219.test.cjs — WHICH RECEIPT A XERO REVERSAL CANCELS: the one written BEFORE it (lower journal number), read through worldOf. Made-up contacts, refs and money, minor units.
 * A reversal journal is written after the receipt it cancels. A re-entered receipt back-dated before the reversal's day is numbered AFTER the reversal, so it is not the one cancelled.
 *   P1: invoice 1 (1,000.00, 1 Jan); receipt 60 (1,000.00, 2 Jan, pays it, rule a); receipt 30 (1,000.00, 3 Jan, nothing open: on account); reversal 50 (3 Jan).
 *       HAND: 50 cancels 30 (lower number), 60 keeps its link. By day order it cancelled 60 (linked first) and left 30 on account.
 *   P2: invoice 1 (500.00); receipts 10 (500.00, pays it) and 20 (500.00, nothing open) one day; reversal 90 the same day. HAND: 90 cancels 20, 10 keeps its link.
 *   P3 (other direction): receipt 60 (200.00, on account, no invoice) and a reversal 5 (200.00) later: 5 is numbered before 60, so it cancels nothing: unpaired, 60 stays on account.
 *   P4: a reversal beyond the 90 days of a lower-numbered held receipt stays unpaired (the limit is kept).
 *   P5: refs with no Xero number keep the day-order reading: the latest linked receipt is cancelled.
 *   P7: invoices 1 (1 Jan) and 2 (5 Jan), 100.00 each; receipt 20 (1 Jan) paid 1, cancelled by 75, entered again as 80 (1 Jan); receipt 70 (5 Jan) pays 2; reversal 90 (5 Jan).
 *       HAND: Xero dates a reversal as the receipt it cancels, so 90 cancels 70 (its own day), not 80 (higher number, other day). By number alone it cancelled 80.
 *   P6: books-reversed-linked.pairOf takes the highest-numbered lower receipt, not the latest day.
 * It goes red when the planner or pairOf ignores the journal number.
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Assumed = require('../lib/move-in-assumed-links');
const Linked = require('../lib/books-reversed-linked');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
function fakeDb(rows) {
  const items = rows.map((r, i) => ({ item_id: i + 1, against_ref: r.ref, ref: r.ref, ref_kind: r.ref_kind, amount_minor: r.amount_minor, reverses: null }));
  const found = rows.map((r, i) => Object.assign({ item_id: i + 1, party_id: 'P1', kind: null, dr_asset: false, cr_asset: false, has_other: false }, r));
  return { query: async (sql) => (/FROM party_item p JOIN journal_entry/.test(sql) ? { rows: found } : { rows: items }) };
}
const chart = [{ role: 'debtors', account_id: 'AR' }];
const ref = (k) => 'movein-gl:xero:' + k;
const inv = (k, day, minor) => ({ ref: ref(k), day, ref_kind: 'bill', amount_minor: minor });
const pay = (k, day, minor) => ({ ref: ref(k), day, ref_kind: 'advance', amount_minor: -minor });
const unpay = (k, day, minor) => ({ ref: ref(k), day, ref_kind: 'bill', amount_minor: minor, cr_asset: true });
const plan = async (rows) => {
  const p = Assumed.planAssumed(await Assumed.worldOf(fakeDb(rows), 'E1', chart, 'AUD'), 'AUD');
  return { links: p.links.map((l) => [l.credit_ref, l.against_ref, l.rule]), held: p.onAccount.map((o) => o.ref), settled: p.settled.map((s) => [s.credit_ref, s.against_ref]), unpaired: p.unpaired.map((u) => u.ref) };
};

(async () => {
  eq(await plan([unpay(50, '2026-01-03', 100000), pay(30, '2026-01-03', 100000), pay(60, '2026-01-02', 100000), inv(1, '2026-01-01', 100000)]),
    { links: [[ref(60), ref(1), 'a']], held: [], settled: [[ref(30), ref(50)]], unpaired: [] }, 'P1: the reversal cancels the held lower-numbered receipt, the back-dated one keeps its link');
  eq(await plan([inv(1, '2026-02-01', 50000), pay(10, '2026-02-02', 50000), pay(20, '2026-02-02', 50000), unpay(90, '2026-02-02', 50000)]),
    { links: [[ref(10), ref(1), 'a']], held: [], settled: [[ref(20), ref(90)]], unpaired: [] }, 'P2: the later duplicate is the one cancelled');
  eq(await plan([pay(60, '2026-03-01', 20000), unpay(5, '2026-03-02', 20000)]),
    { links: [], held: [ref(60)], settled: [], unpaired: [ref(5)] }, 'P3: no lower-numbered receipt, nothing is cancelled');
  eq(await plan([pay(30, '2026-01-01', 20000), unpay(50, '2026-06-01', 20000)]),
    { links: [], held: [ref(30)], settled: [], unpaired: [ref(50)] }, 'P4: beyond 90 days it stays unpaired');
  eq(await plan([inv(1, '2026-01-01', 10000), pay(20, '2026-01-01', 10000), unpay(75, '2026-01-01', 10000), pay(80, '2026-01-01', 10000), inv(2, '2026-01-05', 10000), pay(70, '2026-01-05', 10000), unpay(90, '2026-01-05', 10000)]),
    { links: [[ref(80), ref(1), 'a']], held: [], settled: [[ref(20), ref(75)], [ref(70), ref(90)]], unpaired: [] }, 'P7: the reversal cancels the receipt of its own day, not a higher-numbered one of another day');
  const qb = (k) => 'movein-gl:qb:' + k;
  const rows = [{ ref: qb(1), day: '2026-01-01', ref_kind: 'bill', amount_minor: 100000 }, { ref: qb(9), day: '2026-01-02', ref_kind: 'advance', amount_minor: -100000 }, { ref: qb(3), day: '2026-01-03', ref_kind: 'bill', amount_minor: 100000, cr_asset: true }];
  eq((await plan(rows)).settled, [[qb(9), qb(3)]], 'P5: a ref without a Xero number keeps the day-order reading');
  const alloc = (r, day, other) => ({ party_id: 'P1', receipt_ref: ref(r), invoice_ref: ref(other), note: 'assumed:a', minor: 1000, total_minor: 1000, receipt_day: day, invoice_entry: 'e' + other });
  const out = Linked.pairOf([{ ref: ref(50), party_id: 'P1', day: '2026-01-05', amount: 1000 }], [alloc(40, '2026-01-05', 1), alloc(70, '2026-01-02', 2), alloc(30, '2026-01-05', 3), alloc(45, '2026-01-04', 4)]);
  eq(out.map((o) => o.receipt_ref), [ref(40)], 'P6: pairOf takes receipt 40 (own day, highest number below 50), not 70 (later number) nor 45 (higher number, other day) nor 30');
  console.log('movein-assumed-links-reversal-number-1219: ' + n + ' checks passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
