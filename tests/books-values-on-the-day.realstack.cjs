'use strict';
/**
 * tests/books-values-on-the-day.realstack.cjs - ON REAL POSTGRES (api as cb_app, RLS on), an AU shop not registered for GST: a figure "as it stands today" leaves out what is dated later, and a month that ends
 * before the books start is not signed off.
 * OWNER     cb-accounting
 * RISK      money
 * Hand figures (written before any run, A$): a sale of 11.00 dated today and a sale of 5.00 dated tomorrow, both unpaid, one customer.
 *   VD-1 GET /api/books/overview to_collect = 1100 (the 5.00 of tomorrow is not owed yet), the trial balance's debtors on today
 *   VD-2 the accountant's list statement: profit of the quarter so far = 1100, as the P&L to today
 *   VD-3 POST /api/books/bank/statements for a month two years back = 422 BEFORE_BOOKS_START, nothing stored
 * CARD 16-finance/receivables-and-payables
 */
const path = require('path');
const H = require('./lib/truth-harness.cjs');
const { ok, j, kase, expect, freshShop, finish } = H;
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const Practice = require(path.join(__dirname, '..', 'lib', 'books-practice'));
const { CASH_ROLES } = require(path.join(__dirname, '..', 'lib', 'cash-roles'));
const { withEntity } = require(path.join(__dirname, '..', 'db'));
const { RUN } = require('./lib/books-realdb.cjs');
const { shopDayAt } = require('./lib/shop-day.cjs');

let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(++seq).padStart(4, '0');
const idOf = (r) => { const x = (r.b || {}).customer || {}; const id = x.customer_identity_id || x.party_id || x.id; if (!id) throw new Error('no customer id in ' + JSON.stringify(r.b).slice(0, 300)); return id; };
const TODAY = shopDayAt(0, 'Australia/Sydney'), TOMORROW = shopDayAt(1, 'Australia/Sydney');

(async () => {
  console.log('\n-- figures on the day, and a month before the books - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const shop = await freshShop(RUN + 'vd', 'Values on the day', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const party = idOf(ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: 'Later dated ' + RUN } }), 'customer'));
  const sale = async (date, amount) => { const id = chitId(), r = await Books.postEntry(null, shop.entity, { type: 'sale_bill', date, currency: 'AUD', party, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id }); expect(r && !r.refused && !r.error, 'sale not posted: ' + JSON.stringify(r).slice(0, 200)); };
  await sale(TODAY, 11); await sale(TOMORROW, 5);
  await kase('VD-1', 'the Overview To collect is 1100: what is dated tomorrow is not owed today', async () => {
    const tile = (await j('/api/books/overview?period=ytd', { token: shop.token })).b.to_collect;
    expect(tile && tile.minor === 1100, 'overview to_collect is ' + JSON.stringify(tile) + ', the hand figure is 1100');
  });
  await kase('VD-2', 'the accountant\'s list reads the quarter\'s profit up to today: 1100', async () => {
    const row = await withEntity(shop.entity, async (handle) => (await handle.query(Practice.statement(CASH_ROLES, false), [shop.entity, TODAY, '2000-01-01T00:00:00Z', TODAY])).rows[0]);
    expect(Number(row.profit_quarter_minor) === 1100, 'profit_quarter_minor is ' + row.profit_quarter_minor + ', the hand figure is 1100');
  });
  await kase('VD-3', 'a month two years back, before the books start, is not signed off: 422 BEFORE_BOOKS_START', async () => {
    const accounts = (await j('/api/books/accounts', { token: shop.token })).b;
    const bank = (accounts.accounts || accounts.rows || accounts).find((one) => one.role === 'bank');
    const from = (Number(TODAY.slice(0, 4)) - 2) + '-03-01', to = (Number(TODAY.slice(0, 4)) - 2) + '-03-31';
    const answer = await j('/api/books/bank/statements', { method: 'POST', token: shop.token, body: { account: bank.code, period_from: from, period_to: to, opening_minor: 0, closing_bank_minor: 0, closing_books_minor: 0, difference_minor: 0, exceptions_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: 'a'.repeat(24) } });
    expect(answer.status === 422 && answer.b.code === 'BEFORE_BOOKS_START', 'answer ' + answer.status + ' ' + JSON.stringify(answer.b).slice(0, 300));
  });
  finish('books-values-on-the-day', process.env.OS_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exitCode = 1; });
