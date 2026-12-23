#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/move-in-late-reversal-1222.test.cjs — A RECEIPT REVERSED AFTER ITS TAX PERIOD WAS LODGED STAYS IN THAT PERIOD AND IS TAKEN BACK IN THE PERIOD THE REVERSAL WAS POSTED (lane rule-u-lodged-1222; ATHI-DECISIONS 22 Dec; GST Act 1999 s29-20(1), "posted" our proxy for "become aware").
 * Made-up figures. HAND (A$, cents): invoice INV 214.50 = sales 195.00 + GST 19.50 (21450 = 19500 + 1950; 21450 / 11 = 1950 exactly). Receipt R 214.50 on 2025-02-18 (Xero journal 34489) in the quarter Jan-Mar 2025, lodged on 2025-04-28.
 *   The reversal (journal 49065) is dated 2025-02-18 but POSTED 2026-03-11.
 *   Lodged quarter Jan-Mar 2025: G1 214.50, 1A 19.50 (as lodged, unchanged). Quarter Jan-Mar 2026 (holds 2026-03-11): sales -195.00, GST -19.50, i.e. G1 -214.50 and 1A -19.50. Oct-Dec 2025: 0.
 *   The reversal posted 2025-04-01 (before the lodged day), the same day, with no posted day, no lodged day, the receipt itself posted after the lodged day, QuickBooks refs (no Xero number, no posted day) and a receipt still on account: NOT late, today's reading.
 * PLANNER  (pure planAssumed)  A late: the link stays, one lateReversals row dated 2026-03-11, one settled u, nothing unpaired · B..H each not late: the link is dropped as before · I a late pair needs a LINKED receipt (on account: settled only).
 * READER   (the AU pack, run)  J lodged quarter unchanged · K the posted quarter -19.50 / -195.00 · L a quarter between: 0 · M an ordinary reversed allocation still holds the document (nothing counted) · N allocationsOf says it in two rows.
 * STORE    O the dated reversal rows are the engine's shape and pass outstanding(): the invoice reopens, the receipt returns to account · P a hand allocation (no assumed: stamp) is never taken back · Q a "negative" allocation (+ against the bill) is refused by outstanding().
 * ONE RULE (planWithoutCancelled)  R1 a late pair beside an in-period pair · R2, R3 no room in the plan without the pair: cancelled as before and counted · R4 two late receipts on one invoice: the first only · R5 planned again: nothing · R6 the second pass makes no late pair of its own · R7 the owner sentence · K1..K4 the known limits, pinned (recurring equal invoices, a re-payment after the posted day, a credit note, a second plan after a pass-2 pairing) · K5 the sentences in the plural.
 * It goes red when: late pairs are cancelled with the others (A, R1) · the room check is dropped (H2, R2, R3, R4) · the second pass keeps the lodged fact (R6) · the late branch in undoOne is removed (A) · a late condition is dropped (B..H) · allocationsOf stops taking back on the reversal's day (K) · reversalRows takes a hand allocation (P).
 * OWNS      the stored test of the late reversal.   CALLED BY scripts/guards.cjs.   CARD 14-accounting/move-in-from-xero-quickbooks
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const Assumed = require('../lib/move-in-assumed-links');
const Cash = require('../lib/books-cash-docs');
const Reverse = require('../lib/books-allocation-reverse');
const E = require('../lib/books-engines');
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ok   ' + name); };

const P = '11111111-1111-1111-1111-111111111111';
const ev = (kind, ref, day, amount, seq, extra) => Object.assign({ kind, party_id: P, ref, day, amount, seq }, extra || {});
const plan = (events) => Assumed.planAssumed(events, 'AUD');
const xero = (n) => 'movein-gl:xero:' + n;
const lodged = '2025-04-28';
const world = (receipt, reversal) => [ev('inv', xero(100), '2025-01-10', 21450, 0), ev('pay', xero(34489), '2025-02-18', 21450, 1, receipt), ev('unpay', xero(49065), '2025-02-18', 21450, 2, reversal)];

