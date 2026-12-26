// @guard
/**
 * overdue-one-figure-identity.test.cjs - the OVERDUE figure has ONE meaning on Dues (billBands / dues ageing) and on the cash position (books-cashflow.datedSide).
 * Fixture (hand-computed, as at 2026-12-04): party A has 30 credit days, party B none; bills either side of the due-day boundary; a promise (A), a dispute (B), a cheque in hand (A).
 * IDENTITY: dues overdue = cash-position overdue (counted by promise + not counted) + the documented exclusions (disputed overdue, overdue covered by a cheque in hand).
 *           overdue.unpromised (uncounted.overdue_minor) = dues overdue - promised - disputed - cheque cover.
 * SHAPE A "as the books writer stores it": every bill carries its own due_date (receivables.itemsOfBill always sets one) -> the two readers agree.
 * SHAPE B "a bill row with NO stored due_date" (legacy / hand-made row) on a party WITH credit days: BOTH readers date it date + credit days (cashflow was dueOf(bill, null) = the bill date: fixed, one credit-days reader passed in).
 *   Also: a held (disputed) bill, a payable twin with the supplier's days, a bill with a stored due date (unchanged), and the refusals (no reader = refused).
 * Offline, the real engines. Run: node tests/overdue-one-figure-identity.test.cjs   (on a SIT box: toolset/sit-api-tests.sh)
 * CARD      16-finance/cash-position-and-cash-flow
 */
'use strict';
const path = require('path');
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }
const X = H.load({});
const E = require(path.join(H.API, 'lib', 'books-engines')), CF = require(path.join(H.API, 'lib', 'books-cashflow')), Bands = require(path.join(H.API, 'lib', 'books-bill-bands'));
const A = 'party-A', B = 'party-B', ASOF = '2026-12-04';
const creditDaysOf = (p) => (p === A ? 30 : null);
const bill = (ref, party, date, due, minor) => E.itemOf({ item_id: 'i-' + ref, party_id: party, side: 'receivable', ref_kind: 'bill', ref, against_ref: ref, amount_minor: minor, currency: 'INR', doc_date: date, due_date: due });
const dispute = (ref, party) => E.itemOf({ item_id: 'd-' + ref, party_id: party, side: 'receivable', ref_kind: 'status', ref, against_ref: ref, amount_minor: 0, currency: 'INR', doc_date: '2026-11-01', due_date: null, status: 'disputed' });

/** both readers on one item set */
function both(items, cheques, promises) {
  const dues = E.dues(items, ASOF, 'receivable', { creditDaysOf, pack: X.B.packOf({ country: 'IN', functional_currency: 'INR' }) });
  const docs = Object.keys(dues.open.by_ref).map((r) => dues.open.by_ref[r]).filter((d) => d.outstanding_minor > 0);
  const bands = Bands.billBands(docs, ASOF, creditDaysOf, 'receivable');
  const sum = (list) => list.reduce((s, d) => s + d.outstanding_minor, 0);
  const side = CF.datedSide('in', items, cheques || [], promises || [], { currency: 'INR', asOf: ASOF, creditDaysOf });
  return {
    duesOverdue: sum(docs.filter((d) => bands[d.ref] && bands[d.ref].overdue)),
    duesOverdueDisputed: sum(docs.filter((d) => bands[d.ref] && bands[d.ref].overdue && d.disputed)),
    cashPromised: side.dated.filter((d) => d.overdue && d.promised).reduce((s, d) => s + d.amount_minor, 0),
    cashUnpromised: side.uncounted.overdue_minor,
    cashDisputed: side.uncounted.disputed_minor,
    bands
  };
}

/* SHAPE A: the writer stored a due date on every bill. A: 30 days; B: none (due = bill date). */
const A_ITEMS = [
  bill('A1', A, '2026-10-20', '2026-11-19', 100000), /* overdue, promised */
  bill('A2', A, '2026-11-04', '2026-12-04', 20000),  /* due TODAY: not overdue (strictly past) */
  bill('A3', A, '2026-11-03', '2026-12-03', 30000),  /* due yesterday: overdue, covered by the cheque in hand */
  bill('B1', B, '2026-12-03', '2026-12-03', 40000),  /* no terms, due on receipt yesterday: overdue, DISPUTED */
  dispute('B1', B),
  bill('B2', B, '2026-12-04', '2026-12-04', 50000),  /* due today: not overdue */
  bill('B3', B, '2026-11-01', '2026-11-01', 70000)   /* no terms, long overdue, nothing said: unpromised */
];
const cheque = [{ payment_id: 'chq1', party_id: A, direction: 'in', amount_minor: 30000, cheque_no: '1', cheque_date: '2026-12-10', status: 'received' }];
const promise = [{ party_id: A, due_day: '2026-12-08', amount_minor: 100000 }]; /* a promise is a day AND an amount (FIN-251) */
const a = both(A_ITEMS, cheque, promise);
const chequeCover = 30000;
ok('A: dues overdue = A1 + A3 + B1 + B3 = 240000 (hand: 100000+30000+40000+70000)', a.duesOverdue === 240000, String(a.duesOverdue));
ok('A: B1 is the disputed overdue (40000) on both readers', a.duesOverdueDisputed === 40000 && a.cashDisputed === 40000, a.duesOverdueDisputed + ' / ' + a.cashDisputed);
ok('A: promised overdue = A1 100000', a.cashPromised === 100000, String(a.cashPromised));
ok('A: IDENTITY dues overdue = promised + unpromised + disputed + cheque cover', a.duesOverdue === a.cashPromised + a.cashUnpromised + a.cashDisputed + chequeCover, JSON.stringify(a));
ok('A: unpromised = dues overdue - promised - disputed - cheque cover = 70000', a.cashUnpromised === a.duesOverdue - a.cashPromised - a.cashDisputed - chequeCover && a.cashUnpromised === 70000, String(a.cashUnpromised));

