'use strict';
/**
 * tests/honeycomb-r30-money-back.realstack.cjs - money paid back to a customer from the bank (a card refund or a charge-back), as a sales return (Bank row CO4).
 * REQUIREMENT income and the tax on it fall by what went back, on the day the bank paid it, never twice and never above the sale.
 * HAND      worked before any run (shots/cb-structure/HONEYCOMB-23-1228.md, row CO4). AU, GST, accrual. Cheque opens 10,000.00; sale 220.00 on 5 Sep.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/honeycomb-r30-money-back.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const H = require('./lib/honeycomb-shop.cjs').honeycomb('hr30', 8);

H.run(async () => {
  const M = await H.shopOf('m'), buyer = await H.business('c'), C = M.acct;
  await H.withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [M.id, buyer.id, 'Customer C']));
  await H.post(M, 'sale', '/entries', { narration: 'Sale 220.00', date: '2026-09-05', client_ref: 'sale-' + H.RUN, lines: [{ code: C.debtors, dr_minor: 22000, party_id: buyer.id }, { code: C.sales, cr_minor: 20000, tax_rate: '10' }, { code: C.gst, cr_minor: 2000 }] });
  const items = (await H.withEntity(M.id, (h) => h.query('SELECT ref, ref_kind FROM party_item WHERE entity_id = $1 AND party_id = $2 ORDER BY item_id', [M.id, buyer.id]))).rows;
  const bill = (items.find((b) => b.ref_kind !== 'allocation') || {}).ref;
  const state = async () => [await H.dues(M, 'customer'), H.netOf(await H.trial(M, '2026-09-30'), C.cheque)];
  const receipt = await H.must('receipt', H.call(M.own, 'POST', '/api/books/payments', { party_id: buyer.id, direction: 'in', mode: 'bank', amount_minor: 22000, received_at: '2026-09-12', reference: H.ref(1), client_ref: H.ref(1), bank_line: true, allocations: [{ against_ref: bill, amount_minor: 22000 }] }));
  H.is('CO4 paid in: owed, cheque', await state(), [0, 1022000]);

  const refund = (amount, n, extra) => H.call(M.own, 'POST', '/api/books/events', Object.assign({ kind: 'bank_sales_return', amount, party_id: buyer.id, against_ref: bill, date: '2026-09-18', client_ref: H.ref(n) }, extra || {}));
  const paidBack = await H.must('refund', refund(110, 2));
  H.is('CO4 paid back 110.00: owed, cheque', await state(), [0, 1011000]);
  H.is('CO4 income falls to 100.00', (await H.get(M, '/pl?from=2026-09-01&to=2026-09-30')).total_income_minor, 10000);
  H.is('CO4 the tax collected falls to 10.00', H.netOf(await H.trial(M, '2026-09-30'), C.gst), -1000);
  const again = await refund(110, 2);
  H.ok('CO4 the same bank line again pays nothing more', (await state())[1] === 1011000, [again.status, again.body, await state()]);
  const over = await refund(220, 3);
  H.ok('CO4 more than is left of the sale is refused', over.status >= 400 && (await state())[1] === 1011000, [over.status, over.body]);
  const unnamed = await H.call(M.own, 'POST', '/api/books/events', { kind: 'bank_sales_return', amount: 55, party_id: buyer.id, date: '2026-09-19', client_ref: H.ref(4) });
  H.ok('CO4 a refund naming no sale is refused', unnamed.status >= 400 && /REFUND_NEEDS_SALE/.test(JSON.stringify(unnamed.body)) && (await state())[1] === 1011000, [unnamed.status, unnamed.body]);

  const statement = await H.keep(M, C.cheque, '2026-09-01', '2026-09-30', 1011000, 2, [['2026-09-12', 'deposit', 22000], ['2026-09-18', 'refund', -11000]]);
  const entries = (await H.withEntity(M.id, (h) => h.query("SELECT entry_no FROM journal_entry WHERE entity_id = $1 AND (source_ref LIKE 'pay:%' OR entry_id = $2) ORDER BY posting_date", [M.id, (paidBack.posted || paidBack).entry_id]))).rows.map((r) => r.entry_no);
  await H.accept(M, C.cheque, H.ref(1), [entries[0]]);
  await H.accept(M, C.cheque, H.ref(2), [entries[entries.length - 1]]);
  await H.count(M, statement, 0);
  const signed = await H.sign(M, statement, 1000000, 1011000, 1011000);
  H.ok('CO4 September signs at 10,110.00', signed.status < 300, [signed.status, signed.body, receipt && receipt.status]);
});