ok('A late: the link stays, one dated take-back (2026-03-11), one settled u, nothing unpaired', () => {
  const out = plan(world({ lodgedOn: lodged, posted: '2025-02-19 08:00' }, { posted: '2026-03-11 09:30' }));
  assert.deepStrictEqual(out.links.map((link) => [link.credit_ref, link.against_ref, link.amount_minor, link.date]), [[xero(34489), xero(100), 21450, '2025-02-18']]);
  assert.deepStrictEqual(out.lateReversals.map((row) => [row.credit_ref, row.amount_minor, row.date, row.receipt_day]), [[xero(34489), 21450, '2026-03-11', '2025-02-18']]);
  assert.strictEqual(out.settled.length, 1);
  assert.strictEqual(out.settled[0].rule, 'u');
  assert.strictEqual(out.unpaired.length, 0);
});
const notLate = (what, receipt, reversal) => ok(what + ': not late, the receipt is cancelled as before', () => {
  const out = plan(world(receipt, reversal));
  assert.deepStrictEqual(out.links, []);
  assert.deepStrictEqual(out.lateReversals, []);
  assert.strictEqual(out.settled.length, 1);
});
notLate('B reversal posted before the lodged day', { lodgedOn: lodged, posted: '2025-02-19' }, { posted: '2025-04-01' });
notLate('C posted ON the lodged day', { lodgedOn: lodged, posted: '2025-02-19' }, { posted: '2025-04-28 17:00' });
notLate('C2 the receipt has no posted day of its own (never assumed)', { lodgedOn: lodged }, { posted: '2026-03-11' });
notLate('D no posted day (QuickBooks, rows before b959)', { lodgedOn: lodged, posted: '2025-02-19' }, {});
notLate('E period not said lodged on one day', {}, { posted: '2026-03-11' });
notLate('F the receipt itself was posted after the lodged day', { lodgedOn: lodged, posted: '2025-06-01' }, { posted: '2026-03-11' });
ok('G QuickBooks refs (no Xero number), lodged, no posted day: not late (never read from the journal date)', () => {
  const out = plan([ev('inv', 'qb:1', '2025-01-10', 21450, 0), ev('pay', 'qb:2', '2025-02-18', 21450, 1, { lodgedOn: lodged }), ev('unpay', 'qb:3', '2025-06-01', 21450, 2)]);
  assert.deepStrictEqual(out.links, []);
  assert.deepStrictEqual(out.lateReversals, []);
  assert.strictEqual(out.settled.length, 1);
});
ok('H2 a twin receipt re-pays the invoice (back-dated, entered later): the late pair is dropped, the twin pays on its own day (no paid-twice window)', () => {
  const twin = ev('pay', xero(60000), '2025-02-18', 21450, 3);
  const out = plan(world({ lodgedOn: lodged, posted: '2025-02-19' }, { posted: '2026-03-11' }).concat([twin]));
  assert.deepStrictEqual(out.lateReversals, []);
  assert.deepStrictEqual(out.links.map((link) => [link.credit_ref, link.against_ref, link.amount_minor]), [[xero(60000), xero(100), 21450]]);
});
ok('H a shop with no facts at all reads exactly as before', () => {
  const out = plan(world({}, {}));
  assert.deepStrictEqual(out.links, []);
  assert.deepStrictEqual(out.lateReversals, []);
});
ok('I a receipt still on account (bigger than what is open) is settled, never late', () => {
  const out = plan([ev('inv', xero(100), '2025-01-10', 1000, 0), ev('pay', xero(34489), '2025-02-18', 21450, 1, { lodgedOn: lodged }), ev('unpay', xero(49065), '2025-02-18', 21450, 2, { posted: '2026-03-11' })]);
  assert.deepStrictEqual(out.lateReversals, []);
  assert.strictEqual(out.settled.length, 1);
});

