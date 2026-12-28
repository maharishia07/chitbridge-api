'use strict';
/* HAND, written before any run. A customer receipt of 1,100.00 from one bank line.
 *   Pressed twice: one payment, the second answers duplicate. Two at once: one payment.
 *   Undone, then the SAME line answered again:  with b990 (books_payment.client_gen) a second payment is recorded (2 rows, 1 live) and its own double press is a duplicate;
 *                                               without b990 it is refused 409 EVENT_REF_REUSED in words and nothing is added (1 row), as before.
 * The same case runs on both database shapes. */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('payg', 6);

H.run(async () => {
  const M = await H.business('m'), C = await H.business('c');
  await H.withEntity(M.id, (h) => require('../lib/country-setup.js').save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  await H.post(M, 'books on', '/enable', { start_date: '2026-07-01' });
  await H.withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', 'Customer C', 'manual')", [M.id, C.id]));
  const newShape = (await H.withEntity(M.id, (h) => h.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'books_payment' AND column_name = 'client_gen'"))).rows.length === 1;
  console.log('  SEE  b990 applied: ' + newShape);
  const press = (ref) => H.call(M.own, 'POST', '/api/books/payments', { party_id: C.id, direction: 'in', amount_minor: 110000, mode: 'bank', received_at: '2026-09-20', client_ref: ref, allocate: 'none' });
  const rows = async () => (await H.withEntity(M.id, (h) => h.query("SELECT p.payment_id, EXISTS (SELECT 1 FROM journal_entry o JOIN journal_entry b ON b.reverses_entry_id = o.entry_id WHERE o.entity_id = p.entity_id AND o.source_ref = 'pay:' || p.payment_id::text) AS back FROM books_payment p WHERE p.entity_id = $1", [M.id]))).rows;
  const count = async () => { const all = await rows(); return [all.length, all.filter((row) => !row.back).length]; };

  const ref = 'bank:0123456789abcdef01234567-1';
  const first = await press(ref), twice = await press(ref);
  H.is('pressed twice: one payment, the second is a duplicate', [first.status, twice.status, !!(twice.body.payment && twice.body.payment.duplicate), await count()], [200, 200, true, [1, 1]]);

  const other = 'bank:0123456789abcdef01234567-2';
  const both = await Promise.all([press(other), press(other)]);
  H.is('two at once: both answered, one payment more', [both.map((one) => one.status), await count()], [[200, 200], [2, 2]]);

  const entry = (await H.withEntity(M.id, (h) => h.query("SELECT entry_id FROM journal_entry WHERE entity_id = $1 AND source_ref = 'pay:' || $2::text", [M.id, first.body.payment.payment_id]))).rows[0];
  await H.post(M, 'undo', '/entries/' + entry.entry_id + '/reverse', { reason: 'wrong answer', date: '2026-09-21', client_ref: 'undo-' + H.RUN });
  H.is('undone: two rows, one live', await count(), [2, 1]);

  const again = await press(ref);
  console.log('  SEE  again ' + again.status + ' ' + JSON.stringify(again.body).slice(0, 200));
  H.is('answered again', [again.status, await count()], newShape ? [200, [3, 2]] : [409, [2, 1]]);
  const againTwice = await press(ref);
  H.is('and pressed once more', [againTwice.status, !!(againTwice.body.payment && againTwice.body.payment.duplicate), await count()], newShape ? [200, true, [3, 2]] : [409, false, [2, 1]]);
  const atOnce = await Promise.all([press(ref), press(ref)]);
  H.is('two at once on it: nothing more is added', await count(), newShape ? [3, 2] : [2, 1]);
  console.log('  SEE  at once ' + JSON.stringify(atOnce.map((one) => one.status)));
});
