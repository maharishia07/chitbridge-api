'use strict';
/**
 * tests/books-dues-periods.realstack.cjs - ON REAL POSTGRES (api as cb_app, RLS on): the by-period column of what customers owe is the Dues page's own age totals on that day, in AUD, INR, AED and NZD.
 * OWNER     cb-accounting
 * RISK      money
 * Hand figures (written before any run): one customer, a sale of 11.00 and a sale of 220.00 dated today, both unpaid, per country = 23100 minor in its own currency.
 *   DP-<country> GET /api/books/dues?count=2&by=month: the last column's customer totals equal aged_totals.customer of the same answer, and its total is 23100
 * CARD 16-finance/receivables-and-payables
 */
const path = require('path');
const assert = require('assert');
const H = require('./lib/truth-harness.cjs');
const { ok, j, kase, expect, freshShop, finish } = H;
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const { RUN } = require('./lib/books-realdb.cjs');
const { shopDayAt } = require('./lib/shop-day.cjs');

let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(++seq).padStart(4, '0');
const idOf = (r) => { const x = (r.b || {}).customer || {}; const id = x.customer_identity_id || x.party_id || x.id; if (!id) throw new Error('no customer id in ' + JSON.stringify(r.b).slice(0, 300)); return id; };
const SHOPS = [['AU', 'AUD', 'Australia/Sydney', 7], ['IN', 'INR', 'Asia/Kolkata', 4], ['AE', 'AED', 'Asia/Dubai', 1], ['NZ', 'NZD', 'Pacific/Auckland', 4]];

(async () => {
  console.log('\n-- dues by period: the page\'s own totals in four currencies - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  for (const [country, currency, timezone, fy] of SHOPS) {
    const shop = await freshShop(RUN + 'dp' + country, 'Dues periods ' + country, { country, currency, fy_start_month: fy, timezone, tax: { registered: false } });
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on ' + country);
    const party = idOf(ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: 'Owing ' + country + ' ' + RUN } }), 'customer ' + country));
    const day = shopDayAt(0, timezone);
    for (const amount of [11, 220]) {
      const id = chitId(), r = await Books.postEntry(null, shop.entity, { type: 'sale_bill', date: day, currency, party, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id });
      expect(r && !r.refused && !r.error, 'sale not posted: ' + JSON.stringify(r).slice(0, 200));
    }
    await kase('DP-' + country, 'the last month\'s column is the page\'s own age totals, 23100 ' + currency, async () => {
      const got = (await j('/api/books/dues?count=2&by=month', { token: shop.token })).b;
      const columns = (got.by_period && got.by_period.columns) || [];
      const last = columns[columns.length - 1];
      expect(last && last.customer, 'no column: ' + JSON.stringify(got.by_period).slice(0, 300));
      assert.deepStrictEqual(last.customer, got.aged_totals.customer);
      expect(Number(last.customer.balance_minor) === 23100, 'total ' + JSON.stringify(last.customer).slice(0, 200) + ', the hand figure is 23100');
    });
  }
  finish('books-dues-periods', process.env.OS_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exitCode = 1; });
