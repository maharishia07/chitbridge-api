'use strict';
/**
 * tests/staff-payment-truth.realstack.cjs — PAYING STAFF on the REAL stack (PPL-54 part 2, POST /api/books/events kind staff_payment). OWNER cb-people · RISK money
 * HAND FIGURES (HAND-FIGURES-PAYROLL-AU.md, A$ minor units, worked BEFORE the run):
 *   case 1  one weekly run: net 99800 · super 14400 · PAYG 20200. Net 99900 refused (above); 50000 asked; 99800 posts → wages 0, super still 14400; super 14400 posts → 0; PAYG untouched 20200.
 *   case 10 one run, 3 staff: net 595523 · super 90135. Transfers 258723 (asked, then part) → 336800 · 166800 (asked, then part) → 170000 · 170000 (posts, no flag) → 0; super 90135 posts → 0.
 *   replay of a settled payment answers the first entry (duplicate), never "nothing owed"; two parallel payments of the full super post ONCE; a payment dated BEFORE the run is judged at its own day (nothing owed).
 * Run: API_BASE=http://127.0.0.1:<port> against a local stack or a named SIT box other than sit-au. Writes through routes only.
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt } = require('./lib/shop-day.cjs');

const RUN = 'sp' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const DAY = shopDayAt(-1, ZONE), BEFORE = shopDayAt(-5, ZONE);
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' } };
let n = 0;
const ref = () => 'bank:' + RUN + '-' + ++n;
const NET_REF = ref();
const books = (token, path, o) => j('/api/books' + path, Object.assign({ token }, o || {}));
const payRun = (token, body) => books(token, '/events', { method: 'POST', body: Object.assign({ kind: 'pay_run', class: 'wages', date: DAY, client_ref: 'run-' + ref() }, body) });
const pay = (token, body) => books(token, '/events', { method: 'POST', body: Object.assign({ kind: 'staff_payment', date: DAY, paid_from: 'bank', client_ref: ref() }, body) });
const owed = async (token) => ok(await books(token, '/bs?asOf=' + DAY), 'balance sheet').b.wages_owed;
const brief = (r) => said({ ok: r.ok, code: r.code, needs: r.needs, owed: r.owed_minor, refusals: r.refusals });
const said = (x) => JSON.stringify(x);
const code = (r) => r.b && (r.b.code || (r.b.problem && r.b.problem.code));
const first = {};

(async () => {
  console.log('\n══ staff payment · real stack · ' + RUN + ' ══\n');
  const A = await freshShop(RUN + 'a', 'Cafe with staff', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: A.token }), 'books on (A)');
  const B = await freshShop(RUN + 'b', 'Cafe with three staff', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: B.token }), 'books on (B)');
  ok(await payRun(A.token, { gross_minor: 120000, withheld_minor: 20200, super_minor: 14400, narration: 'Case 1' }), 'case 1 run');
  ok(await payRun(B.token, { gross_minor: 751123, withheld_minor: 155600, super_minor: 90135, narration: 'Case 10' }), 'case 10 run');

  await kase('SP-1', 'case 1: net 99900 (above owed 99800) is refused, nothing posted', async () => {
    const r = await pay(A.token, { pays: 'net_wages', amount_minor: 99900 });
    const got = await owed(A.token);
    expect(r.status === 409 && code(r) === 'STAFF_PAYMENT_ABOVE_OWED' && got.wages_payable_minor === 99800, 'expected 409 ABOVE_OWED and 99800 still owed, got ' + r.status + ' ' + said(r.b).slice(0, 200) + ' ' + said(got));
    return r.status + ' ' + code(r);
  });
  await kase('SP-2', 'case 1: 50000 is ASKED (409 NEEDS_PART, owed_minor 99800), nothing posted', async () => {
    const r = await pay(A.token, { pays: 'net_wages', amount_minor: 50000 });
    const got = await owed(A.token);
    expect(r.status === 409 && code(r) === 'STAFF_PAYMENT_NEEDS_PART' && r.b.owed_minor === 99800 && got.wages_payable_minor === 99800, 'expected the question and 99800 still owed, got ' + r.status + ' ' + said(r.b).slice(0, 200) + ' ' + said(got));
    return code(r);
  });
  await kase('SP-3', 'case 1: net 99800 posts: wages payable 0, super 14400 and PAYG 20200 untouched', async () => {
    const paid = ok(await pay(A.token, { pays: 'net_wages', amount_minor: 99800, client_ref: NET_REF }), 'net paid');
    const got = await owed(A.token);
    expect(got.wages_payable_minor === 0 && got.super_payable_minor === 14400 && got.payg_payable_minor === 20200, 'expected 0/14400/20200, got ' + said(got));
    first.entry = paid.b.entry_id;
    return said(got);
  });
  await kase('SP-4', 'replay of the settled payment answers the first entry (duplicate), not "nothing owed"', async () => {
    const again = await pay(A.token, { pays: 'net_wages', amount_minor: 99800, client_ref: NET_REF });
    expect(again.status < 300 && again.b.duplicate === true && again.b.entry_id === first.entry, 'expected the first entry back, got ' + again.status + ' ' + said(again.b).slice(0, 200));
    return 'duplicate ' + again.b.entry_id;
  });
  await kase('SP-5', 'case 1: nothing owed now is refused; super 14400 posts → 0', async () => {
    const none = await pay(A.token, { pays: 'net_wages', amount_minor: 100 });
    expect(none.status === 409 && code(none) === 'STAFF_PAYMENT_NOTHING_OWED', 'expected NOTHING_OWED, got ' + none.status + ' ' + said(none.b).slice(0, 200));
    ok(await pay(A.token, { pays: 'super', amount_minor: 14400 }), 'super paid');
    const got = await owed(A.token);
    expect(got.wages_payable_minor === 0 && got.super_payable_minor === 0 && got.payg_payable_minor === 20200, 'expected 0/0/20200, got ' + said(got));
    return said(got);
  });
  await kase('SP-6', 'a payment dated BEFORE the run is judged at its own day: nothing owed, no posting', async () => {
    const r = await pay(B.token, { pays: 'net_wages', amount_minor: 595523, date: BEFORE });
    const got = await owed(B.token);
    expect(r.status >= 400 && code(r) !== 'STAFF_PAYMENT_ABOVE_OWED' && got.wages_payable_minor === 595523, 'expected a refusal (NOTHING_OWED, or the ledger-start refusal on a fresh shop) and 595523 still owed, got ' + r.status + ' ' + said(got));
    return code(r);
  });
  await kase('SP-7', 'case 10: three transfers 258723 · 166800 · 170000, the first two with part: true, the third equals what is left', async () => {
    const asked = await pay(B.token, { pays: 'net_wages', amount_minor: 258723 });
    expect(asked.status === 409 && code(asked) === 'STAFF_PAYMENT_NEEDS_PART', 'the first transfer must be asked, got ' + asked.status);
    ok(await pay(B.token, { pays: 'net_wages', amount_minor: 258723, part: true }), 'transfer 1');
    ok(await pay(B.token, { pays: 'net_wages', amount_minor: 166800, part: true }), 'transfer 2');
    const mid = await owed(B.token);
    expect(mid.wages_payable_minor === 170000, 'expected 170000 left, got ' + said(mid));
    ok(await pay(B.token, { pays: 'net_wages', amount_minor: 170000 }), 'transfer 3 posts with no flag');
    const got = await owed(B.token);
    expect(got.wages_payable_minor === 0 && got.super_payable_minor === 90135 && got.payg_payable_minor === 155600, 'expected 0/90135/155600, got ' + said(got));
    return said(got);
  });
  await kase('SP-8', 'case 10: two parallel payments of the full super 90135 post ONCE, the other is refused', async () => {
    const both = await Promise.all([pay(B.token, { pays: 'super', amount_minor: 90135 }), pay(B.token, { pays: 'super', amount_minor: 90135 })]);
    const posted = both.filter((r) => r.status < 300).length, refused = both.filter((r) => r.status === 409 && code(r) === 'STAFF_PAYMENT_NOTHING_OWED').length;
    const got = await owed(B.token);
    expect(posted === 1 && refused === 1 && got.super_payable_minor === 0, 'expected 1 posted + 1 refused and super 0, got ' + both.map((r) => r.status).join(',') + ' ' + said(got));
    return both.map((r) => r.status).join(',');
  });
  /* PPL-54c: POST /preview answers what POST /events would (same code, same owed_minor), posting nothing. Shop B is fully paid now: nothing owed. */
  const look = (token, body) => books(token, '/preview', { method: 'POST', body: { event: Object.assign({ kind: 'staff_payment', date: DAY, paid_from: 'bank' }, body) } }).then((r) => ok(r, 'preview').b);
  await kase('SP-9', 'preview = post: nothing owed (shop B settled) is refused with the same code, nothing posted', async () => {
    const seen = await look(B.token, { pays: 'net_wages', amount_minor: 100 }), posted = await pay(B.token, { pays: 'net_wages', amount_minor: 100 });
    expect(seen.ok === false && seen.code === 'STAFF_PAYMENT_NOTHING_OWED' && seen.code === code(posted) && seen.owed_minor === posted.b.owed_minor, 'preview ' + brief(seen) + ' vs post ' + posted.status + ' ' + said(posted.b).slice(0, 160));
    return seen.code;
  });
  await kase('SP-10', 'preview = post on a fresh case-1 shop: over, under, part, equal', async () => {
    const C = await freshShop(RUN + 'c', 'Cafe, one run', AU);
    ok(await j('/api/books/enable', { method: 'POST', token: C.token }), 'books on (C)');
    ok(await payRun(C.token, { gross_minor: 120000, withheld_minor: 20200, super_minor: 14400, narration: 'Case 1' }), 'case 1 run (C)');
    const over = await look(C.token, { pays: 'net_wages', amount_minor: 99900 }), under = await look(C.token, { pays: 'net_wages', amount_minor: 50000 });
    const partOk = await look(C.token, { pays: 'net_wages', amount_minor: 50000, part: true }), equal = await look(C.token, { pays: 'net_wages', amount_minor: 99800 });
    const postOver = await pay(C.token, { pays: 'net_wages', amount_minor: 99900 }), postUnder = await pay(C.token, { pays: 'net_wages', amount_minor: 50000 });
    expect(over.code === 'STAFF_PAYMENT_ABOVE_OWED' && over.code === code(postOver) && over.owed_minor === 99800, 'over: ' + brief(over));
    expect(under.code === 'STAFF_PAYMENT_NEEDS_PART' && under.needs === 'part_payment' && under.code === code(postUnder) && under.owed_minor === 99800, 'under: ' + brief(under));
    expect(partOk.ok === true && equal.ok === true, 'part:true and equal preview ok, got ' + brief(partOk) + ' / ' + brief(equal));
    expect(said(await owed(C.token)).includes('99800'), 'a preview posts nothing: still 99800 owed');
    return over.code + ' · ' + under.code + ' · ok · ok';
  });
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => finish('staff-payment', process.env.PR_JSON || null));
