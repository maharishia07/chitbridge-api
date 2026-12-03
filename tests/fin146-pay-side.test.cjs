/**
 * fin146-pay-side.test.cjs — FIN-146 (FIN-H28, sit-au 2 Dec 2026): a payment's side comes from where the open bill sits; the party's list role is the fallback when nothing is open.
 * OWNER     cb-finance
 * RISK      money
 * Hand-worked: a customer-only party (a walk-in) with a creditors bill of 600.00 (60000 minor).
 *   H28    pay out 600.00 allocated oldest first → 200, creditors 0, debtors untouched (before the fix: 409 nothing_owed, and the acknowledged retry left -60000 on Debtors)
 *   NONE   pay out with nothing owed on either side → still 409 nothing_owed
 *   ADV    the same party holds a customer advance of 20.00 and also a creditors bill → a refund out still clears the advance on Debtors (B6-12 first), the bill stays open
 *   REF    a customer advance only (no creditors bill) refunded out → Debtors 0 (B6-12 unchanged)
 *   IN     a supplier-only party with an open debtors invoice of 300.00 pays IN 300.00 → debtors 0, creditors untouched; with nothing open the supplier refund IN stays on Creditors
 *   CHQ    a cheque out held → deposited → cleared, and a second held → deposited → bounced, on that customer-only party: every step on Creditors, never Debtors (the side is read from the cheque's own rows)
 *   TWO    two payments out in turn: 250.00 then 500.00 → 600 - 250 = 350 open, then 350 settled and 150 paid ahead, all on Creditors
 * Run: node tests/fin146-pay-side.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/README
 */
