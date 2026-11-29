'use strict';
/**
 * tests/payables-held.realstack.cjs - DRIFT 8 payables.held (api #1464) ON REAL POSTGRES, the api running as cb_app, RLS on: held_minor / held_bills on GET /api/books/dues
 * (`payables`, side=supplier&finance=1) and on GET /api/books/overview (`to_pay`). Both read ONE reader (books-payables.heldFrom over cashflow.datedSide('out')) on the open payable items
 * and the cheques written (books-payables.chequesHeld = books-store.cheques, moved out of read() by this PR); the in-memory store never runs those statements.
 *
 * Fixture: shops made through the real doors (supplier by /api/relationships, bills posted through the books' own door as the shop, the dispute by POST /api/books/parties/:id/dispute),
 * the CI seed (scripts/seed-local.cjs --demo-month, the Mayur shop = shop A) for the seeded-data check.
 *   PH-1 hand case (the PR's own test, tests/one-figure-payables-held.test.cjs): supplier Kumar Traders, bill A 1,000.00, bill B 400.00 HELD, bill C 250.00 (INR, no tax)
 *        Payables total 125000, held 40000 on 1 bill; Overview To pay 165000 with the SAME held line (= Payables total + held); the page without finance=1 has no payables block;
 *        released: held 0 on both, Payables total = Overview To pay = 165000
 *   PH-2 isolation: shop B (its own supplier, nothing held) sees held 0 and its own figures only - nothing of shop H's 400.00 held; H does not move when B trades or holds a bill of its own
 *   PH-3 shop A (seeded): the Payables page and the Overview say the same held line (one reader), whole numbers, and Payables total + held = Overview To pay when no cheque is out
 *   PH-4 the Payables page and the Overview of shop A answer inside the time budget (printed)
 * Time budget: BUDGET_MS below (measured on the throwaway Postgres 16, 28 Nov 2026; the run prints median and max of 7 reads per door and fails above it).
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/payables-held.realstack.cjs
 * CARD 16-finance/books-cashflow
 */
