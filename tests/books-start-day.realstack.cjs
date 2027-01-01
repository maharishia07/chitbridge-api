'use strict';
/**
 * tests/books-start-day.realstack.cjs - the start day chosen at Switch on is judged BEFORE anything is written, and the stored day is the chosen one.
 * HAND (written before the run), for a shop of each country, its own financial year (AU from 1 July, IN and NZ from 1 April, AE from 1 January):
 *   the day before the year's first day -> 422 BOOKS_START_DATE, the books stay off, no year is laid
 *   a day after today                   -> 422 BOOKS_START_DATE, the same
 *   the year's first day                -> 200, GET /api/books/backfill says that day; pressed again -> 200, the same day
 *   no day                              -> 200, the stored day is the shop's today
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/books-start-day.realstack.cjs   (a named SIT box the lane booked)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const hooks = require('../lib/books-hooks');

const RUN = 'bs' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const SHOPS = [
  { tag: 'au', country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' } },
  { tag: 'in', country: 'IN', currency: 'INR', fy_start_month: 4, timezone: 'Asia/Kolkata', tax: { registered: false, number: null, scheme: null } },
  { tag: 'ae', country: 'AE', currency: 'AED', fy_start_month: 1, timezone: 'Asia/Dubai', tax: { registered: false, number: null, scheme: null } },
  { tag: 'nz', country: 'NZ', currency: 'NZD', fy_start_month: 4, timezone: 'Pacific/Auckland', tax: { registered: false, number: null, scheme: null } },
];
const shift = (day, days) => new Date(Date.parse(day + 'T12:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const yearStart = (today, month) => { const year = Number(today.slice(0, 4)), now = Number(today.slice(5, 7)); return (now >= month ? year : year - 1) + '-' + String(month).padStart(2, '0') + '-01'; };

(async () => {
  console.log('\n== the day the books start, judged before a write - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  const call = async (path, opts) => { const reply = await j(path, opts); return Object.assign(reply, { s: reply.status }); }; /* the harness answers { status, b } */
  try {
    for (const cfg of SHOPS) {
      const today = hooks.dayOf(new Date(), cfg.timezone), first = yearStart(today, cfg.fy_start_month);
      const enable = (shop, body) => call('/api/books/enable', { method: 'POST', token: shop.token, body });
      const left = async (shop) => {
        const on = (await pg.query('SELECT COUNT(*)::int AS n FROM books_setting WHERE entity_id = $1 AND enabled', [shop.entity])).rows[0].n;
        const years = (await pg.query('SELECT COUNT(*)::int AS n FROM fiscal_period WHERE entity_id = $1', [shop.entity])).rows[0].n;
        return 'on ' + on + ' · periods ' + years;
      };
      const stored = async (shop) => ok(await j('/api/books/backfill', { token: shop.token }), 'the start day').b.start_day;
      await kase('START-' + cfg.country, 'refused days leave nothing; the year\'s first day is stored; twice is once', async () => {
        const shop = await freshShop(RUN + cfg.tag, 'Start ' + cfg.country, cfg);
        const before = await enable(shop, { start_date: shift(first, -1) }), future = await enable(shop, { start_date: shift(today, 2) });
        const nothere = await enable(shop, { start_date: first.slice(0, 4) + '-11-99' }), rolled = await enable(shop, { start_date: first.slice(0, 4) + '-11-31' }); /* days that do not exist */
        const codes = [before, future, nothere, rolled].map((answer) => answer.s + ' ' + (answer.b && answer.b.code));
        const after = await left(shop);
        expect(codes.every((code) => code === '422 BOOKS_START_DATE') && after === 'on 0 · periods 0', 'before ' + codes[0] + ' · future ' + codes[1] + ' · left ' + after);
        const chosen = await enable(shop, { start_date: first }), again = await enable(shop, { start_date: first });
        const day = await stored(shop);
        expect(chosen.s === 200 && again.s === 200 && day === first, 'chosen ' + chosen.s + ' · again ' + again.s + ' · stored ' + day + ', hand ' + first);
        return codes.join(' · ') + ' · stored ' + day;
      });
      await kase('EMPTY-' + cfg.country, 'no day is today', async () => {
        const shop = await freshShop(RUN + cfg.tag + 'e', 'Start empty ' + cfg.country, cfg);
        const pressed = await enable(shop, {});
        const day = await stored(shop);
        expect(pressed.s === 200 && day === today, pressed.s + ' · stored ' + day + ', hand ' + today);
        return 'stored ' + day;
      });
    }
  } finally {
    await pg.end();
  }
  finish('books-start-day');
})().catch((error) => { console.error(error); process.exit(1); });
