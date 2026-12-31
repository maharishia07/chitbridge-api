'use strict';
/**
 * tests/books-owed-apart-today.realstack.cjs - ON REAL POSTGRES (api as cb_app, RLS on), an AU shop not registered for GST: "Customers owe you" on How we are doing keeps BOTH rules at once:
 * it stops at today, and what is owed is said apart from what was paid ahead.
 * OWNER     cb-accounting
 * RISK      money
 * Hand figures (written before any run, A$): customer A, a sale of 1,000.00 today; customer B, 100.00 paid ahead today, nothing bought; customer A, a sale of 5.00 dated tomorrow.
 *   OA-1 GET /api/books/overview to_collect: minor 90000 (net), owed_minor 100000, paid_ahead_minor 10000, over 1 party. The 5.00 of tomorrow is in none of them.
 *   OA-2 GET /api/books/dues side_net.customer says the same owed, paid ahead and net.
 * CARD 16-finance/receivables-and-payables
 */
const path = require('path');
const H = require('./lib/truth-harness.cjs');
const { ok, j, kase, expect, freshShop, finish } = H;
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const { RUN } = require('./lib/books-realdb.cjs');
const { shopDayAt } = require('./lib/shop-day.cjs');

let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(++seq).padStart(4, '0');
const idOf = (r) => { const x = (r.b || {}).customer || {}; const id = x.customer_identity_id || x.party_id || x.id; if (!id) throw new Error('no customer id in ' + JSON.stringify(r.b).slice(0, 300)); return id; };
const TODAY = shopDayAt(0, 'Australia/Sydney'), TOMORROW = shopDayAt(1, 'Australia/Sydney');

(async () => {
  console.log('\n-- owed apart, as it stands today - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const shop = await freshShop(RUN + 'oa', 'Owed apart today', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const customer = async (name) => idOf(ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: name + ' ' + RUN } }), 'customer ' + name));
  const sale = async (party, date, amount) => { const id = chitId(), r = await Books.postEntry(null, shop.entity, { type: 'sale_bill', date, currency: 'AUD', party, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id }); expect(r && !r.refused && !r.error, 'sale not posted: ' + JSON.stringify(r).slice(0, 200)); };
  const a = await customer('Owing A'), b = await customer('Ahead B');
  await sale(a, TODAY, 1000);
  ok(await j('/api/books/payments', { method: 'POST', token: shop.token, body: { party_id: b, direction: 'in', amount_minor: 10000, currency: 'AUD', mode: 'cash', allocate: 'oldest_first', received_at: TODAY, client_ref: RUN + '-b', acknowledge: ['same_again', 'just_settled', 'nothing_owed', 'excess'] } }), 'B pays 100.00 ahead');
  await sale(a, TOMORROW, 5);
  const HAND = { owed_minor: 100000, paid_ahead_minor: 10000, net: 90000 };
  await kase('OA-1', 'How we are doing: net 900.00, owed 1,000.00, paid ahead 100.00 apart; tomorrow is not in it', async () => {
    const tile = (await j('/api/books/overview?period=ytd', { token: shop.token })).b.to_collect;
    expect(tile && tile.minor === HAND.net && tile.owed_minor === HAND.owed_minor && tile.paid_ahead_minor === HAND.paid_ahead_minor && tile.parties === 1, 'overview to_collect is ' + JSON.stringify(tile));
  });
  await kase('OA-2', 'the Dues page says the same three figures for the customer side', async () => {
    const side = ((await j('/api/books/dues', { token: shop.token })).b.side_net || {}).customer;
    expect(side && side.net_minor === HAND.net && side.owed_minor === HAND.owed_minor && side.paid_ahead_minor === HAND.paid_ahead_minor, 'dues side_net.customer is ' + JSON.stringify(side));
  });
  finish('books-owed-apart-today', process.env.OS_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exitCode = 1; });