/* ONE RULE WITH THE PLAN-TWICE READING (planWithoutCancelled): a reversed receipt never holds an invoice; a late pair stands only with room left in the plan without it. Made-up figures, cents. */
const late = { lodgedOn: lodged, posted: '2025-02-19' }, postedLate = { posted: '2026-03-11' };
const linksOf = (out) => out.links.map((link) => [link.credit_ref, link.against_ref, link.amount_minor, link.date]);
ok('R1 a late pair beside an in-period pair of the same contact: the late link stays (dated take-back), the in-period pair cancels and the receipt it turned away takes the freed invoice', () => {
  /* HAND: B 50.00 paid by P (journal 34100, 5 Feb); Q 50.00 (dated 6 Feb, entered later: journal 34650) met nothing open; V (journal 34600, no facts) cancels P, the only receipt written before it; A 214.50 (10 Feb) paid by R, late.
     Without P and V, Q pays B on its own day; A is still wholly open in that plan, so R's link stays and is taken back on 2026-03-11. */
  const out = plan([ev('inv', xero(101), '2025-01-12', 5000, 0), ev('pay', xero(34100), '2025-02-05', 5000, 1), ev('pay', xero(34650), '2025-02-06', 5000, 2), ev('inv', xero(100), '2025-02-10', 21450, 3),
    ev('pay', xero(34489), '2025-02-18', 21450, 4, late), ev('unpay', xero(49065), '2025-02-18', 21450, 5, postedLate), ev('unpay', xero(34600), '2025-02-20', 5000, 6)]);
  assert.deepStrictEqual(linksOf(out), [[xero(34650), xero(101), 5000, '2025-02-06'], [xero(34489), xero(100), 21450, '2025-02-18']]);
  assert.deepStrictEqual(out.lateReversals.map((row) => [row.credit_ref, row.date]), [[xero(34489), '2026-03-11']]);
  assert.deepStrictEqual([out.settled.length, out.reversed, out.lateDropped, out.unpaired.length], [2, 2, 0, 0]);
});
ok('R2 a receipt written between the late receipt and its reversal takes part of the invoice: no room, the pair is cancelled as before and counted (never paid twice in the lodged period)', () => {
  /* HAND: A 214.50; R 214.50 late; R2 100.00 the same day met nothing open; without R, R2 pays 100.00 of A and 114.50 is left, less than R's 214.50 */
  const out = plan([ev('inv', xero(100), '2025-01-10', 21450, 0), ev('pay', xero(34489), '2025-02-18', 21450, 1, late), ev('pay', xero(34490), '2025-02-18', 10000, 2), ev('unpay', xero(49065), '2025-02-18', 21450, 3, postedLate)]);
  assert.deepStrictEqual(linksOf(out), [[xero(34490), xero(100), 10000, '2025-02-18']]);
  assert.deepStrictEqual([out.lateReversals.length, out.lateDropped, out.settled.length], [0, 1, 1]);
});
const partPaid = (later) => plan([ev('inv', xero(100), '2025-01-10', 30000, 0), ev('pay', xero(34489), '2025-02-18', 10000, 1, late), ev('unpay', xero(49065), '2025-02-18', 10000, 2, postedLate), ev('pay', xero(40000), '2025-05-01', later, 3)]);
ok('R3 room is what the plan without the pair leaves: invoice 300.00, late 100.00; a later 250.00 leaves 50.00 (not late, counted); a later 200.00 leaves 100.00 (stands; 200 + 100 = 300, never above the invoice)', () => {
  const short = partPaid(25000), fits = partPaid(20000);
  assert.deepStrictEqual(linksOf(short), [[xero(40000), xero(100), 25000, '2025-05-01']]);
  assert.deepStrictEqual([short.lateReversals.length, short.lateDropped], [0, 1]);
  assert.deepStrictEqual(linksOf(fits), [[xero(40000), xero(100), 20000, '2025-05-01'], [xero(34489), xero(100), 10000, '2025-02-18']]);
  assert.deepStrictEqual([fits.lateReversals.length, fits.lateDropped], [1, 0]);
});
ok('R4 two late receipts on ONE invoice: the first stands, the second has no room left (the invoice is never counted twice)', () => {
  const out = plan(world(late, postedLate).concat([ev('pay', xero(34495), '2025-02-19', 21450, 3, { lodgedOn: lodged, posted: '2025-02-20' }), ev('unpay', xero(49070), '2025-02-19', 21450, 4, { posted: '2026-03-12' })]));
  assert.deepStrictEqual(linksOf(out), [[xero(34489), xero(100), 21450, '2025-02-18']]);
  assert.deepStrictEqual(out.lateReversals.map((row) => row.credit_ref), [xero(34489)]);
  assert.deepStrictEqual([out.lateDropped, out.settled.length], [1, 2]);
});
ok('R5 planned again over what the writes leave (settled pairs gone, the late link taken back, 200.00 of the invoice used): no link, no pair', () => {
  /* HAND: after R3 "fits" the invoice holds 300.00 - 200.00 = 100.00 open (the late 100.00 was written and taken back); the receipts and the reversal are used up */
  const again = plan([ev('inv', xero(100), '2025-01-10', 10000, 0)]);
  assert.deepStrictEqual([again.links.length, again.settled.length, again.lateReversals.length], [0, 0, 0]);
});
ok('R6 the second pass never makes a late pair of its own: a reversal that only pairs once a cancelled receipt is out of the plan reads as it does with no lodged fact said', () => {
  /* INV 100.00; receipt 200 paid it and was cancelled by 250; receipt 300 (lodged facts) met nothing open; reversal 500, 253 days later and posted after the lodged day, pairs no on-account receipt that far back */
  const events = (facts, posted) => [ev('inv', xero(100), '2025-01-10', 10000, 0), ev('pay', xero(200), '2025-01-15', 10000, 1), ev('pay', xero(300), '2025-01-20', 10000, 2, facts), ev('unpay', xero(250), '2025-01-25', 10000, 3), ev('unpay', xero(500), '2025-09-30', 10000, 4, posted)];
  const said = plan(events({ lodgedOn: lodged, posted: '2025-01-21' }, postedLate)), unsaid = plan(events({}, {}));
  assert.deepStrictEqual([linksOf(said), said.lateReversals, said.lateDropped], [[], [], 0]);
  assert.deepStrictEqual([linksOf(said), said.settled, said.unpaired, said.onAccount], [linksOf(unsaid), unsaid.settled, unsaid.unpaired, unsaid.onAccount]);
});
ok('R7 the owner is told of a late pair that could not stand; nothing is said when there is none', () => {
  assert.strictEqual(Assumed.lateDroppedNoteOf({ lateDropped: 0 }), null);
  assert.ok(/^1 receipt was reversed after its tax period was lodged, but the invoice it paid is no longer open for it/.test(Assumed.lateDroppedNoteOf(partPaid(25000))));
  assert.ok(/^1 receipt was reversed after its tax period was lodged: it stays counted/.test(Assumed.lateNoteOf(partPaid(20000))));
});

