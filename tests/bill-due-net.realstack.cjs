'use strict';
/**
 * tests/bill-due-net.realstack.cjs - DRIFT 8 dues.bill.due (api #1463) ON REAL POSTGRES as cb_app, RLS on: liveDueByRef's narrowed open-items statement.
 * The SQL under test is books-store.openItemsOfBills = books-open-items.rowsSql scoped `x.party_id IN (SELECT h.party_id FROM party_item h WHERE h.against_ref = ANY($2))`:
 * the open party items of the PARTIES that hold the asked bills, which books-engines.netOpen then nets (a receipt on account covers its own party's bills, oldest first).
 * The offline test (tests/one-figure-bill-due.test.cjs) answers that statement with a fake db; this runs the text.
 *
 * Fixture: shops made through the real doors (parties by /api/relationships, receipts by POST /api/books/payments, bills posted through the books' own door as the shop),
 * the CI seed (scripts/seed-local.cjs --demo-month, the Mayur shop = shop A) for a seeded-data check.
 *   BD-1 the PR's hand cases A-F, one party per case (INR, no tax; minor units):
 *        A  B1 1000.00, 300.00 allocated, a 200.00 receipt on account  -> live due 50000 (raw sum of the open items 70000)
 *        B  B2 1000.00, 300.00 allocated, 700.00 on account            -> 0
 *        C  B3 400.00 (older) and B4 500.00, one 600.00 on account     -> B3 0, B4 30000 (oldest first)
 *        D  B5 300.00, a 500.00 receipt on account                     -> 0 (the 200.00 over is an advance, never a negative due)
 *        E  another customer's B6 300.00: nobody else's receipt covers it -> 30000
 *        F  supplier bill 700.00 (the shop owes), a 200.00 advance paid on account -> 50000
 *   BD-2 isolation: shop B asking for shop H's refs (as itself, and with shop H's entity id under its own session) gets an empty answer, and the other way round
 *   BD-3 shop A (seeded): every bill it holds answers a whole number, never above the raw open sum, never below 0
 *   BD-4 volume: 10 customers x 10 bills (100 refs, a receipt on account each) in ONE call are exact and answer inside the time budget (printed)
 * Time budget: BUDGET_MS below (measured on the throwaway Postgres 16, 28 Nov 2026; the run prints median and max of 7 calls and fails above it).
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/bill-due-net.realstack.cjs
 * CARD 16-finance/collections-and-dues
 */
const path = require('path');
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const API = path.join(__dirname, '..');
const { withEntity } = require(path.join(API, 'db'));
const Books = require(path.join(API, 'lib', 'books')), Due = require(path.join(API, 'lib', 'books-bill-due'));
const BUDGET_MS = Number(process.env.BILL_DUE_BUDGET_MS || 150);
const RUN = 'bd' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const ACK = ['same_again', 'just_settled', 'excess', 'nothing_owed'];
let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(++seq).padStart(4, '0');
const idOf = (r, key) => { const x = (r.b || {})[key] || {}; const id = x[key + '_identity_id'] || x[key + '_entity_id'] || x.party_id || x.id; if (!id) throw new Error('no ' + key + ' id in ' + JSON.stringify(r.b).slice(0, 300)); return id; };
/** liveDueByRef as bill-steps calls it: inside withEntity (the session names the shop), asking for `asEntity` (default: the same shop) */
const liveOf = (shop, asEntity, refs) => withEntity(shop.entity, (h) => Due.liveDueByRef(h, asEntity || shop.entity, refs));
const obj = (map) => { const o = {}; map.forEach((v, k) => { o[k] = v; }); return o; };

