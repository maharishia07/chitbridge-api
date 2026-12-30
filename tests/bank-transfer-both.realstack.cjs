'use strict';
/* HAND, written before any run (W13). 500.00 leaves the cheque account and arrives in savings; BOTH statements are read. Cheque opens 10,000.00, savings 0.00. In EITHER order:
 *   the first line is answered as the move      one entry
 *   the other side answered as a move again     409 BANK_TRANSFER_STANDS, nothing posted
 *   the other side answered as money in or out  409 BANK_TRANSFER_STANDS, nothing posted
 *   "same transfer"                             no new entry
 *   at the end                                  cheque 9,500.00, savings 500.00, the day book holds the opening and ONE move, both months sign */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('both', 12);

async function order(tag, firstSide) {
  const M = await H.shopOf(tag), C = M.acct;
  const otherSide = firstSide === 'cheque' ? 'savings' : 'cheque';
  const move = (n, side, extra) => Object.assign({ kind: 'contra', date: '2026-09-15', from: C.cheque, to: C.savings, amount_minor: 50000, narration: side + ' line', client_ref: H.ref(n), line_account: C[side] }, extra || {});
  const press = (body) => H.call(M.own, 'POST', '/api/books/events', body);
  const first = await H.event(M, move(1, firstSide));
  const again = await press(move(2, otherSide));
  H.is(tag + ': the other side as a move again is asked, not posted', [again.status, again.body.code], [409, 'BANK_TRANSFER_STANDS']);
  const asMoney = otherSide === 'savings'
    ? { kind: 'other_income', class: 'interest_received', date: '2026-09-15', amount_minor: 50000, into: C.savings, narration: 'savings line as income', client_ref: H.ref(2) }
    : { kind: 'expense', class: 'rent', date: '2026-09-15', amount_minor: 50000, paid_from: 'bank', narration: 'cheque line as rent', client_ref: H.ref(2) };
  const wrong = await press(asMoney);
  H.is(tag + ': the other side as money in or out is asked, not posted', [wrong.status, wrong.body.code], [409, 'BANK_TRANSFER_STANDS']);
  const same = await press(move(2, otherSide, { same_entry: first.entry_id }));
  H.is(tag + ': same transfer posts nothing', [same.status < 300, same.body.duplicate, same.body.entry_no], [true, true, first.entry_no]);
  const tb = await H.trial(M, '2026-09-30');
  H.is(tag + ': cheque and savings', [H.netOf(tb, C.cheque), H.netOf(tb, C.savings)], [950000, 50000]);
  H.is(tag + ': the opening and one move', (await H.get(M, '/daybook?from=2026-09-01&to=2026-09-30')).count, 2);
  const cheque = await H.keep(M, C.cheque, '2026-09-01', '2026-09-30', 950000, 0), savings = await H.keep(M, C.savings, '2026-09-01', '2026-09-30', 50000, 0);
  H.is(tag + ': both months sign', [(await H.sign(M, cheque, 1000000, 950000, 950000)).status, (await H.sign(M, savings, 0, 50000, 50000)).status], [201, 201]);
}

H.run(async () => {
  await order('out', 'cheque');
  await order('in', 'savings');
});