/* KNOWN LIMITS, pinned so a change to any of them is seen (planWithoutCancelled limits b and e): in each the late pair does NOT stand, or stands only on a second plan, and a lodged period's figure moves. Made-up figures: every amount 100.00. */
const lateWorld = (more) => plan([ev('inv', xero(100), '2025-01-10', 10000, 0), ev('pay', xero(300), '2025-01-15', 10000, 1, { lodgedOn: lodged, posted: '2025-01-16' }), ev('unpay', xero(500), '2025-01-15', 10000, 2, postedLate)].concat(more));
ok('K1 known limit: equal recurring invoices. The later equal receipt takes the OLDEST equal invoice, which is the late pair\'s, so the pair is cancelled and counted', () => {
  const out = lateWorld([ev('inv', xero(110), '2025-02-10', 10000, 3), ev('pay', xero(400), '2025-02-15', 10000, 4)]);
  assert.deepStrictEqual(linksOf(out), [[xero(400), xero(100), 10000, '2025-02-15']]);
  assert.deepStrictEqual([out.lateReversals.length, out.lateDropped], [0, 1]);
});
ok('K2 known limit: a real re-payment dated AFTER the posted day (2026-04-01) also cancels the pair, though no day would hold the invoice paid twice (room is read at the end of the plan)', () => {
  const out = lateWorld([ev('pay', xero(1000), '2026-04-01', 10000, 3)]);
  assert.deepStrictEqual(linksOf(out), [[xero(1000), xero(100), 10000, '2026-04-01']]);
  assert.deepStrictEqual([out.lateReversals.length, out.lateDropped], [0, 1]);
});
ok('K3 known limit: a credit note takes the room (no other receipt at all): the pair is cancelled and counted, and the owner sentence names no cause', () => {
  const out = lateWorld([ev('cn', xero(600), '2025-03-01', 10000, 3)]);
  assert.deepStrictEqual([linksOf(out), out.lateReversals.length, out.lateDropped], [[], 0, 1]);
  assert.ok(!/another receipt/.test(Assumed.lateDroppedNoteOf(out)));
});
ok('K4 known limit (e): the R6 world planned AGAIN over what its writes leave (pair 200/250 gone; receipt 300 and reversal 500 were written nowhere) now pairs them, late: a link on 2025-01-20 and a take-back on 2026-03-11 that the first plan did not write', () => {
  const out = plan([ev('inv', xero(100), '2025-01-10', 10000, 0), ev('pay', xero(300), '2025-01-20', 10000, 2, { lodgedOn: lodged, posted: '2025-01-21' }), ev('unpay', xero(500), '2025-09-30', 10000, 4, postedLate)]);
  assert.deepStrictEqual(linksOf(out), [[xero(300), xero(100), 10000, '2025-01-20']]);
  assert.deepStrictEqual([out.lateReversals.map((row) => row.date), out.settled.length], [['2026-03-11'], 1]);
});
ok('K5 the two owner sentences agree in number: one receipt "its ... it", two receipts "their ... they"', () => {
  assert.ok(/^2 receipts were reversed after their tax period was lodged: they stay counted/.test(Assumed.lateNoteOf({ lateReversals: [1, 2] })));
  assert.ok(/^2 receipts were reversed after their tax period was lodged, but the invoices they paid are no longer open for them/.test(Assumed.lateDroppedNoteOf({ lateDropped: 2 })));
  assert.ok(/This period is lodged; ask your adviser\.$/.test(Assumed.lateDroppedNoteOf({ lateDropped: 1 })));
});