async function newShop(tag) {
  const shop = await freshShop(RUN + tag, 'Bill due ' + tag, { tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  return shop;
}
const party = async (shop, kind, name) => idOf(ok(await j('/api/relationships/' + kind + 's', { method: 'POST', token: shop.token, body: { name: name + ' ' + RUN } }), kind), kind);
/** a credit sale (or a supplier bill) of `amount` rupees on `date`: the books' own door, a party, nothing paid; the ref a bill-steps row asks for is its source chit */
async function bill(shop, partyId, type, date, amount) {
  const id = chitId(), r = await Books.postEntry(null, shop.entity, { type, date, currency: 'INR', party: partyId, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id });
  expect(r && !r.refused && !r.error, type + ' ' + amount + ' not posted: ' + JSON.stringify(r).slice(0, 240));
  return id;
}
const pay = async (shop, partyId, direction, rupees, allocate) => ok(await j('/api/books/payments', { method: 'POST', token: shop.token, body: { party_id: partyId, direction, amount_minor: rupees * 100, currency: 'INR', mode: 'cash', allocate, acknowledge: ACK } }), 'payment');

(async () => {
  console.log('\n-- DRIFT 8 bill due (api #1463) on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  const Hh = await newShop('h'), Bs = await newShop('b');
  const refs = {};
  try {
    await kase('BD-1', 'hand cases A-F: the live due is net of the party\'s receipts on account (A 50000, B 0, C 0 + 30000, D 0, E 30000, F 50000); the raw sums differ', async () => {
      const ravi = await party(Hh, 'customer', 'Ravi'), beena = await party(Hh, 'customer', 'Beena'), charu = await party(Hh, 'customer', 'Charu'), deep = await party(Hh, 'customer', 'Deep'), anand = await party(Hh, 'customer', 'Anand'), mill = await party(Hh, 'supplier', 'Mill');
      refs.A = await bill(Hh, ravi, 'sale_bill', '2026-10-01', 1000); await pay(Hh, ravi, 'in', 300, 'oldest_first'); await pay(Hh, ravi, 'in', 200, 'none');
      refs.B = await bill(Hh, beena, 'sale_bill', '2026-10-02', 1000); await pay(Hh, beena, 'in', 300, 'oldest_first'); await pay(Hh, beena, 'in', 700, 'none');
      refs.C3 = await bill(Hh, charu, 'sale_bill', '2026-10-03', 400); refs.C4 = await bill(Hh, charu, 'sale_bill', '2026-10-04', 500); await pay(Hh, charu, 'in', 600, 'none');
      refs.D = await bill(Hh, deep, 'sale_bill', '2026-10-05', 300); await pay(Hh, deep, 'in', 500, 'none');
      refs.E = await bill(Hh, anand, 'sale_bill', '2026-10-06', 300);
      refs.F = await bill(Hh, mill, 'purchase_bill', '2026-10-07', 700); await pay(Hh, mill, 'out', 200, 'none');
      const live = obj(await liveOf(Hh, null, Object.values(refs)));
      const want = { [refs.A]: 50000, [refs.B]: 0, [refs.C3]: 0, [refs.C4]: 30000, [refs.D]: 0, [refs.E]: 30000, [refs.F]: 50000 };
      expect(Object.keys(want).every((k) => live[k] === want[k]) && Object.keys(live).length === 7, 'live ' + JSON.stringify(live) + ' want ' + JSON.stringify(want));
      const raw = (await pg.query('SELECT against_ref, sum(amount_minor)::bigint AS n FROM party_item WHERE entity_id = $1 AND against_ref = ANY($2) GROUP BY 1', [Hh.entity, [refs.A, refs.D]])).rows;
      const rawOf = (r) => Math.abs(Number((raw.find((x) => x.against_ref === r) || {}).n));
      expect(rawOf(refs.A) === 70000 && rawOf(refs.D) === 30000, 'the old raw per-bill sums should still read A 70000 and D 30000 (that is the drift): ' + JSON.stringify(raw));
    });
    await kase('BD-2', 'isolation: shop B gets an empty answer for shop H\'s refs, as itself and with H\'s entity id under its own session, and H for B\'s; neither moves', async () => {
      const mine = await bill(Bs, await party(Bs, 'customer', 'Bina'), 'sale_bill', '2026-10-01', 123);
      const all = Object.values(refs);
      const asB = await liveOf(Bs, null, all), crossed = await liveOf(Bs, Hh.entity, all), own = obj(await liveOf(Bs, null, [mine]));
      expect(asB.size === 0 && crossed.size === 0, 'B read H: ' + JSON.stringify([obj(asB), obj(crossed)]));
      expect(own[mine] === 12300, 'B own bill: ' + JSON.stringify(own));
      const againH = obj(await liveOf(Hh, null, all.concat([mine])));
      expect(againH[refs.A] === 50000 && againH[refs.C4] === 30000 && againH[mine] === undefined && Object.keys(againH).length === 7, 'H after B traded: ' + JSON.stringify(againH));
      const hOfB = await liveOf(Hh, Bs.entity, [mine]);
      expect(hOfB.size === 0, 'H read B\'s bill: ' + JSON.stringify(obj(hOfB)));
    });
    await kase('BD-3', 'shop A (seeded): every bill answers a whole number, never above its raw open sum, never below 0', async () => {
      const r = await pg.query("SELECT identity_id FROM identities WHERE identity_type = 'entity' AND display_name = 'Mayur Restaurant' ORDER BY created_at LIMIT 1");
      const A = { entity: r.rows[0] && r.rows[0].identity_id };
      expect(A.entity, 'no shop A: run scripts/seed-local.cjs --demo-month first');
      const rows = (await pg.query("SELECT against_ref, sum(amount_minor)::bigint AS raw FROM party_item WHERE entity_id = $1 AND against_ref IN (SELECT ref FROM party_item WHERE entity_id = $1 AND ref_kind = 'bill') GROUP BY 1", [A.entity])).rows;
      expect(rows.length > 0, 'shop A holds no bills on the party list');
      const live = await liveOf(A, null, rows.map((x) => x.against_ref));
      expect(live.size > 0, 'no answer for shop A\'s ' + rows.length + ' bills');
      for (const x of rows) if (live.has(x.against_ref)) {
        const v = live.get(x.against_ref);
        expect(Number.isInteger(v) && v >= 0 && v <= Math.abs(Number(x.raw)), 'bill ' + x.against_ref + ': live ' + v + ' raw ' + x.raw);
      }
      return live.size + ' of ' + rows.length + ' bills answered';
    });
    await kase('BD-4', 'volume: 100 refs over 10 customers in ONE call are exact and inside the budget of ' + BUDGET_MS + ' ms', async () => {
      const V = await newShop('v'), all = [], want = {};
      for (let c = 0; c < 10; c++) {
        const p = await party(V, 'customer', 'Vol' + c), mine = [];
        for (let b = 0; b < 10; b++) mine.push(await bill(V, p, 'sale_bill', '2026-09-' + String(1 + b).padStart(2, '0'), 100));   /* ten bills of 100.00, oldest first */
        await pay(V, p, 'in', 250 + c * 100, 'none');
        let left = (250 + c * 100) * 100; mine.forEach((ref) => { const take = Math.min(left, 10000); left -= take; want[ref] = 10000 - take; all.push(ref); });
      }
      const got = obj(await liveOf(V, null, all)), bad = all.filter((r) => got[r] !== want[r]);
      expect(bad.length === 0, bad.length + ' of 100 refs wrong, first: ' + (bad[0] && (bad[0] + ' got ' + got[bad[0]] + ' want ' + want[bad[0]])));
      const ms = [];
      for (let i = 0; i < 8; i++) { const t = process.hrtime.bigint(); await liveOf(V, null, all); ms.push(Number(process.hrtime.bigint() - t) / 1e6); }
      ms.shift(); ms.sort((a, b) => a - b);   /* the first call pays the plan and the pool */
      const seen = 'median ' + ms[3].toFixed(1) + ' ms, max ' + ms[6].toFixed(1) + ' ms, budget ' + BUDGET_MS + ' ms';
      console.log('       time: liveDueByRef (100 refs, 10 parties) ' + seen);
      expect(ms[6] <= BUDGET_MS, 'too slow: ' + seen);
      return seen;
    });
  } finally { await pg.end(); }
  finish('bill-due-net', process.env.BD_JSON);
  setTimeout(() => process.exit(process.exitCode || 0), 200);   /* the app's own pool (db.js) stays open */
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
