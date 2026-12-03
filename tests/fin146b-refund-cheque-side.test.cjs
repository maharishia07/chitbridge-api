// @guard
/**
 * fin146b-refund-cheque-side.test.cjs — FIN-146b: a cheque REFUND out to a customer clears as the refund, and the dues view's payment side reads the ONE derived side (books.paySide).
 * OWNER     cb-finance
 * RISK      money
 * Hand-worked (INR, minor units): customer invoice 1000.00 (Debtors +100000) · received 1200.00 (Debtors -20000: 200.00 paid ahead) · refund 200.00 OUT by cheque.
 *   HELD     refund cheque held, deposited: Debtors still -20000, money unchanged
 *   CLEARED  Debtors 0 (receivable nil), money -20000 on the clearing day, Creditors untouched; the refund's rows are on Debtors (the customer side)
 *   IN       a receipt IN by cheque (100.00 on a 300.00 invoice) still clears on Debtors: Debtors -10000, money +10000
 *   SIDE     dues-view.paymentSide('out', 'customer') = customer and blindPayment leaves the customer refund untouched; ('in', 'supplier') is hidden; with no side the direction decides as before
 * Run: node tests/fin146b-refund-cheque-side.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/README
 */
'use strict';
const { rig, counter, CUST } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

(async () => {
  console.log('\n══ FIN-146b · cheque refund out clears as the refund; dues-view side = books side ══\n');
  const R = await rig(); if (!R) return;
  const { X, q, SHOP } = R, T = X.T, DV = require('../lib/dues-view');
  T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'P-00001', name: 'Mala', customer: true, credit_days: 10 });
  const D = '2026-10-05';
  const code = (role) => (T.accounts.find((a) => a.role === role) || {}).code;
  const roleOf = (id) => (T.accounts.find((a) => a.account_id === id) || {}).role;
  const net = (role) => T.lines.filter((l) => roleOf(l.account_id) === role).reduce((t, l) => t + (Number(l.dr_minor) - Number(l.cr_minor)), 0);
  let n = 0;
  const invoice = (minor) => q('POST', '/entries', { narration: 'inv ' + ++n, date: D, client_ref: 'inv-' + n, lines: [{ code: code('debtors'), dr_minor: minor, party_id: CUST }, { code: code('sales') || '4000', cr_minor: minor }] });
  const pay = (direction, amount_minor, extra) => q('POST', '/payments', Object.assign({ party_id: CUST, direction, currency: 'INR', mode: 'cash', received_at: D, amount_minor, client_ref: 'p-' + ++n, acknowledge: ['nothing_owed', 'excess', 'same_again', 'just_settled'] }, extra || {}));
  const step = (id, status) => q('POST', '/cheques/' + id + '/status', { status, date: D });
  const moneyRoles = ['bank', 'cash', 'undeposited', 'cheques_in_hand'];
  const money = () => T.lines.filter((l) => moneyRoles.includes(roleOf(l.account_id))).reduce((t, l) => t + (Number(l.dr_minor) - Number(l.cr_minor)), 0);

  console.log('── the invoice, the 1200.00 receipt, the refund cheque');
  ok('invoice 1000.00', (await invoice(100000)).status === 200);
  const rcv = await pay('in', 120000, { allocate: 'oldest_first' });
  ok('received 1200.00', rcv.status === 200, JSON.stringify(rcv.body));
  eq('Debtors -20000 (200.00 paid ahead)', net('debtors'), -20000);
  const m0 = money();
  const ref = await pay('out', 20000, { mode: 'cheque', cheque_no: '000201', cheque_bank: 'Test Bank', cheque_date: D, allocate: 'none', acknowledge: ['nothing_owed'] });
  ok('refund cheque 200.00 recorded', ref.status === 200, JSON.stringify(ref.body));
  const id = ref.body.payment && ref.body.payment.payment_id;
  ok('deposited', (await step(id, 'deposited')).status === 200);
  eq('HELD: Debtors -20000, money unchanged', [net('debtors'), money() - m0], [-20000, 0]);
  const clr = await step(id, 'cleared');
  ok('cleared', clr.status === 200, JSON.stringify(clr.body));
  eq('CLEARED: receivable 0, money -20000, Creditors untouched', [net('debtors'), money() - m0, net('creditors')], [0, -20000, 0]);
  eq('the refund rows sit on Debtors, none on Creditors', [T.items.filter((i) => i.ref === 'pay:' + id && roleOf(i.account_id) === 'debtors').length > 0, T.items.filter((i) => i.ref === 'pay:' + id && roleOf(i.account_id) === 'creditors').length], [true, 0]);

  const rowSum = (ref) => T.items.filter((i) => i.ref === ref && i.ref_kind === 'advance').reduce((t, i) => t + Number(i.amount_minor), 0);
  const partyBalance = (role) => T.items.filter((i) => roleOf(i.account_id) === role && ['bill', 'advance'].includes(i.ref_kind)).reduce((t, i) => t + Number(i.amount_minor), 0);
  eq('CLEARED: the refund cheque\'s money row is +20000 (a refund\'s sign) and the customer\'s party balance is 0', [rowSum('pay:' + id), partyBalance('debtors')], [20000, 0]);

  console.log('\n── BOUNCE · a second refund cheque, deposited then bounced, posts nothing and stays on Debtors');
  await pay('in', 20000, { allocate: 'none' });
  const dB = net('debtors'), mB = money();
  const ref2 = await pay('out', 20000, { mode: 'cheque', cheque_no: '000203', cheque_bank: 'Test Bank', cheque_date: D, allocate: 'none', acknowledge: ['nothing_owed'] });
  const id2 = ref2.body.payment && ref2.body.payment.payment_id;
  await step(id2, 'deposited');
  ok('bounced', (await step(id2, 'bounced')).status === 200);
  eq('Debtors and money unchanged by the bounced refund; no row on Creditors', [net('debtors') - dB, money() - mB, T.items.filter((i) => i.ref === 'pay:' + id2 && roleOf(i.account_id) === 'creditors').length], [0, 0, 0]);

  console.log('\n── IN · a receipt by cheque still clears on Debtors');
  ok('invoice 300.00', (await invoice(30000)).status === 200);
  const d1 = net('debtors'), m1 = money();
  const inn = await pay('in', 10000, { mode: 'cheque', cheque_no: '000202', cheque_bank: 'Test Bank', cheque_date: D, allocate: 'oldest_first' });
  ok('receipt cheque recorded', inn.status === 200, JSON.stringify(inn.body));
  const iid = inn.body.payment && inn.body.payment.payment_id;
  await step(iid, 'deposited');
  ok('cleared', (await step(iid, 'cleared')).status === 200);
  eq('Debtors -10000, money +10000', [net('debtors') - d1, money() - m1], [-10000, 10000]);
  eq('UNCHANGED, direction in: the receipt cheque\'s money row stays -10000 (a usual payment\'s sign)', rowSum('pay:' + iid), -10000);

  console.log('\n── OUT · a cheque out on a creditors bill (a usual payment) keeps its row -');
  /* a customer-only party (no credit held) with a creditors bill: Mala still holds a 200.00 advance, which the ADV rule refunds first, so this case is its own party */
  const C3 = '55555555-5555-4555-8555-555555555555';
  T.parties.push({ owner: SHOP, party_id: C3, party_no: 'P-00003', name: 'Rani', customer: true, credit_days: 10 });
  await q('POST', '/entries', { narration: 'bill', date: D, client_ref: 'bill-1', lines: [{ code: code('purchases') || '5000', dr_minor: 30000 }, { code: code('creditors'), cr_minor: 30000, party_id: C3 }] });
  const out = await pay('out', 30000, { party_id: C3, mode: 'cheque', cheque_no: '000204', cheque_bank: 'Test Bank', cheque_date: D, allocate: 'oldest_first' });
  const oid = out.body.payment && out.body.payment.payment_id;
  await step(oid, 'deposited');
  ok('cleared', (await step(oid, 'cleared')).status === 200, JSON.stringify(out.body));
  eq('UNCHANGED, direction out: the supplier cheque\'s money row stays -30000 and it sits on Creditors', [rowSum('pay:' + oid), T.items.some((i) => i.ref === 'pay:' + oid && roleOf(i.account_id) === 'creditors')], [-30000, true]);

  console.log('\n── SIDE · the dues view reads the books side');
  const booksSide = T.items.some((i) => i.ref === 'pay:' + id && roleOf(i.account_id) === 'debtors') ? 'customer' : 'supplier';
  eq('dues-view.paymentSide(out, derived) = the books side (customer)', DV.paymentSide('out', booksSide), 'customer');
  eq('no derived side: the direction decides as before', [DV.paymentSide('out'), DV.paymentSide('in')], ['supplier', 'customer']);
  const answer = { payment: { payment_id: id }, posted: { entry_no: 1 } };
  ok('a customer refund OUT is not purchase money: the same answer comes back', DV.blindPayment('record', answer, 'out', 'customer') === answer);
  ok('a supplier refund IN is purchase money: hidden', DV.blindPayment('record', answer, 'in', 'supplier').cost_hidden === true);
  ok('a supplier payment OUT (no derived side) stays hidden', DV.blindPayment('record', answer, 'out').cost_hidden === true);
  R.close();
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
