'use strict';
/**
 * tests/pay-run-same-person.realstack.cjs — one person is one person on a pay run, whatever their name says (POST /api/books/events kind pay_run). OWNER cb-people · RISK money
 *   SP1 a changed name, same person id: the same days are refused, not paid twice · SP2 two people of one name with their own ids post together ·
 *   SP3 one person on two rows under two names is refused · SP4 a run entered by name alone still blocks the same days under that name with the person chosen.
 * Run: the realstack runner (API_BASE, TRUTH_DB). Writes through routes only.
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const { shopDayAt } = require('./lib/shop-day.cjs');

const RUN = 'one' + (Date.now() % 1e8).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const DAY = shopDayAt(-1, ZONE);
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' } };
const KIT = '11111111-1111-4111-8111-111111111111', SAM_A = '22222222-2222-4222-8222-222222222222', SAM_B = '33333333-3333-4333-8333-333333333333';
let n = 0;
const said = (x) => JSON.stringify(x).slice(0, 240);
const code = (r) => r.b && (r.b.code || (r.b.problem && r.b.problem.code));
const row = (name, id, more) => Object.assign({ name, gross_minor: 10000, withheld_minor: 0, super_minor: 0 }, id ? { employee_id: id } : {}, more);
const run = (shop, employees) => j('/api/books/events', { method: 'POST', token: shop.token, body: { kind: 'pay_run', class: 'wages', date: DAY, client_ref: RUN + '-' + ++n, period_from: DAY, period_to: DAY, employees } });

async function shopWith(tag) {
  const shop = await freshShop(RUN + tag, 'Cafe ' + tag, AU);
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  return shop;
}
const refusedOverlap = (r) => expect(r.status === 409 && code(r) === 'BOOKS_CONFLICT' && /^Row 1 /.test(r.b.detail || r.b.message || ''), 'expected the overlap refusal naming Row 1, got ' + r.status + ' ' + said(r.b));

(async () => {
  console.log('\n══ one person on a pay run · real stack · ' + RUN + ' ══\n');
  await kase('SP1', 'a changed name is the same person: the same days are not paid twice', async () => {
    const shop = await shopWith('a');
    ok(await run(shop, [row('Kit Lowen', KIT)]), 'run');
    refusedOverlap(await run(shop, [row('Kit Lowen-Park', KIT)]));
    return 'refused';
  });
  await kase('SP2', 'two people of one name, each with their own id, are two people', async () => {
    const shop = await shopWith('b');
    ok(await run(shop, [row('Sam Reid', SAM_A), row('Sam Reid', SAM_B)]), 'two of one name');
    return 'posted';
  });
  await kase('SP3', 'one person on two rows under two names is refused', async () => {
    const shop = await shopWith('c');
    const r = await run(shop, [row('Kit Lowen', KIT, { id: 'p1' }), row('Kit L', KIT, { id: 'p2' })]);
    expect(r.status >= 400 && r.status < 500 && /Row 2 /.test(r.b.detail || r.b.message || ''), 'expected a refusal naming Row 2, got ' + r.status + ' ' + said(r.b));
    return code(r);
  });
  await kase('SP5', 'a person with no super is refused 400 in words through the door, and a preview says the same', async () => {
    const shop = await shopWith('e');
    const without = Object.assign(row('Kit Lowen', KIT), { super_minor: undefined });
    const posted = await run(shop, [without]);
    const seen = await j('/api/books/preview', { method: 'POST', token: shop.token, body: { event: { kind: 'pay_run', class: 'wages', date: DAY, client_ref: RUN + '-p', period_from: DAY, period_to: DAY, employees: [without] } } });
    expect(posted.status === 400 && /Row 1 needs the super/.test(posted.b.detail || posted.b.message || ''), 'post: expected 400, got ' + posted.status + ' ' + said(posted.b));
    expect(/Row 1 needs the super/.test(JSON.stringify(seen.b)), 'preview: ' + seen.status + ' ' + said(seen.b));
    return 'refused';
  });
  await kase('SP6', 'one employee id under two names, with no payroll id, is refused; a name alone beside the same name with an id stays a second line', async () => {
    const shop = await shopWith('f');
    const twice = await run(shop, [row('Kit Lowen', KIT), row('Kit L', KIT)]);
    expect(twice.status >= 400 && twice.status < 500 && /Row 2 /.test(twice.b.detail || twice.b.message || ''), 'expected a refusal naming Row 2, got ' + twice.status + ' ' + said(twice.b));
    const two = ok(await run(shop, [row('Sam Reid'), row('Sam Reid', SAM_A)]), 'a name alone beside the same name with an id');
    expect(two.b.ok === true, said(two.b));
    refusedOverlap(await run(shop, [row('Sam Reid', SAM_A)]));
    return 'ok';
  });
  await kase('SP4', 'a run entered by name alone blocks the same days under that name with the person chosen', async () => {
    const shop = await shopWith('d');
    ok(await run(shop, [row('Kit Lowen')]), 'run by name alone');
    refusedOverlap(await run(shop, [row('Kit Lowen', KIT)]));
    return 'refused';
  });
})().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => finish('pay-run-same-person', process.env.PR_JSON || null));