/* the boundary, both directions: due today is not overdue on either reader; due yesterday is overdue on both */
const edge = both([bill('E0', A, '2026-11-04', '2026-12-04', 1000), bill('E1', A, '2026-11-03', '2026-12-03', 2000)], [], []);
ok('A: boundary - due today not overdue, due yesterday overdue, on both readers', edge.duesOverdue === 2000 && edge.cashUnpromised === 2000, JSON.stringify([edge.duesOverdue, edge.cashUnpromised]));

/* SHAPE B: no stored due_date; party A has 30 credit days (N1: 4 Nov + 30 = 4 Dec = today; N2: 1 Oct + 30 = 31 Oct; N3: party B, no terms) */
const b = both([bill('N1', A, '2026-11-04', null, 20000), bill('N2', A, '2026-10-01', null, 10000), bill('N3', B, '2026-11-01', null, 5000)], [], []);
ok('B: dues does NOT call N1 overdue (date + 30 credit days = today)', !b.bands.N1.overdue);
ok('B: dues overdue = N2 + N3 = 15000', b.duesOverdue === 15000, String(b.duesOverdue));
ok('B: IDENTITY cashflow overdue = dues overdue = 15000 (was 35000: dated by the bill date)', b.cashUnpromised === 15000 && b.cashUnpromised === b.duesOverdue, String(b.cashUnpromised));
/* the reverse direction: a bill WITH a stored due date is unchanged by the credit days (stored wins on both readers) */
const st = both([bill('S1', A, '2026-10-01', '2026-10-05', 7000)], [], []);
ok('B: a stored due date (5 Oct) beats the 30 credit days on both readers', st.duesOverdue === 7000 && st.cashUnpromised === 7000, JSON.stringify([st.duesOverdue, st.cashUnpromised]));
/* a held (disputed) bill is dated by the same reader: 1 Oct + 30 = 31 Oct */
const heldSide = CF.datedSide('in', [bill('H1', A, '2026-10-01', null, 9000), dispute('H1', A)], [], [], { currency: 'INR', asOf: ASOF, creditDaysOf });
ok('B: a held bill is dated date + credit days (2026-10-31), not its bill date', heldSide.uncounted.disputed_bills.length === 1 && heldSide.uncounted.disputed_bills[0].due_date === '2026-10-31', JSON.stringify(heldSide.uncounted.disputed_bills));
/* the payable twin: supplier with 30 days, bill 10 Nov, no stored due date -> due 10 Dec: not overdue, expected on 10 Dec (was: overdue, expected today) */
const payDays = (p) => (p === 'sup-1' ? 30 : null);
const pay = CF.datedSide('out', [E.itemOf({ item_id: 'p1', party_id: 'sup-1', side: 'payable', ref_kind: 'bill', ref: 'P1', against_ref: 'P1', amount_minor: 8000, currency: 'INR', doc_date: '2026-11-10', due_date: null })], [], [], { currency: 'INR', asOf: ASOF, creditDaysOf: payDays });
ok('B: payable twin - due 2026-12-10, not overdue, expected 2026-12-10', pay.dated.length === 1 && pay.dated[0].due_date === '2026-12-10' && pay.dated[0].overdue === false && pay.dated[0].date === '2026-12-10', JSON.stringify(pay.dated));
/* refusals: no reader, no answer (the silent fallback to no days is how the readers drifted) */
const refuses = (fn) => { try { fn(); return false; } catch (err) { return /creditDaysOf/.test(err.message); } };
ok('REFUSED: datedSide without a credit-days reader', refuses(() => CF.datedSide('in', [], [], [], { currency: 'INR', asOf: ASOF })));
ok('REFUSED: project without the reader pair', refuses(() => CF.project({ asOf: ASOF, days: 7, currency: 'INR', opening: [], receivable_items: [], payable_items: [], cheques: [], promises: [], gst: null, names: new Map() })));
ok('REFUSED: Payables heldOf without the suppliers reader', refuses(() => require(path.join(H.API, 'lib', 'books-payables')).heldOf({ asOf: ASOF, currency: 'INR', payable_items: [], cheques: [] })));


