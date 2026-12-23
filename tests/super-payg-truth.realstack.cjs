'use strict';
/**
 * tests/super-payg-truth.realstack.cjs — SUPER DUE DATE (B36) and PAYG PAID THROUGH THE STAFF DOOR (B12) on the REAL stack. OWNER cb-people · RISK money
 * HAND FIGURES (A$ minor units, worked BEFORE the run): one weekly run on DAY (yesterday): gross 120000 · PAYG withheld 20200 · super 14400 · net 99800.
 *   wages_owed = { wages_payable 99800, super_payable 14400, payg_payable 20200 }; super_due = ONE part 14400 for pay day DAY, due on the engine's superDue(DAY) (Mon 21 Dec 2026 → Mon 4 Jan 2027).
 *   PAYG for the BAS quarter holding DAY: 20201 refused (above); 20200 posts → payg owed 0 exactly; the same again → NOTHING_OWED; a BAS payment of PAYG for that quarter afterwards → refused (nothing still owed).
 *   Shop B pays its PAYG through the BAS door first (POST /gst/pay payg_withholding_minor 20200): a staff PAYG after it is refused, owed 0. Super 14400 paid → super_due gone, owed 0.
 * Run: API_BASE=http://127.0.0.1:<port> against a local stack or a named SIT box other than sit-au. Writes through routes only.
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt } = require('./lib/shop-day.cjs');
const { PAYROLL } = require('../lib/reg-au-v1017');
const payg = require('../lib/reg-au-payg');

const RUN = 'sg' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const DAY = shopDayAt(-1, ZONE);
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' } };
let n = 0;
const ref = () => 'bank:' + RUN + '-' + ++n;
const said = (x) => JSON.stringify(x);
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const payRun = (token) => books(token, '/events', { method: 'POST', body: { kind: 'pay_run', class: 'wages', date: DAY, client_ref: 'run-' + ref(), gross_minor: 120000, withheld_minor: 20200, super_minor: 14400, narration: 'Hand run' } });
const staff = (token, body) => books(token, '/events', { method: 'POST', body: Object.assign({ kind: 'staff_payment', date: DAY, paid_from: 'bank', client_ref: ref() }, body) });
const sheet = async (token) => ok(await books(token, '/bs?asOf=' + DAY), 'balance sheet').b;
const code = (r) => r.b && (r.b.code || (r.b.problem && r.b.problem.code));
const quarterOf = async (token) => {
  const table = ok(await books(token, '/returns?frequency=quarterly&on=' + DAY), 'quarter table').b;
  const row = (table.periods || []).find((p) => p.start <= DAY && DAY <= p.end);
  expect(row, 'no quarter holds ' + DAY + ' ' + said(table).slice(0, 300));
  return Object.assign({ period: row.period }, table.fy ? { fy: table.fy } : {});
};
const gstPay = (token, q, minor) => books(token, '/gst/pay', { method: 'POST', body: Object.assign({ amounts: { payg_withholding_minor: minor }, bank: 'bank', challan_no: 'C-' + ref(), date: DAY }, q) });

(async () => {
  console.log('\n══ super due + PAYG through the staff door · real stack · ' + RUN + ' ══\n');
  const A = await freshShop(RUN + 'a', 'Cafe, PAYG by staff door', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: A.token }), 'books on (A)');
  const B = await freshShop(RUN + 'b', 'Cafe, PAYG by BAS door', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: B.token }), 'books on (B)');
  ok(await payRun(A.token), 'run (A)');
  ok(await payRun(B.token), 'run (B)');
  const QA = await quarterOf(A.token), QB = await quarterOf(B.token);
  const dueDay = payg.superDue(PAYROLL, { qeDate: DAY }).due_date;

  await kase('SP-1', 'super_due beside wages_owed: one part 14400 for the pay day, dated by the engine (never counted again)', async () => {
    const due = (await sheet(A.token)).super_due, owedNow = (await sheet(A.token)).wages_owed;
    expect(owedNow.super_payable_minor === 14400 && due && due.assumes === 'oldest_run_paid_first' && due.runs.length === 1 && due.runs[0].amount_minor === 14400 && due.runs[0].pay_day === DAY && due.runs[0].due_date === dueDay && due.undated_minor === 0, 'got ' + said(due));
    expect(DAY !== '2026-12-21' || due.runs[0].due_date === '2027-01-04', 'hand: Mon 21 Dec 2026 → Mon 4 Jan 2027, got ' + due.runs[0].due_date);
    return said(due.runs[0]);
  });
  await kase('PG-1', 'PAYG 20201 for the quarter is refused (above), nothing posted: 20200 still owed', async () => {
    const r = await staff(A.token, Object.assign({ pays: 'payg', amount_minor: 20201 }, QA));
    const got = (await sheet(A.token)).wages_owed;
    expect(r.status >= 400 && got.payg_payable_minor === 20200, 'expected a refusal and 20200 owed, got ' + r.status + ' ' + said(r.b).slice(0, 200) + ' ' + said(got));
    return r.status + ' ' + code(r);
  });
  await kase('PG-2', 'PAYG 20200 naming the quarter posts: payg owed is exactly 0, super and wages untouched; a replay answers the first entry', async () => {
    const first = ref();
    const r = ok(await staff(A.token, Object.assign({ pays: 'payg', amount_minor: 20200, client_ref: first }, QA)), 'payg paid');
    const got = (await sheet(A.token)).wages_owed;
    expect(got.payg_payable_minor === 0 && got.super_payable_minor === 14400 && got.wages_payable_minor === 99800, 'expected 99800/14400/0, got ' + said(got));
    const again = await staff(A.token, Object.assign({ pays: 'payg', amount_minor: 20200, client_ref: first }, QA));
    expect(again.status < 300 && again.b.duplicate === true && again.b.entry_id === r.b.entry_id, 'replay must answer the first entry, got ' + again.status + ' ' + said(again.b).slice(0, 200));
    return said(got);
  });
  await kase('PG-3', 'PAYG again (nothing owed) is refused; a BAS payment of PAYG for the same quarter is refused: never paid twice', async () => {
    const none = await staff(A.token, Object.assign({ pays: 'payg', amount_minor: 100 }, QA));
    expect(none.status === 409 && code(none) === 'STAFF_PAYMENT_NOTHING_OWED', 'expected NOTHING_OWED, got ' + none.status + ' ' + said(none.b).slice(0, 200));
    const bas = await gstPay(A.token, QA, 100);
    const got = (await sheet(A.token)).wages_owed;
    expect(bas.status >= 400 && got.payg_payable_minor === 0, 'BAS door must refuse: ' + bas.status + ' ' + said(bas.b).slice(0, 220) + ' ' + said(got));
    return 'staff ' + code(none) + ' · BAS ' + bas.status;
  });
  await kase('PG-4', 'shop B: PAYG paid through the BAS door first, then a staff PAYG for that quarter is refused (owed 0)', async () => {
    ok(await gstPay(B.token, QB, 20200), 'BAS door pays PAYG 20200');
    const after = (await sheet(B.token)).wages_owed;
    expect(after.payg_payable_minor === 0, 'BAS payment clears the ledger to 0, got ' + said(after));
    const r = await staff(B.token, Object.assign({ pays: 'payg', amount_minor: 100 }, QB));
    expect(r.status === 409 && code(r) === 'STAFF_PAYMENT_NOTHING_OWED', 'expected NOTHING_OWED, got ' + r.status + ' ' + said(r.b).slice(0, 200));
    return said(after);
  });
  await kase('PG-5', 'preview = post for PAYG: the same refusal code, nothing posted', async () => {
    const look = await books(B.token, '/preview', { method: 'POST', body: { event: Object.assign({ kind: 'staff_payment', date: DAY, paid_from: 'bank', pays: 'payg', amount_minor: 100 }, QB) } });
    expect(look.b && look.b.ok === false && look.b.code === 'STAFF_PAYMENT_NOTHING_OWED', 'preview must refuse the same way, got ' + said(look.b).slice(0, 220));
    return look.b.code;
  });
  await kase('SP-2', 'super 14400 paid: super_due disappears, super owed 0', async () => {
    ok(await staff(A.token, { pays: 'super', amount_minor: 14400 }), 'super paid');
    const b = await sheet(A.token);
    expect(b.wages_owed.super_payable_minor === 0 && b.super_due === undefined, 'expected 0 and no super_due, got ' + said(b.wages_owed) + ' ' + said(b.super_due));
    return 'super 0, no super_due';
  });
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => finish('super-payg', process.env.PR_JSON || null));