const path = require('path');
const H = require('./lib/truth-harness.cjs');
const { j, ok, kase, expect, freshShop, finish } = H;
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const BUDGET_MS = Number(process.env.PAYABLES_HELD_BUDGET_MS || 500);
const RUN = 'ph' + (Date.now() % 1e9).toString(36).padStart(6, '0');
let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(++seq).padStart(4, '0');
const idOf = (r, key) => { const x = (r.b || {})[key] || {}; const id = x[key + '_identity_id'] || x[key + '_entity_id'] || x.party_id || x.id; if (!id) throw new Error('no ' + key + ' id in ' + JSON.stringify(r.b).slice(0, 300)); return id; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const PAGE = '/api/books/dues?side=supplier&finance=1', VIEW = '/api/books/overview?period=mtd';

async function newShop(tag) {
  const shop = await freshShop(RUN + tag, 'Payables held ' + tag, { tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  return shop;
}
async function shopA() {   /* the seeded demo shop: register again is answered, then the dev code signs in, as seed-local does */
  const email = 'mayur@' + H.TARGET.emailDomain;
  await j('/api/entities/register', { method: 'POST', body: { email, display_name: 'Mayur Restaurant' } });
  const v = ok(await j('/api/entities/verify', { method: 'POST', body: { email, otp: H.ENTITY_OTP, device_id: process.env.CB_TEST_DEVICE } }), 'shop A sign-in (run scripts/seed-local.cjs --demo-month first)').b;
  return { token: v.token };
}
/** a supplier bill of `amount` rupees on `date` through the books' own door, as the shop; returns its ref (the source chit) */
async function purchase(shop, supplier, date, amount) {
  const id = chitId(), r = await Books.postEntry(null, shop.entity, { type: 'purchase_bill', date, currency: 'INR', party: supplier, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id });
  expect(r && !r.refused && !r.error, 'purchase ' + amount + ' not posted: ' + JSON.stringify(r).slice(0, 240));
  return id;
}
const supplierOf = async (shop, name) => idOf(ok(await j('/api/relationships/suppliers', { method: 'POST', token: shop.token, body: { name: name + ' ' + RUN } }), 'supplier'), 'supplier');
const hold = (shop, supplier, ref, released) => j('/api/books/parties/' + supplier + '/dispute', { method: 'POST', token: shop.token, body: Object.assign({ against_ref: ref, side: 'supplier' }, released ? { disputed: false } : {}) });
const figures = async (shop) => { const page = (await j(PAGE, { token: shop.token })).b, view = (await j(VIEW, { token: shop.token })).b; return { page, view, p: page.payables || {}, t: view.to_pay || {} }; };
async function timed(shop, p, label) {
  const ms = [];
  await j(p, { token: shop.token });   /* warm: the first read pays the plan and the pool */
  for (let i = 0; i < 7; i++) { const t = process.hrtime.bigint(), r = await j(p, { token: shop.token }); ms.push(Number(process.hrtime.bigint() - t) / 1e6); expect(r.status === 200, label + ' status ' + r.status); }
  ms.sort((a, b) => a - b);
  const seen = label + ' median ' + ms[3].toFixed(1) + ' ms, max ' + ms[6].toFixed(1) + ' ms, budget ' + BUDGET_MS + ' ms';
  console.log('       time: ' + seen);
  expect(ms[6] <= BUDGET_MS, 'too slow: ' + seen);
  return seen;
}

(async () => {
  console.log('\n-- DRIFT 8 payables held (api #1464) on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const A = await shopA(), Hh = await newShop('h'), Bs = await newShop('b');
  let kumar = null, refB = null;
  await kase('PH-1', 'hand case: Payables 125000 + held 40000 (1 bill) = Overview To pay 165000 with the same held line; released: held 0, both 165000', async () => {
    kumar = await supplierOf(Hh, 'Kumar Traders');
    await purchase(Hh, kumar, '2026-10-01', 1000); refB = await purchase(Hh, kumar, '2026-10-05', 400); await purchase(Hh, kumar, '2026-10-10', 250);
    const held = await hold(Hh, kumar, refB, false);
    expect(held.status === 200, 'dispute refused: ' + held.status + ' ' + JSON.stringify(held.b).slice(0, 240));
    const f = await figures(Hh);
    expect(f.p.total_minor === 125000 && f.p.held_minor === 40000 && f.p.held_bills === 1, 'Payables: ' + JSON.stringify(f.page.payables && { total: f.p.total_minor, held: f.p.held_minor, bills: f.p.held_bills }));
    expect(f.t.minor === 165000 && f.t.held_minor === 40000 && f.t.held_bills === 1, 'Overview to_pay: ' + JSON.stringify(f.t));
    expect(f.t.minor === f.p.total_minor + f.p.held_minor, 'the two screens do not reconcile');
    expect((await j('/api/books/dues?side=supplier', { token: Hh.token })).b.payables === undefined, 'a page without finance=1 must carry no payables block');
    expect((await j('/api/books/dues?side=customer', { token: Hh.token })).b.payables === undefined, 'the customer page must carry no payables block');
    expect((await hold(Hh, kumar, refB, true)).status === 200, 'release refused');
    const g = await figures(Hh);
    expect(g.p.held_minor === 0 && g.p.held_bills === 0 && g.t.held_minor === 0 && g.p.total_minor === 165000 && g.t.minor === 165000, 'released: ' + JSON.stringify([g.p.total_minor, g.p.held_minor, g.t.minor, g.t.held_minor]));
    expect((await hold(Hh, kumar, refB, false)).status === 200, 'hold again refused');   /* leave H holding B for the isolation case */
  });
  await kase('PH-2', 'isolation: shop B sees held 0 and only its own figures; H keeps its 40000 held when B trades and holds a bill of its own', async () => {
    const before = await figures(Bs);
    expect(!before.p.held_minor && !before.t.held_minor && !before.t.minor && !(before.p.total_minor), 'B before it trades: ' + JSON.stringify([before.p.total_minor, before.p.held_minor, before.t]));
    const sup = await supplierOf(Bs, 'Bina Mills'); await purchase(Bs, sup, '2026-10-02', 300); const mine = await purchase(Bs, sup, '2026-10-03', 100);
    expect((await hold(Bs, sup, mine, false)).status === 200, 'B hold refused');
    const b = await figures(Bs);
    expect(b.p.total_minor === 30000 && b.p.held_minor === 10000 && b.p.held_bills === 1 && b.t.minor === 40000 && b.t.held_minor === 10000, 'B own figures: ' + JSON.stringify([b.p.total_minor, b.p.held_minor, b.p.held_bills, b.t.minor, b.t.held_minor]));
    const h = await figures(Hh);
    expect(h.p.total_minor === 125000 && h.p.held_minor === 40000 && h.p.held_bills === 1 && h.t.minor === 165000 && h.t.held_minor === 40000, 'H after B traded: ' + JSON.stringify([h.p.total_minor, h.p.held_minor, h.t.minor, h.t.held_minor]));
    const crossed = await hold(Bs, kumar, refB, true);   /* B tries to release H's held bill by id */
    expect(crossed.status >= 400, 'B released H\'s bill: ' + crossed.status);
    expect((await figures(Hh)).p.held_minor === 40000, 'H\'s held line moved after B\'s attempt');
  });
  await kase('PH-3', 'shop A (seeded): the Payables page and the Overview say the same held line, whole numbers, and Payables + held = To pay (no cheque out)', async () => {
    const f = await figures(A);
    expect(f.p.held_minor !== undefined && f.t.held_minor !== undefined, 'a held line is missing: ' + JSON.stringify([f.p.held_minor, f.t.held_minor]));
    expect(Number.isInteger(f.p.held_minor) && f.p.held_minor === f.t.held_minor && f.p.held_bills === f.t.held_bills, 'two readers disagree: ' + JSON.stringify([f.p.held_minor, f.p.held_bills, f.t.held_minor, f.t.held_bills]));
    return 'A: total ' + f.p.total_minor + ' held ' + f.p.held_minor + ' to_pay ' + f.t.minor;
  });
  await kase('PH-4', 'the Payables page and the Overview of shop A answer inside the budget of ' + BUDGET_MS + ' ms', async () => {
    const one = await timed(A, PAGE, 'GET /api/books/dues?side=supplier&finance=1 (shop A)'), two = await timed(A, VIEW, 'GET /api/books/overview?period=mtd (shop A)');
    return one + ' | ' + two;
  });
  finish('payables-held', process.env.PH_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
