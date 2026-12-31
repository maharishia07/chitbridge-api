'use strict';
/**
 * tests/books-shop-day-settle.realstack.cjs - money kept on account and settled, and a bill put on hold, are dated by the SHOP's day, never by UTC's.
 * The clock is SET to 2026-12-31T18:50:00Z: it is 1 January 2027 in Sydney (05:50), Auckland (07:50) and Kolkata (00:20).
 * HAND FIGURES (written before the run): a sale of 30.00 on account (20 Dec) · 30.00 received on 1 January on account · settled at once: the allocation's day is 2027-01-01 · a second bill put on hold: its status row's day is 2027-01-01.
 * The Sydney shop is on the cash basis, quarterly: BAS Jan-Mar 2027 G1 30.00, Oct-Dec 2026 G1 0.00.
 * The settling and the hold run in this process (the same writers the routes call, no date sent), so the set clock is the one they read.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/books-shop-day-settle.realstack.cjs   (a named SIT box the lane booked; the harness refuses anything else)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
process.env.SHOP_CLOCK_ALLOW = '1';
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const Books = require('../lib/books'), CLOCK = require('../lib/shop-clock');

const RUN = 'sd' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const MOMENT = '2026-12-31T18:50:00Z', DAY = '2027-01-01';
const SHOPS = [
  { tag: 'au', name: 'Sydney', country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'cash', period: 'quarterly' } },
  { tag: 'nz', name: 'Auckland', country: 'NZ', currency: 'NZD', fy_start_month: 4, timezone: 'Pacific/Auckland', tax: { registered: true, number: '49091850', scheme: 'regular' }, particulars: { basis: 'invoice', period: 'monthly' } },
  { tag: 'in', name: 'Kolkata', country: 'IN', currency: 'INR', fy_start_month: 4, timezone: 'Asia/Kolkata', tax: { registered: true, number: '29AAGCB7383J1Z4' }, particulars: { period: 'monthly' } },
];
const books = (token, path, body) => j('/api/books' + path, body === undefined ? { token } : { method: 'POST', token, body });
const boxOf = (answer, code) => { const row = (answer.boxes || []).find((b) => String(b.code) === code); return row ? Number(row.amount_minor != null ? row.amount_minor : row.value_minor) : 0; };
const chit = (tag) => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + tag;

(async () => {
  console.log('\n== the shop\'s day on money settled from account and on a held bill - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    let at = 0;
    for (const cfg of SHOPS) {
      const shopNo = ++at;
      await kase('DAY-' + cfg.country, cfg.name + ': settled and put on hold at ' + MOMENT + ' carry ' + DAY, async () => {
        const shop = await freshShop(RUN + cfg.tag, 'Shop day ' + cfg.name, cfg);
        ok(await books(shop.token, '/enable', {}), 'books on');
        await pg.query("UPDATE books_setting SET enabled_at = '2026-10-01T00:00:00Z' WHERE entity_id = $1", [shop.entity]);
        const made = ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: 'Buyer ' + cfg.tag + ' ' + RUN } }), 'the party').b.customer || {};
        const party = made.customer_identity_id || made.party_id || made.id;
        const sale = async (n) => {
          const r = await Books.postEntry(null, shop.entity, { type: 'sale_bill', date: '2026-12-20', currency: cfg.currency, party, source_chit_id: chit('00' + shopNo + n), by_rate: [{ rate: 0, taxable: 30, gst: 0 }], paid: {}, round_off: 0, source_ref: 'bill:' + RUN + ':' + cfg.tag + n });
          expect(r && !r.refused && !r.error, 'sale ' + n + ' not posted: ' + JSON.stringify(r).slice(0, 200));
          return (await pg.query("SELECT p.ref FROM party_item p JOIN journal_entry e ON e.entry_id = p.entry_id WHERE p.entity_id = $1 AND e.source_ref = $2 AND p.ref_kind = 'bill' AND p.ref = p.against_ref", [shop.entity, 'bill:' + RUN + ':' + cfg.tag + n])).rows[0].ref;
        };
        const first = await sale(1), second = await sale(2);
        const paid = ok(await j('/api/books/payments', { method: 'POST', token: shop.token, body: { party_id: party, direction: 'in', amount_minor: 3000, currency: cfg.currency, mode: 'bank', allocate: 'none', received_at: DAY, client_ref: RUN + ':' + cfg.tag + 'pay', acknowledge: true } }), 'received on account').b;
        const id = (paid.payment && paid.payment.payment_id) || paid.payment_id;
        expect(id, 'no payment id: ' + JSON.stringify(paid).slice(0, 200));
        CLOCK.set(MOMENT);
        try {
          const settled = await Books.postEntry(null, shop.entity, { type: 'allocation', party, side: 'customer', credit_ref: 'pay:' + id, payment_id: id, allocations: [{ against_ref: String(first), amount_minor: 3000 }], currency: cfg.currency });
          expect(settled && !settled.refused && !settled.error, 'not settled: ' + JSON.stringify(settled).slice(0, 200));
          const held = await Books.postEntry(null, shop.entity, { type: 'party_status', party, side: 'customer', against_ref: String(second), status: 'disputed', note: 'wrong price', currency: cfg.currency });
          expect(held && !held.refused && !held.error, 'not put on hold: ' + JSON.stringify(held).slice(0, 200));
        } finally {
          CLOCK.reset();
        }
        const rows = (await pg.query("SELECT ref_kind, doc_date::text AS day FROM party_item WHERE entity_id = $1 AND ref_kind IN ('allocation', 'status') ORDER BY ref_kind", [shop.entity])).rows;
        const days = (kind) => rows.filter((row) => row.ref_kind === kind).map((row) => row.day);
        const said = 'allocation ' + days('allocation').join(',') + ' · hold ' + days('status').join(',');
        expect(days('allocation').length > 0 && days('allocation').every((day) => day === DAY) && days('status').length > 0 && days('status').every((day) => day === DAY), said + ', hand ' + DAY + ' for both');
        if (cfg.country !== 'AU') return said;
        const g1 = async (on) => {
          const table = ok(await books(shop.token, '/returns?frequency=quarterly&on=' + on), 'periods').b;
          const period = (table.periods || []).find((p) => p.start <= on && on <= p.end);
          return boxOf(ok(await books(shop.token, '/returns?frequency=quarterly&period=' + encodeURIComponent(period.period)), 'BAS ' + on).b, 'G1');
        };
        const next = await g1('2027-01-15'), before = await g1('2026-11-15');
        expect(next === 3000 && before === 0, said + ' · G1 Jan-Mar ' + next + ' Oct-Dec ' + before + ', hand 3000 and 0');
        return said + ' · G1 ' + next + ' / ' + before;
      });
    }
  } finally {
    await pg.end();
  }
  finish('books-shop-day-settle');
})().catch((error) => { console.error(error); process.exit(1); });
