'use strict';
/* HAND, written before any run. A PARKED statement line (22.00 into Suspense) is still to answer, so the To do says it in the ONE bank-lines row (AU7, W7).
 *   nothing parked, no file                  no row
 *   line 4 parked                            ONE row, 1, "1 bank line is parked in Suspense."
 *   line 4 cleared to bank charges           no row
 *   line 5 parked, then the park reversed    ONE row, then no row
 *   money typed into Suspense by hand        refused 422 by the server, no row
 *   a statement with 3 open lines + 1 parked ONE row, 4, both sentences */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('park', 7);

/** the bank-lines rows of the To do as [count, words]; any other row that speaks of a parked line is counted too, so there is never a second one */
async function row(M) {
  const rows = await H.toDo(M);
  return rows.filter((one) => one.kind === 'bank_lines' || /parked/i.test(one.words)).map((one) => [one.count, one.words]);
}
const PARKED = '1 bank line is parked in Suspense. Open Bank and answer them.';

H.run(async () => {
  const M = await H.shopOf('m'), C = M.acct;
  const park = (n, date) => H.event(M, { kind: 'contra', date, from: 'bank', to: C.suspense, amount_minor: 2200, narration: 'parked ' + n, client_ref: H.ref(n) });
  H.is('nothing parked: no row', await row(M), []);

  const four = await park(4, '2026-09-22');
  H.is('parked: one row', await row(M), [[1, PARKED]]);
  await H.post(M, 'clear', '/entries', { clears_suspense: four.entry_no, client_ref: 'clear-' + H.RUN, date: '2026-09-30', narration: 'it was a fee', lines: [{ code: C.fees, dr_minor: 2200 }, { code: C.suspense, cr_minor: 2200 }] });
  H.is('answered by a clearing journal: the row goes', await row(M), []);

  const five = await park(5, '2026-09-23');
  H.is('parked again: one row', await row(M), [[1, PARKED]]);
  await H.post(M, 'undo the park', '/entries/' + five.entry_id + '/reverse', { reason: 'wrong line', date: '2026-09-23' });
  H.is('the park reversed: the row goes', await row(M), []);

  const byHand = await H.call(M.own, 'POST', '/api/books/entries', { narration: 'by hand into suspense', date: '2026-09-24', client_ref: 'hand-' + H.RUN, lines: [{ code: C.suspense, dr_minor: 500 }, { code: C.cheque, cr_minor: 500 }] });
  H.is('Suspense is never typed by hand (so every item has its line), and still no row', [byHand.status, await row(M)], [422, []]);

  await H.keep(M, C.cheque, '2026-09-01', '2026-09-30', 1000000, 3);
  await park(6, '2026-09-25');
  H.is('open lines and a parked one: one row holds both', await row(M), [[4, '3 bank lines are still to answer. 1 bank line is parked in Suspense. Open Bank and answer them.']]);
});
