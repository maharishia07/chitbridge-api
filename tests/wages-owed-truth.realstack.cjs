'use strict';
/**
 * tests/wages-owed-truth.realstack.cjs — WAGES, SUPER AND PAYG STILL OWED on the REAL stack (PPL-54 part 1, GET /api/books/bs `wages_owed`).
 * HAND FIGURES (HAND-FIGURES-PAYROLL-AU.md, A$ minor units, worked BEFORE the run, compared with what the real route answers):
 *   case 1  (one weekly run): gross 1,200.00 = 120000 · PAYG 202.00 = 20200 · super 144.00 = 14400 · net 998.00 = 99800   → owed wages 99800 · super 14400 · PAYG 20200
 *   then the net is paid out of bank (Dr 2420 99800, Cr 1500)                                                           → wages 0 · super 14400 · PAYG 20200
 *   case 10 (3 staff, one run): gross 7,511.23 = 751123 · PAYG 1,556.00 = 155600 · super 901.35 = 90135 · net 5,955.23 = 595523 → owed wages 595523 · super 90135 · PAYG 155600
 *   a shop with no pay run reads 0 / 0 / 0 (the roles exist), never null on an AU chart.
 * Run: API_BASE=http://127.0.0.1:<port> against a local stack or a named SIT box other than sit-au. Writes through routes only.
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt } = require('./lib/shop-day.cjs');

const RUN = 'wo' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const DAY = shopDayAt(-1, ZONE);
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' } };
let n = 0;
const ref = () => RUN + '-' + ++n;
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const payRun = (token, body) => books(token, '/events', { method: 'POST', body: Object.assign({ kind: 'pay_run', date: DAY, client_ref: ref() }, body) });
const owed = async (token) => ok(await books(token, '/bs?asOf=' + DAY), 'balance sheet').b.wages_owed;
const said = (x) => JSON.stringify(x);

(async () => {
  console.log('\n══ wages owed · real stack · ' + RUN + ' ══\n');
  const A = await freshShop(RUN + 'a', 'Cafe with staff', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: A.token }), 'books on (A)');
  await require('./lib/shop-day.cjs').beganLongAgo(A);
  const B = await freshShop(RUN + 'b', 'Cafe with three staff', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: B.token }), 'books on (B)');
  await require('./lib/shop-day.cjs').beganLongAgo(B);

  await kase('WO-0', 'before any pay run the AU chart reads 0 / 0 / 0, not null', async () => {
    const got = await owed(A.token);
    expect(got && got.wages_payable_minor === 0 && got.super_payable_minor === 0 && got.payg_payable_minor === 0, 'expected 0/0/0, got ' + said(got));
    return said(got);
  });

  await kase('WO-1', 'hand case 1: wages 99800 · super 14400 · PAYG 20200', async () => {
    ok(await payRun(A.token, { class: 'wages', gross_minor: 120000, withheld_minor: 20200, super_minor: 14400, narration: 'Case 1' }), 'pay run');
    const got = await owed(A.token);
    expect(got.wages_payable_minor === 99800 && got.super_payable_minor === 14400 && got.payg_payable_minor === 20200, 'expected 99800/14400/20200, got ' + said(got));
    return said(got);
  });

  await kase('WO-2', 'the net paid out of bank clears wages payable to 0; super and PAYG stay owed', async () => {
    ok(await books(A.token, '/events', { method: 'POST', body: { kind: 'journal', date: DAY, client_ref: ref(), narration: 'Pay the net', lines: [{ code: '2420', dr_minor: 99800 }, { code: '1500', cr_minor: 99800 }] } }), 'net paid');
    const got = await owed(A.token);
    expect(got.wages_payable_minor === 0 && got.super_payable_minor === 14400 && got.payg_payable_minor === 20200, 'expected 0/14400/20200, got ' + said(got));
    return said(got);
  });

  await kase('WO-3', 'hand case 10 (one run, 3 staff): wages 595523 · super 90135 · PAYG 155600', async () => {
    ok(await payRun(B.token, { class: 'wages', gross_minor: 751123, withheld_minor: 155600, super_minor: 90135, narration: 'Case 10' }), 'pay run');
    const got = await owed(B.token);
    expect(got.wages_payable_minor === 595523 && got.super_payable_minor === 90135 && got.payg_payable_minor === 155600, 'expected 595523/90135/155600, got ' + said(got));
    return said(got);
  });
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => finish('wages-owed', process.env.PR_JSON || null));
