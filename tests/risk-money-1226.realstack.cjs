'use strict';
/**
 * tests/risk-money-1226.realstack.cjs - Risk & Compliance money on REAL Postgres (api as cb_app, RLS on), two AU shops: CASES-SUNDAY G (to collect), H (money by each bill's own age), M (credit calendar).
 * OWNER     cb-finance
 * RISK      money
 * STATE     runs in CI: the owner's yes, 28 Dec 2026 (M-today stays a named gap until FIN-72 is answered)
 * Hand figures (written before any run, A$ minor units; days are counted from the shop's own today).
 * Shop 1, terms 30 days. Customer "Two": a sale of 100.00 dated 40 days back (10 late) and 200.00 dated 75 days back (45 late). Customer "Ahead": pays 5.00 with no bill. One supplier bill of 70.00.
 *   G  side_net.customer = owed 30000 · paid ahead 500 · net 29500
 *   H  Dues boxes: 0-30 = 10000, 31-60 = 20000, the older boxes 0; late in all 30000; 1 customer late, standing in two ages
 *      Risk credit = 30000; its groups: 31_60 count 1 / 20000, up_to_30 count 1 / 10000, no other amount; several_ages 1
 * Shop 2, terms 90 days. One customer: A 100.00 dated 134 back (44 late), B 200.00 dated 90 back (due today), C 300.00 dated 80 back (due in 10), D 400.00 dated 25 back (due in 65). One supplier bill of 70.00.
 *   M  by_day: late 1 bill / 10000 (today is not late) · listed bills A, B, C on their due days · later than 30 days 1 / 40000 · total 100000 = the Dues boxes together
 */
const path = require('path');
const H = require('./lib/truth-harness.cjs');
const { ok, j, kase, expect, freshShop, finish } = H;
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const { RUN } = require('./lib/books-realdb.cjs');
const { shopDayAt } = require('./lib/shop-day.cjs');

let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e6).padStart(6, '0') + String(++seq).padStart(6, '0');
const idOf = (r) => { const b = r.b || {}; const x = b.customer || b.supplier || b.vendor || b; return x.customer_identity_id || x.supplier_identity_id || x.supplier_entity_id || x.identity_id || x.party_id || x.id; };
const day = (back) => shopDayAt(-back, 'Australia/Sydney');
const BOXES = ['d0_30', 'd31_60', 'd61_90', 'd90_plus'];
/* day and month totals: one sum per day and per month, compared as sorted pairs; totals() is what one bill `back` days ago gives */
const totals = (back, minor) => ({ [day(back)]: minor, [day(back).slice(0, 7)]: minor });
const flat = (sums) => JSON.stringify(Object.keys(sums || {}).sort().map((key) => [key, sums[key]]));

async function shopWith(key, creditDays) {
  const shop = await freshShop(RUN + key, 'Risk money ' + key, { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token, body: { start_date: day(160) } }), 'books on');
  ok(await j('/api/books/terms', { method: 'POST', token: shop.token, body: { side: 'customer', credit_days: creditDays } }), 'terms');
  shop.party = async (kind, name) => idOf(ok(await j('/api/relationships/' + kind, { method: 'POST', token: shop.token, body: { name: name + ' ' + RUN + key } }), kind + ' ' + name));
  shop.bill = async (type, party, amount, back) => {
    const id = chitId();
    const r = await Books.postEntry(null, shop.entity, { type, date: day(back), currency: 'AUD', party, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id });
    expect(r && !r.refused && !r.error, type + ' not posted: ' + JSON.stringify(r).slice(0, 200));
  };
  shop.read = async (url) => ok(await j(url, { token: shop.token }), url).b;
  return shop;
}

