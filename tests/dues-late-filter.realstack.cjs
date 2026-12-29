'use strict';
/**
 * tests/dues-late-filter.realstack.cjs - REQ-RISK-COMPLIANCE ON REAL POSTGRES (api as cb_app, RLS on), an AU shop: the late filter of the dues read and the risk answer, over 2,000 late bills.
 * OWNER     cb-finance
 * RISK      money
 * Hand figures (written before any run, A$ minor units). Shop terms: 30 days. 250 customers, each 8 sales of 1.25 dated 75 days ago (45 days late) = 2,000 late bills, 1000 each, 250000 in all.
 * 5 customers, each one sale of 100.00 dated yesterday (not yet due). One customer "Two": 100.00 dated 75 days ago (45 late) and 50.00 dated 40 days ago (10 late) = 15000 late, oldest 31 to 60.
 *   LF-1 ?finance=1&side=customer&late=any: late_count 251, late_total_minor 265000, while the page of 100 holds fewer rows; total_minor keeps the whole set's 315000
 *   LF-2 a list of an age holds every customer with bills of that age: late=31_60: 251, 265000 late in all, 260000 of that age; up_to_30: 1 ("Two"), 15000, 5000; over_60: none
 *   LF-3 ?late= without finance=1 is refused (400)
 *   LF-4 GET /api/books/risk: credit 265000; money by each bill's own age: 31 to 60 days 251 / 260000, up to 30 days 1 / 5000, one customer in more than one age; every check read
 *   LF-5 each group's money is that of the Dues list of its age and of the Dues page and How we are doing boxes, and it counts the customers that list holds
 * TIMES are printed (GET /dues without ?late=, with it, and /risk; median of 5), to compare with the same run on origin/develop.
 */
const path = require('path');
const H = require('./lib/truth-harness.cjs');
const { ok, j, kase, expect, freshShop, finish } = H;
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const { RUN } = require('./lib/books-realdb.cjs');
const { shopDayAt } = require('./lib/shop-day.cjs');

let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e6).padStart(6, '0') + String(++seq).padStart(6, '0');
const idOf = (r) => { const x = (r.b || {}).customer || {}; return x.customer_identity_id || x.party_id || x.id; };
const day = (back) => shopDayAt(-back, 'Australia/Sydney');

