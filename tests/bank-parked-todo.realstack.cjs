'use strict';
/* HAND, written before any run. A line put in Suspense is answered for the bank; Suspense follows it itself (the owner, 28 Dec).
 *   nothing parked                              no row
 *   line 4 parked                               a Suspense row, 1; no bank row
 *   line 4 cleared to bank charges              no row
 *   line 5 parked, then the park reversed       a row, then no row
 *   money typed into Suspense by hand           refused 422, no row
 *   a statement counted 3 open, then 1 parked   two rows: its lines not counted yet (the account moved after the count), 1 in Suspense
 *   counted again                               two rows: 3 bank lines, 1 in Suspense
 * Second shop: 88.00 parked on 20 Nov; November (10,000.00 to 9,912.00) is signed. Cleared on 5 Dec: Repairs 80.00, GST paid 8.00.
 *   cheque 9,912.00 unchanged, Suspense 0.00, Repairs 80.00, 1B 8.00 in Oct to Dec, November still signed, no row
 *   a parked amount cleared to another of its own bank accounts is refused with the way to do it
 * Third shop: 50.00 parked on 12 Oct and 30.00 on 20 Oct; October (10,000.00 to 9,920.00) is signed, difference 0.00; the answer carries the Suspense caveat for 2 items, 50.00 and 30.00; Suspense shows 80.00 */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('park', 18);

async function rows(M) {
  const list = await H.toDo(M);
  return list.filter((one) => one.kind === 'bank_lines' || one.kind === 'suspense').map((one) => [one.kind, one.count, one.words]);
}
const ONE = ['suspense', 1, '1 item is in Suspense, A$22.00. Say what it is.'];
const park = (M, n, date, cents) => H.event(M, { kind: 'contra', date, from: 'bank', to: M.acct.suspense, amount_minor: cents, narration: 'parked ' + n, client_ref: H.ref(n) });
const clear = (M, item, ref, date, lines) => H.call(M.own, 'POST', '/api/books/entries', { clears_suspense: item.entry_no, client_ref: ref + '-' + H.RUN, date, narration: 'said what it is', lines });

H.run(async () => {
  const M = await H.shopOf('m'), C = M.acct;
  H.is('nothing parked: no row', await rows(M), []);
  const four = await park(M, 4, '2026-09-22', 2200);
  H.is('parked: a Suspense row, no bank row', await rows(M), [ONE]);
  await clear(M, four, 'clear', '2026-09-30', [{ code: C.fees, dr_minor: 2200 }, { code: C.suspense, cr_minor: 2200 }]);
  H.is('answered by a clearing journal: the row goes', await rows(M), []);
  const five = await park(M, 5, '2026-09-23', 2200);
  H.is('parked again: one row', await rows(M), [ONE]);
  await H.post(M, 'undo the park', '/entries/' + five.entry_id + '/reverse', { reason: 'wrong line', date: '2026-09-23' });
  H.is('the park reversed: the row goes', await rows(M), []);
  const byHand = await H.call(M.own, 'POST', '/api/books/entries', { narration: 'by hand into suspense', date: '2026-09-24', client_ref: 'hand-' + H.RUN, lines: [{ code: C.suspense, dr_minor: 500 }, { code: C.cheque, cr_minor: 500 }] });
  H.is('Suspense is never typed by hand, and still no row', [byHand.status, await rows(M)], [422, []]);
  const september = await H.keep(M, C.cheque, '2026-09-01', '2026-09-30', 1000000, 3);
  await park(M, 6, '2026-09-25', 2200);
  H.is('open lines and a parked one: two rows', await rows(M), [['bank_lines', 1, '1 statement has lines not counted yet. Open Bank and read it.'], ONE]);
  await H.count(M, september, 3);
  H.is('counted again: the number is back', await rows(M), [['bank_lines', 3, '3 bank lines are still to answer. Open Bank and answer them.'], ONE]);

  const N = await H.shopOf('n'), D = N.acct;
  const chart = await H.get(N, '/accounts');
  const byRole = (role) => ((chart.accounts || chart.rows || chart).find((a) => !a.is_group && a.role === role) || {}).code;
  const repairs = byRole('repairs') || '6060', gstPaid = byRole('gst_paid');
  const item = await park(N, 7, '2026-11-20', 8800);
  const november = await H.keep(N, D.cheque, '2026-11-01', '2026-11-30', 991200, 0);
  H.is('November is signed with one line in Suspense', (await H.sign(N, november, 1000000, 991200, 991200)).status, 201);
  const said = await clear(N, item, 'repairs', '2026-12-05', [{ code: repairs, dr_minor: 8000 }, { code: gstPaid, dr_minor: 800 }, { code: D.suspense, cr_minor: 8800 }]);
  H.is('the clearing entry is posted in December', said.status, 200);
  const tb = await H.trial(N, '2026-12-31');
  H.is('the bank is unchanged and Suspense is nil', [H.netOf(tb, D.cheque), H.netOf(tb, D.suspense)], [991200, 0]);
  const bas = await H.get(N, '/returns?frequency=quarterly&on=2026-12-05&simpler=0');
  const box = (bas.boxes || []).find((x) => x.code === '1B') || {};
  H.is('the cost is in the open period, its GST waits for the tax invoice', [H.netOf(tb, repairs), box.tax_minor || box.amount_minor || 0, (bas.credit_waiting || {}).tax_minor], [8000, 0, 800]);
  const log = await H.get(N, '/bank/log?account=' + D.cheque);
  H.is('November stays signed', (log.statements || []).map((s) => String(s.period_to).slice(0, 10)), ['2026-11-30']);
  H.is('no Suspense row', await rows(N), []);

  const other = await park(N, 8, '2026-12-06', 5000);
  const own = await clear(N, other, 'own', '2026-12-07', [{ code: D.savings, dr_minor: 5000 }, { code: D.suspense, cr_minor: 5000 }]);
  H.is('to its own bank account: refused with the way to do it', [own.status, /move between your own accounts/.test(String(own.body && own.body.error))], [422, true]);

  const P = await H.shopOf('p'), E = P.acct;
  await park(P, 9, '2026-10-12', 5000);
  await park(P, 10, '2026-10-20', 3000);
  const october = await H.keep(P, E.cheque, '2026-10-01', '2026-10-31', 992000, 0);
  const signed = await H.sign(P, october, 1000000, 992000, 992000), caveat = signed.body.suspense_caveat || {};
  H.is('October is signed with two lines in Suspense, difference nil', [signed.status, signed.body.statement && signed.body.statement.difference_minor], [201, 0]);
  H.is('the sign-off says what sits in Suspense', [caveat.count, (caveat.items || []).map((i) => i.amount_minor)], [2, [5000, 3000]]);
  H.is('Suspense still shows 80.00', H.netOf(await H.trial(P, '2026-10-31'), E.suspense), 8000);
});