/* READER: the real AU pack on the stored shape */
const au = E.packs().packFor('AU');
const lines = [{ role: 'sales', dr_minor: 0, cr_minor: 19500 }, { role: 'gst_collected', dr_minor: 0, cr_minor: 1950 }, { role: 'debtors', dr_minor: 21450, cr_minor: 0 }];
const doc = { ref: 'INV', kind: 'sale', date: '2025-01-10', gross_minor: 21450, lines, posted: lines.slice(0, 2) };
const timeline = [{ from: '1900-01-01', basis: 'cash' }];
const readOf = (rows, start, end) => {
  const held = doc.date >= start && doc.date <= end ? lines.slice(0, 2) : [];
  const read = au.returns.basis.read(held, { start, end, timeline, documents: [Object.assign({}, doc, { posted: held })], allocations: Cash.allocationsOf(rows) });
  assert.strictEqual(read.ok, true);
  return read.rows;
};
const sumOf = (rows, role) => rows.filter((row) => row.role === role).reduce((total, row) => total + row.cr_minor - row.dr_minor, 0);
const lateRow = [{ doc: 'INV', day: '2025-02-18', amount_minor: 21450, currency: 'AUD', reversed: true, late_day: '2026-03-11' }];

ok('J the lodged quarter Jan-Mar 2025 is unchanged: GST 19.50, sales 195.00 (G1 214.50)', () => {
  const rows = readOf(lateRow, '2025-01-01', '2025-03-31');
  assert.strictEqual(sumOf(rows, 'gst_collected'), 1950);
  assert.strictEqual(sumOf(rows, 'sales'), 19500);
});
ok('K the quarter that holds the posted day, Jan-Mar 2026: GST -19.50, sales -195.00 (G1 -214.50)', () => {
  const rows = readOf(lateRow, '2026-01-01', '2026-03-31');
  assert.strictEqual(sumOf(rows, 'gst_collected'), -1950);
  assert.strictEqual(sumOf(rows, 'sales'), -19500);
});
ok('L a quarter between, Oct-Dec 2025: nothing', () => {
  assert.deepStrictEqual(readOf(lateRow, '2025-10-01', '2025-12-31'), []);
});
const waitingOf = (rows, start, end) => au.returns.basis.attribute({ period: { start, end }, timeline, documents: [doc], allocations: Cash.allocationsOf(rows) }).waiting.map((one) => one.code);
ok('M an ordinary reversed allocation (no late day) still HOLDS the document (R9, reversed) in both quarters; the late pair is held in neither', () => {
  const plain = [{ doc: 'INV', day: '2025-02-18', amount_minor: 21450, currency: 'AUD', reversed: true, late_day: null }];
  assert.deepStrictEqual(waitingOf(plain, '2025-01-01', '2025-03-31'), ['reversed']);
  assert.deepStrictEqual(waitingOf(plain, '2026-01-01', '2026-03-31'), ['reversed']);
  assert.deepStrictEqual(waitingOf(lateRow, '2025-01-01', '2025-03-31'), []);
  assert.deepStrictEqual(waitingOf(lateRow, '2026-01-01', '2026-03-31'), []);
});
ok('N allocationsOf: a late row is two (own day +, posted day -, neither reversed); a plain row is one', () => {
  assert.deepStrictEqual(Cash.allocationsOf(lateRow), [{ doc: 'INV', on: '2025-02-18', amount_minor: 21450, currency: 'AUD', reversed: false }, { doc: 'INV', on: '2026-03-11', amount_minor: -21450, currency: 'AUD', reversed: false }]);
  assert.strictEqual(Cash.allocationsOf([{ doc: 'INV', day: '2025-02-18', amount_minor: 5, currency: 'AUD', reversed: false, late_day: null }]).length, 1);
});