(async () => {
  console.log('\n-- dues late filter and risk groups on real Postgres - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const shop = await freshShop(RUN + 'lf', 'Dues late filter', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token, body: { start_date: day(150) } }), 'books on');
  ok(await j('/api/books/terms', { method: 'POST', token: shop.token, body: { side: 'customer', credit_days: 30 } }), 'terms 30 days');
  const customer = async (name) => idOf(ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: name + ' ' + RUN } }), 'customer ' + name));
  const sale = async (party, amount, back) => { const id = chitId(), r = await Books.postEntry(null, shop.entity, { type: 'sale_bill', date: day(back), currency: 'AUD', party, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id }); expect(r && !r.refused && !r.error, 'sale not posted: ' + JSON.stringify(r).slice(0, 200)); };
  const built = Date.now();
  for (let n = 0; n < 250; n++) {
    const party = await customer('Late ' + n);
    for (let bill = 0; bill < 8; bill++) await sale(party, 1.25, 75);
  }
  for (let n = 0; n < 5; n++) await sale(await customer('Not due ' + n), 100, 1);
  const two = await customer('Two');
  await sale(two, 100, 75); /* terms 30 days: 45 days late; the next one 10 days late */
  await sale(two, 50, 40);
  console.log('seeded 2,007 bills in ' + Math.round((Date.now() - built) / 1000) + ' s');

  const timed = async (url) => {
    const times = [];
    let answer;
    for (let n = 0; n < 5; n++) { const from = Date.now(); answer = await j(url, { token: shop.token }); times.push(Date.now() - from); }
    console.log('TIME ' + url + ' median ' + times.sort((a, b) => a - b)[2] + ' ms, status ' + answer.status);
    return answer;
  };
  const base = '/api/books/dues?side=customer&finance=1';
  await timed('/api/books/dues');
  await timed(base);
  await kase('LF-1', 'late=any: 251 and 265000 over all that matched, the page holds 100; total_minor unchanged', async () => {
    const got = (await timed(base + '&late=any')).b;
    expect(got.late_count === 251 && got.late_total_minor === 265000, 'late_count ' + got.late_count + ', late_total_minor ' + got.late_total_minor);
    expect(got.parties.length === 100, 'page ' + got.parties.length);
    expect(got.total_minor === 315000, 'total_minor ' + got.total_minor);
  });
  await kase('LF-2', 'the list of an age: 31_60 = 251 / 265000, up to 30 the one customer with such a bill, none over 60', async () => {
    for (const [band, count, total, ofAge] of [['31_60', 251, 265000, 260000], ['over_60', 0, 0, 0], ['up_to_30', 1, 15000, 5000]]) {
      const got = (await j(base + '&late=' + band, { token: shop.token })).b;
      expect(got.late_count === count && got.late_total_minor === total && got.age_total_minor === ofAge, band + ': ' + got.late_count + ' / ' + got.late_total_minor + ' / ' + got.age_total_minor);
    }
  });
  await kase('LF-3', '?late= without the finance view is refused', async () => {
    const got = await j('/api/books/dues?late=any', { token: shop.token });
    expect(got.status === 400, 'status ' + got.status);
  });
  await kase('LF-4', 'the risk answer: the same figures as groups', async () => {
    const got = (await timed('/api/books/risk')).b;
    const credit = got.kinds.find((one) => one.key === 'credit');
    const groups = credit.groups.filter((one) => ['over_60', '31_60', 'up_to_30'].includes(one.rule)).map((one) => [one.rule, one.count, one.amount_minor]);
    expect(credit.amount_minor === 265000, 'credit ' + credit.amount_minor);
    expect(JSON.stringify(groups) === JSON.stringify([['31_60', 251, 260000], ['up_to_30', 1, 5000]]), JSON.stringify(groups));
    expect(credit.late_count === 251 && credit.several_ages === 1, 'late ' + credit.late_count + ', in more than one age ' + credit.several_ages);
    expect(got.summary.complete === true, 'checks ' + JSON.stringify(got.kinds.map((one) => one.checks)));
  });
  await kase('LF-5', 'customers as the Dues list filters them; money by age as the Dues page and How we are doing draw it', async () => {
    const credit = (await j('/api/books/risk', { token: shop.token })).b.kinds.find((one) => one.key === 'credit');
    const dues = async (band) => (await j(base + '&late=' + band, { token: shop.token })).b;
    const page = (await j(base, { token: shop.token })).b;
    const pageBoxes = page.follow_up_total, doingBoxes = page.aged_totals.customer; /* Dues page chips; How we are doing card */
    const money = (boxes) => ({ over_60: boxes.d61_90 + boxes.d90_plus, '31_60': boxes.d31_60, up_to_30: boxes.d0_30 });
    let sum = 0;
    for (const one of credit.groups.filter((group) => ['over_60', '31_60', 'up_to_30'].includes(group.rule))) {
      const list = await dues(one.rule);
      expect(one.count === list.late_count && one.amount_minor === list.age_total_minor,one.rule + ': risk counts ' + one.count + ' with ' + one.amount_minor + ', the list holds ' + list.late_count + ' with ' + list.age_total_minor + ' of this age');
      expect(one.amount_minor === money(pageBoxes)[one.rule] && one.amount_minor === money(doingBoxes)[one.rule], one.rule + ': risk ' + one.amount_minor + ', dues page ' + money(pageBoxes)[one.rule] + ', how we are doing ' + money(doingBoxes)[one.rule]);
      sum += one.amount_minor;
    }
    expect(sum === credit.amount_minor, 'the boxes come to ' + sum + ', late in all ' + credit.amount_minor);
    const all = await dues('any');
    expect(credit.amount_minor === all.late_total_minor, 'credit ' + credit.amount_minor + ', dues ' + all.late_total_minor);
  });
  const asked = await j('/api/testing/trace', { method: 'POST', token: shop.token, body: { minutes: 5 } });
  console.log('TRIPS switch status ' + asked.status);
  const counted = await H.raw('/api/books/risk', shop.token);
  console.log('TRIPS /api/books/risk status ' + counted.status + ' ' + JSON.stringify(Object.fromEntries([...counted.headers].filter(([name]) => name.startsWith('x-db')))));
  finish('dues-late-filter', process.env.OS_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