'use strict';
const { rig, counter, CUST, SUPP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

(async () => {
  console.log('\n══ FIN-146 · the payment side follows the open item ══\n');
  const R = await rig(); if (!R) return;
  const { X, q, SHOP } = R, T = X.T;
  T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'P-00001', name: 'Mala', customer: true, credit_days: 10 });
  const D = '2026-10-05';
  const code = (role) => (T.accounts.find((a) => a.role === role) || {}).code;
  const roleOf = (id) => (T.accounts.find((a) => a.account_id === id) || {}).role;
  const net = (role) => T.lines.filter((l) => roleOf(l.account_id) === role).reduce((t, l) => t + (Number(l.dr_minor) - Number(l.cr_minor)), 0);
  let n = 0;
  const journal = (party, role, side, minor) => q('POST', '/entries', { narration: 'seed ' + ++n, date: D, client_ref: 'seed-' + n, lines: side === 'cr'
    ? [{ code: code('purchases') || '5000', dr_minor: minor }, { code: code(role), cr_minor: minor, party_id: party }]
    : [{ code: code(role), dr_minor: minor, party_id: party }, { code: code('sales') || '4000', cr_minor: minor }] });
  const pay = (party, direction, amount_minor, extra) => q('POST', '/payments', Object.assign({ party_id: party, direction, currency: 'INR', mode: 'cash', received_at: D, amount_minor, client_ref: 'p-' + ++n }, extra || {}));

  console.log('── H28 · pay out on a creditor bill, customer-only party');
  const bill = await journal(CUST, 'creditors', 'cr', 60000);
  ok('a creditors bill of 600.00 on the customer-only party', bill.status === 200, JSON.stringify(bill.body));
  const dueBefore = net('creditors');
  eq('Creditors hold -60000 before', dueBefore, -60000);
  const p1 = await pay(CUST, 'out', 60000, { allocate: 'oldest_first' });
  ok('pay out 600.00 oldest first is accepted (200, no "nothing owed")', p1.status === 200, JSON.stringify(p1.body));
  eq('the bill is cleared: Creditors 0', net('creditors'), 0);
  eq('Debtors untouched', net('debtors'), 0);

  console.log('\n── NONE · nothing owed anywhere is still refused');
  const none = await pay(CUST, 'out', 5000, { allocate: 'oldest_first' });
  ok('409 ALREADY_PAID with the nothing_owed warning', none.status === 409 && JSON.stringify(none.body).includes('nothing_owed'), JSON.stringify(none.body));

  console.log('\n── TWO · two payments out in turn (paid ahead stays on Creditors)');
  await journal(CUST, 'creditors', 'cr', 60000);
  const a = await pay(CUST, 'out', 25000, { allocate: 'oldest_first' });
  ok('250.00 accepted', a.status === 200, JSON.stringify(a.body));
  eq('350.00 still owed: Creditors -35000', net('creditors'), -35000);
  let b = await pay(CUST, 'out', 50000, { allocate: 'oldest_first' });
  if (b.status === 409) b = await pay(CUST, 'out', 50000, { allocate: 'oldest_first', acknowledge: (b.body.warnings || []).map((w) => w.code) });
  ok('500.00 (350.00 settles, 150.00 paid ahead) accepted', b.status === 200, JSON.stringify(b.body));
  eq('Creditors +15000: we paid 150.00 ahead', net('creditors'), 15000);
  eq('Debtors still untouched', net('debtors'), 0);

  console.log('\n── CHQ · a cheque out held → deposited → cleared; a second held → deposited → bounced (a cleared cheque cannot bounce: the decided order)');
  const before = net('creditors');
  await journal(CUST, 'creditors', 'cr', 61000);
  const held = await pay(CUST, 'out', 61000, { mode: 'cheque', cheque_no: '000123', cheque_bank: 'Test Bank', cheque_date: D });
  ok('the cheque out is recorded', held.status === 200, JSON.stringify(held.body));
  const id = held.body.payment && held.body.payment.payment_id;
  const step = (cheque, status) => q('POST', '/cheques/' + cheque + '/status', { status, date: D });
  const dep = await step(id, 'deposited');
  ok('deposited', dep.status === 200, JSON.stringify(dep.body));
  const clr = await step(id, 'cleared');
  ok('cleared', clr.status === 200, JSON.stringify(clr.body));
  eq('cleared: Creditors back to the pre-bill figure (the 610.00 paid), Debtors untouched', [net('creditors') - before, net('debtors')], [0, 0]);
  await journal(CUST, 'creditors', 'cr', 62000);
  const held2 = await pay(CUST, 'out', 62000, { mode: 'cheque', cheque_no: '000124', cheque_bank: 'Test Bank', cheque_date: D });
  ok('a second cheque out is recorded', held2.status === 200, JSON.stringify(held2.body));
  const id2 = held2.body.payment && held2.body.payment.payment_id;
  await step(id2, 'deposited');
  const bnc = await step(id2, 'bounced');
  ok('bounced (from deposited)', bnc.status === 200, JSON.stringify(bnc.body));
  eq('bounced: the 620.00 is still owed on Creditors (-62000), Debtors untouched', [net('creditors') - before, net('debtors')], [-62000, 0]);
  eq('the bounced cheque\'s status row sits on Creditors, none on Debtors', [T.items.filter((i) => i.ref === 'pay:' + id2 && roleOf(i.account_id) === 'creditors').length > 0, T.items.filter((i) => i.ref === 'pay:' + id2 && roleOf(i.account_id) === 'debtors').length], [true, 0]);

  console.log('\n── ADV · an advance and a creditors bill: the advance is refunded first (B6-12)');
  const C2 = '55555555-5555-4555-8555-555555555555';
  T.parties.push({ owner: SHOP, party_id: C2, party_no: 'P-00003', name: 'Rani', customer: true, credit_days: 10 });
  const adv = await pay(C2, 'in', 2000, { allocate: 'none' });
  ok('a customer advance of 20.00', adv.status === 200, JSON.stringify(adv.body));
  await journal(C2, 'creditors', 'cr', 30000);
  const dBefore = net('debtors'), cBefore = net('creditors');
  const ref = await pay(C2, 'out', 2000, { allocate: 'none', acknowledge: ['nothing_owed'] });
  ok('the refund of 20.00 is recorded', ref.status === 200, JSON.stringify(ref.body));
  eq('the refund cleared the advance on Debtors (+2000) and left the creditors bill alone', [net('debtors') - dBefore, net('creditors') - cBefore], [2000, 0]);

  console.log('\n── REF · a customer advance only, refunded out');
  const C3 = '66666666-6666-4666-8666-666666666666';
  T.parties.push({ owner: SHOP, party_id: C3, party_no: 'P-00004', name: 'Sita', customer: true, credit_days: 10 });
  await pay(C3, 'in', 3000, { allocate: 'none' });
  const d0 = net('debtors'), c0 = net('creditors');
  const r3 = await pay(C3, 'out', 3000, { allocate: 'none', acknowledge: ['nothing_owed'] });
  ok('refund 30.00 recorded', r3.status === 200, JSON.stringify(r3.body));
  eq('Debtors +3000, Creditors untouched', [net('debtors') - d0, net('creditors') - c0], [3000, 0]);
  eq('GB-5: the refund outcome adds up (applied 0 + on account 3000 = the payment, never -3000)', [r3.body.outcome.applied_minor, r3.body.outcome.on_account_minor], [0, 3000]);

  console.log('\n── IN · a supplier-only party with an open debtors invoice pays IN');
  const S2 = '77777777-7777-4777-8777-777777777777';
  T.parties.push({ owner: SHOP, party_id: S2, party_no: 'P-00005', name: 'Om Traders', supplier: true, credit_days: 30 });
  await journal(S2, 'debtors', 'dr', 30000);
  const dd = net('debtors'), cc = net('creditors');
  const inn = await pay(S2, 'in', 30000, { allocate: 'oldest_first' });
  ok('pay in 300.00 oldest first is accepted', inn.status === 200, JSON.stringify(inn.body));
  eq('Debtors -30000 (the invoice cleared), Creditors untouched', [net('debtors') - dd, net('creditors') - cc], [-30000, 0]);
  const sup = await pay(SUPP, 'in', 500, { allocate: 'none', acknowledge: ['nothing_owed'] });
  ok('a supplier refund IN with nothing open is recorded', sup.status === 200, JSON.stringify(sup.body));
  eq('GB-5: the supplier refund IN outcome adds up (on account 500)', [sup.body.outcome.applied_minor, sup.body.outcome.on_account_minor], [0, 500]);
  eq('…and lands on Creditors (-500), Debtors untouched', [net('creditors') - cc, net('debtors') - dd], [-500, -30000]);
  R.close();
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
