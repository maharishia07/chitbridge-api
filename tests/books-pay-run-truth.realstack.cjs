'use strict';
/**
 * tests/books-pay-run.realstack.cjs — BAS W1 / W2 FROM A PAY RUN on the REAL stack (REQ-BAS-WAGES-W1-W2, docs PR 327; engines v1.128.0, AU pack 1.0.7): an AU shop pays 3 staff,
 * the figures are HAND-COMPUTED BEFORE the run and compared with what the real return route answers (expected vs actual, never recomputed).
 *
 * HAND FIGURES (A$, minor units): pay run 1 gross 4,000.00 = 400000 (wages) withheld 800.00 = 80000 · pay run 2 gross 3,200.00 = 320000 (wages) withheld 560.00 = 56000 ·
 *   pay run 3 gross 2,500.00 = 250000 (salary) withheld 350.00 = 35000.   W1 = 970000 (9,700.00) · W2 = 171000 (1,710.00) · net to pay 799000 (7,990.00).
 *   a remittance of 1,710.00 to the ATO (Dr 2220 PAYG withholding payable, Cr 1500 bank) leaves W2 at 171000.
 *   a reversal of pay run 1 takes W1 to 570000 and W2 to 91000.  A second shop with no staff reads W1 = 0, W2 = 0.  The amount at label 9 never moves.
 * FLOW  fresh AU shop A (GST registered) + shop B (no staff) ── POST /api/books/events kind pay_run x3 ── GET /api/books/returns ── POST /entries/:id/reverse ── the return again
 * Run: API_BASE=http://127.0.0.1:<port> [TRUTH_DB=postgres://...] node tests/books-pay-run.realstack.cjs   ⚠️ LOCAL or a named SIT box other than sit-au. Writes through routes only.
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt } = require('./lib/shop-day.cjs');

const RUN = 'pr' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const DAY = shopDayAt(0, ZONE); /* the shop opens today: yesterday would lie before its books on the first day of a quarter, and the reversal (posted today) in another quarter */
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' } };
let n = 0;
const ref = () => RUN + '-' + ++n;
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const payRun = (token, body) => books(token, '/events', { method: 'POST', body: Object.assign({ kind: 'pay_run', date: DAY, client_ref: ref() }, body) });
const box = (ret, code) => (ret.boxes || []).find((b) => b.code === code);
const bas = async (token) => {
  const table = ok(await books(token, '/returns?on=' + DAY), 'returns periods').b;
  const holding = (table.periods || []).find((q) => q.start <= DAY && DAY <= q.end);
  expect(holding && holding.period, 'no return period holds ' + DAY);
  return ok(await books(token, '/returns?period=' + encodeURIComponent(holding.period)), 'returns').b;
};
const figures = (ret) => ({ W1: (box(ret, 'W1') || {}).amount_minor, W2: (box(ret, 'W2') || {}).amount_minor, net: ret.net_minor });
const said = (x) => JSON.stringify(x);

(async () => {
  console.log('\n══ pay run → BAS W1 / W2 · real stack · ' + RUN + ' ══\n');
  const A = await freshShop(RUN + 'a', 'Cafe with staff', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: A.token }), 'books on (A)');
  const B = await freshShop(RUN + 'b', 'Shop without staff', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: B.token }), 'books on (B)');
  let first, netBefore;

  await kase('PR-0', 'before any pay run the BAS carries W1 and W2 as numbers (0), not greyed null', async () => {
    const ret = await bas(A.token);
    netBefore = ret.net_minor;
    const f = figures(ret);
    expect(f.W1 === 0 && f.W2 === 0, 'expected W1 0 / W2 0, got ' + said(f));
    return 'W1 0 · W2 0 · label 9 ' + netBefore;
  });

  await kase('PR-1', 'three pay runs: W1 = 970000 (9,700.00) and W2 = 171000 (1,710.00); the amount at 9 does not move', async () => {
    first = ok(await payRun(A.token, { class: 'wages', gross_minor: 400000, withheld_minor: 80000, narration: 'Pay run 1' }), 'pay run 1').b;
    ok(await payRun(A.token, { class: 'wages', gross_minor: 320000, withheld_minor: 56000, narration: 'Pay run 2' }), 'pay run 2');
    ok(await payRun(A.token, { class: 'salary', gross_minor: 250000, withheld_minor: 35000, narration: 'Pay run 3' }), 'pay run 3');
    const f = figures(await bas(A.token));
    expect(f.W1 === 970000, 'W1 expected 970000 got ' + said(f));
    expect(f.W2 === 171000, 'W2 expected 171000 got ' + said(f));
    expect(f.net === netBefore, 'the amount at 9 moved: ' + netBefore + ' -> ' + f.net);
    return 'W1 ' + f.W1 + ' (expected 970000) · W2 ' + f.W2 + ' (expected 171000)';
  });

  await kase('PR-2', 'the remittance of 1,710.00 to the ATO (Dr PAYG payable, Cr bank) leaves W2 at 171000', async () => {
    ok(await books(A.token, '/events', { method: 'POST', body: { kind: 'journal', date: DAY, client_ref: ref(), narration: 'Remit PAYG withholding', lines: [{ code: '2220', dr_minor: 171000 }, { code: '1500', cr_minor: 171000 }] } }), 'remittance');
    const f = figures(await bas(A.token));
    expect(f.W1 === 970000 && f.W2 === 171000, 'expected W1 970000 / W2 171000, got ' + said(f));
    return 'W1 ' + f.W1 + ' · W2 ' + f.W2 + ' (unchanged by the remittance)';
  });

  await kase('PR-3', 'a reversal of pay run 1 takes W1 to 570000 and W2 to 91000', async () => {
    ok(await books(A.token, '/entries/' + first.entry_id + '/reverse', { method: 'POST', body: { reason: 'wrong amount' } }), 'reverse pay run 1');
    const f = figures(await bas(A.token));
    expect(f.W1 === 570000, 'W1 expected 570000 got ' + said(f));
    expect(f.W2 === 91000, 'W2 expected 91000 got ' + said(f));
    return 'W1 ' + f.W1 + ' (expected 570000) · W2 ' + f.W2 + ' (expected 91000)';
  });

  await kase('PR-4', 'a shop with no staff reads W1 = 0 and W2 = 0; a pay run with the tax withheld above gross is refused in words and posts nothing', async () => {
    const f = figures(await bas(B.token));
    expect(f.W1 === 0 && f.W2 === 0, 'shop B expected 0 / 0, got ' + said(f));
    const bad = await payRun(A.token, { class: 'wages', gross_minor: 1000, withheld_minor: 2000 });
    expect(bad.status >= 400 && bad.status < 500 && /more than the gross/i.test(JSON.stringify(bad.b)), 'withheld above gross: ' + said([bad.status, bad.b]).slice(0, 240));
    const after = figures(await bas(A.token));
    expect(after.W1 === 570000 && after.W2 === 91000, 'the refusal moved the figures: ' + said(after));
    return 'shop B 0 / 0 · refusal ' + bad.status + ' · figures unchanged';
  });
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => finish('books-pay-run', process.env.PR_JSON || null));