/* STORE: the engine's own sums over the dated reversal rows */
const base = (extra) => Object.assign({ party: P, side: 'receivable', currency: 'AUD' }, extra);
const items = [
  base({ item_id: 1, ref_kind: 'bill', kind: 'sale', ref: 'INV', against_ref: 'INV', amount_minor: 21450 }),
  base({ item_id: 2, ref_kind: 'on_account', kind: 'payment', ref: 'R', against_ref: 'R', amount_minor: -21450 }),
  base({ item_id: 3, ref_kind: 'allocation', ref: 'R', against_ref: 'INV', amount_minor: -21450, note: 'assumed:a' }),
  base({ item_id: 4, ref_kind: 'allocation', ref: 'R', against_ref: 'R', amount_minor: 21450, note: 'assumed:a' })
];
ok('O the dated reversal rows pass outstanding(): the invoice reopens (21450), the receipt is back on account (-21450); never taken back twice', () => {
  const rows = Reverse.reversalRows(items, 'R', '2026-03-11');
  assert.deepStrictEqual(rows.map((row) => [row.against_ref, row.amount_minor, row.reverses, row.reverses_kind, row.date]), [['INV', 21450, 3, 'allocation', '2026-03-11'], ['R', -21450, 4, 'allocation', '2026-03-11']]);
  const held = E.receivables().outstanding(items.concat(rows));
  assert.strictEqual(held.by_ref.INV.outstanding_minor, 21450);
  assert.strictEqual(held.by_ref.R.outstanding_minor, -21450);
  const stored = rows.map((row, at) => Object.assign({}, row, { item_id: 10 + at }));
  assert.deepStrictEqual(Reverse.reversalRows(items.concat(stored), 'R', '2026-03-12'), []);
});
ok('P a hand allocation (no assumed: stamp) is never taken back', () => {
  assert.deepStrictEqual(Reverse.reversalRows(items.map((row) => Object.assign({}, row, { note: null })), 'R', '2026-03-11'), []);
});
ok('Q a "negative" allocation (+ against the bill) is refused by outstanding(): no row of that shape is ever written', () => {
  const wrong = items.slice(0, 2).concat([base({ item_id: 5, ref_kind: 'allocation', ref: 'R', against_ref: 'INV', amount_minor: 21450 }), base({ item_id: 6, ref_kind: 'allocation', ref: 'R', against_ref: 'R', amount_minor: -21450 })]);
  assert.throws(() => E.receivables().outstanding(wrong), /wrong sign/);
});
console.log('move-in-late-reversal-1222: ' + pass + ' checks ok');
