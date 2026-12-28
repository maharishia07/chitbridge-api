'use strict';
/**
 * tests/bank-log-detail.realstack.cjs - the bank on one screen: GET /bank/log?detail=1 says what became of each statement line the books hold.
 * REQUIREMENT PM bank one screen, lines 2 and 3: the lists and their counts come from the books, not from the page's own memory.
 * HAND      AU, GST, accrual. Line 1: a power cost with GST and no invoice asked (the GST waits). Line 2: a journal of 220.00 to power. Line 3: 50.00 parked in Suspense.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-log-detail.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('bld', 9);

H.run(async () => {
  const M = await H.shopOf('m'), C = M.acct;
  await H.event(M, { kind: 'expense', class: 'electricity', amount_minor: 100000, input_tax_minor: 10000, tax_invoice: 'not_asked', date: '2026-09-05', paid_from: C.cheque, client_ref: H.ref(1) });
  await H.post(M, 'journal', '/entries', { narration: 'Power', date: '2026-09-06', client_ref: H.ref(2), lines: [{ code: C.power, dr_minor: 22000 }, { code: C.cheque, cr_minor: 22000 }] });
  await H.post(M, 'park', '/entries', { narration: 'Not known', date: '2026-09-07', client_ref: H.ref(3), lines: [{ code: C.suspense, dr_minor: 5000 }, { code: C.cheque, cr_minor: 5000 }] });
  const route = '/bank/log?account=' + C.cheque + '&from=2026-09-01&to=2026-09-30';
  const plain = await H.get(M, route);
  H.ok('without detail the posted rows are as they were', plain.posted.length === 3 && plain.posted.every((row) => row.entry_id === undefined), plain.posted);
  const rows = (await H.get(M, route + '&detail=1')).posted;
  const of = (n) => rows.find((row) => row.ref === H.ref(n)) || { ledgers: [] };
  H.is('three lines, all by hand', [rows.length, rows.every((row) => row.by === 'hand' && row.rule_id === null && !!row.entry_id)], [3, true]);
  H.is('the journal says its ledger and figure', of(2).ledgers.map((l) => [l.code, l.dr_minor, l.cr_minor]), [[C.power, 22000, 0]]);
  H.ok('the cost names the power ledger', of(1).ledgers.some((l) => l.code === C.power), of(1));
  H.is('only the cost with no invoice waits for proof', [of(1).proof_waits, of(2).proof_waits, of(3).proof_waits], [true, false, false]);
  H.is('only the parked line is open in Suspense', [of(1).suspense_open, of(2).suspense_open, of(3).suspense_open], [false, false, true]);
  await H.post(M, 'reverse', '/entries/' + of(2).entry_id + '/reverse', { reason: 'wrong', client_ref: H.ref(9) });
  H.is('an undone line leaves the answer', (await H.get(M, route + '&detail=1')).posted.length, 2);
});