(async () => {
  console.log('\n-- risk money on real Postgres - run ' + RUN + ' --');
  ok(await j('/health'), 'health');

  const one = await shopWith('gh', 30);
  const two = await one.party('customers', 'Two');
  await one.bill('sale_bill', two, 100, 40);
  await one.bill('sale_bill', two, 200, 75);
  const ahead = await one.party('customers', 'Ahead');
  const paid = await j('/api/books/payments', { method: 'POST', token: one.token, body: { party_id: ahead, direction: 'in', amount_minor: 500, currency: 'AUD', mode: 'bank', received_at: day(1), client_ref: 'ahead:' + RUN } });
  console.log('paid ahead: status ' + paid.status + (paid.status < 300 ? '' : ' ' + JSON.stringify(paid.b).slice(0, 300)));
  await one.bill('purchase_bill', await one.party('suppliers', 'Supplier'), 70, 5);

  await kase('G', 'to collect: owed 300.00, paid ahead 5.00, net 295.00, from the server', async () => {
    const got = await one.read('/api/books/dues?finance=1&side=customer');
    const net = (got.side_net || {}).customer || {};
    expect(net.owed_minor === 30000 && net.paid_ahead_minor === 500 && net.net_minor === 29500, JSON.stringify(net));
  });
  await kase('H', 'money by each bill’s own age; each box counts who has a bill of that age, the total each customer once', async () => {
    const page = await one.read('/api/books/dues?finance=1&side=customer');
    const boxes = page.aged_totals.customer;
    expect(boxes.d0_30 === 10000 && boxes.d31_60 === 20000 && !boxes.d61_90 && !boxes.d90_plus, 'how we are doing boxes ' + JSON.stringify(boxes));
    const chips = page.follow_up_total || {};
    expect(chips.d0_30 === 10000 && chips.d31_60 === 20000 && !chips.d61_90 && !chips.d90_plus, 'dues page boxes ' + JSON.stringify(chips));
    const credit = (await one.read('/api/books/risk')).kinds.find((kind) => kind.key === 'credit');
    const groups = credit.groups.filter((group) => ['over_60', '31_60', 'up_to_30'].includes(group.rule)).map((group) => [group.rule, group.count, group.amount_minor]);
    expect(credit.amount_minor === 30000, 'risk credit ' + credit.amount_minor);
    const by = Object.fromEntries(groups.map((row) => [row[0], row.slice(1)]));
    /* one customer with a bill in each of two ages: each box counts him, the total counts him once, and the answer says so */
    expect(JSON.stringify(by['31_60']) === '[1,20000]' && JSON.stringify(by.up_to_30) === '[1,10000]' && !(by.over_60 || [])[1], JSON.stringify(groups));
    expect(credit.late_count === 1 && credit.several_ages === 1, 'late ' + credit.late_count + ', in more than one age ' + credit.several_ages);
  });

  const cal = await shopWith('m', 90);
  const c = await cal.party('customers', 'Calendar');
  await cal.bill('sale_bill', c, 100, 134);
  await cal.bill('sale_bill', c, 200, 90);
  await cal.bill('sale_bill', c, 300, 80);
  await cal.bill('sale_bill', c, 400, 25);
  await cal.bill('purchase_bill', await cal.party('suppliers', 'Supplier'), 70, 5);

  await kase('M', 'the credit calendar: each bill on its due day, today not late, later in one figure, the same total as the Dues boxes', async () => {
    const got = await cal.read('/api/books/dues?finance=1&side=customer&by_day=1');
    const calendar = got.calendar || {};
    expect(JSON.stringify(calendar.late) === JSON.stringify({ count: 1, amount_minor: 10000 }), 'late ' + JSON.stringify(calendar.late));
    expect(JSON.stringify(calendar.later) === JSON.stringify({ count: 1, amount_minor: 40000 }), 'later ' + JSON.stringify(calendar.later));
    const listed = (calendar.bills || []).map((bill) => [bill.due, bill.amount_minor, bill.late]);
    expect(JSON.stringify(listed) === JSON.stringify([[day(44), 10000, true], [day(0), 20000, false], [day(-10), 30000, false]]), JSON.stringify(listed));
    expect(calendar.total_minor === 100000, 'total ' + calendar.total_minor);
    const ages = (calendar.bills || []).map((bill) => bill.age);
    expect(ages[0] === '31_60' && ages[2] === null, 'ages ' + JSON.stringify(ages)); /* the bill due today is M-today's */
    for (const group of ['late', '31_60']) expect(flat((calendar.sums || {})[group]) === flat(totals(44, 10000)), group + ' sums ' + JSON.stringify(calendar.sums));
    expect(flat((calendar.sums || {}).over_60) === flat({}), 'over_60 sums ' + JSON.stringify(calendar.sums));
    const boxes = got.aged_totals.customer;
    expect(boxes.d31_60 === 10000 && ['not_due', ...BOXES].reduce((sum, box) => sum + (boxes[box] || 0), 0) === 100000, 'boxes ' + JSON.stringify(boxes));
  });
  /* WAITS FOR FIN-72 (Athi): the boxes file a bill due today under 0 to 30 days, while "late" leaves it out. These are the figures with due today = not late. */
  await kase('M-today', 'a bill due today is in no late box: the late boxes add to what is late (100.00, not 300.00)', async () => {
    const got = await cal.read('/api/books/dues?finance=1&side=customer&by_day=1');
    const calendar = got.calendar || {}, boxes = got.aged_totals.customer;
    const inBoxes = BOXES.reduce((sum, box) => sum + (boxes[box] || 0), 0);
    expect(inBoxes === calendar.late.amount_minor, 'late boxes ' + inBoxes + ', late ' + calendar.late.amount_minor);
    expect((calendar.bills || [])[1].age === null && flat((calendar.sums || {}).up_to_30) === flat({}), 'the bill due today still has a late age: ' + JSON.stringify(calendar.sums));
  }, 'FIN-72 due today, waits for Athi');
  await kase('M-supplier', 'a supplier-side ask carries no calendar', async () => {
    const got = await cal.read('/api/books/dues?finance=1&side=supplier&by_day=1');
    expect(got.calendar === undefined, JSON.stringify(got.calendar));
  });
  finish('risk-money-1226', process.env.OS_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
