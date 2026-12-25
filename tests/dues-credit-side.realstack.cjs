'use strict';
/**
 * tests/dues-credit-side.realstack.cjs - DUES-CREDIT-SIDE-1 ON REAL POSTGRES (api as cb_app, RLS on), an AU shop: a customer who paid MORE than the bill is in credit - the shop owes THEM -
 * and must not be listed or counted among those who owe.
 * OWNER     cb-finance
 * RISK      money
 * Hand figures (written before any run, A$, minor units): customer X: a sale of 11.00, then 20.00 received (settles the bill, 9.00 stays on account) -> balance -900 ("you owe A$9.00");
 * customer Y: a sale of 11.00, nothing paid -> +1100; customer W: a sale of 220.00, nothing paid -> +22000. The shop's debtors total is 22000 + 1100 - 900 = 22200.
 *   CS-1 GET /api/books/dues side_groups: rcv (To collect) = 2 parties, 23100 (the two who owe); cadv (customers paid ahead) = 1 party, -900; adv 0; pay 0; the heads add to total_minor 22200
 *   CS-2 the row of X carries balance_minor -900, owes_now false, balance_words "you owe ..." (never "they owe you"); ?owing=1 lists Y and W only
 *   CS-3 paging with a minus: limit=1 followed by `next` reaches all 3 parties once, and their balances add to total_minor 22200
 *   CS-4 GET /api/books/overview to_collect = the same To collect head and the balance sheet customers: 23100 over 2 parties, 900 paid ahead beside it (ACC-577); the net 22200 stays in the Dues header and the trial balance
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/dues-credit-side.realstack.cjs
 * CARD 16-finance/receivables-and-payables
 */
const path = require('path');
const H = require('./lib/truth-harness.cjs');
const { ok, j, kase, expect, freshShop, finish } = H;
const Books = require(path.join(__dirname, '..', 'lib', 'books'));
const { RUN } = require('./lib/books-realdb.cjs');

let seq = 0;
const chitId = () => '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(++seq).padStart(4, '0');
const idOf = (r) => { const x = (r.b || {}).customer || {}; const id = x.customer_identity_id || x.party_id || x.id; if (!id) throw new Error('no customer id in ' + JSON.stringify(r.b).slice(0, 300)); return id; };
const ACK = ['same_again', 'just_settled', 'nothing_owed', 'excess'];
const { shopDayAt } = require('./lib/shop-day.cjs'); /* the shop's own day (this shop is Australia/Sydney), never the UTC day (tzsweep) */
const DAY = shopDayAt(-1, 'Australia/Sydney');

(async () => {
  console.log('\n-- dues: a customer in credit (DUES-CREDIT-SIDE-1) on real Postgres - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const shop = await freshShop(RUN + 'cs', 'Dues credit side', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const customer = async (name) => idOf(ok(await j('/api/relationships/customers', { method: 'POST', token: shop.token, body: { name: name + ' ' + RUN } }), 'customer ' + name));
  const sale = async (party, amount) => { const id = chitId(), r = await Books.postEntry(null, shop.entity, { type: 'sale_bill', date: DAY, currency: 'AUD', party, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id }); expect(r && !r.refused && !r.error, 'sale not posted: ' + JSON.stringify(r).slice(0, 200)); };
  const x = await customer('Credit X'), y = await customer('Owing Y'), w = await customer('Owing W');
  await sale(x, 11); await sale(y, 11); await sale(w, 220);
  ok(await j('/api/books/payments', { method: 'POST', token: shop.token, body: { party_id: x, direction: 'in', amount_minor: 2000, currency: 'AUD', mode: 'cash', allocate: 'oldest_first', received_at: DAY, client_ref: RUN + '-x', acknowledge: ACK } }), 'X pays 20.00');
  const read = async (query) => (await j('/api/books/dues' + (query || ''), { token: shop.token })).b;
  let answer = null;
  await kase('CS-1', 'side_groups: To collect = 2 parties 23100, customers paid ahead = 1 party -900, the heads add to total_minor 22200', async () => {
    answer = await read();
    const heads = answer.side_groups || {};
    expect(answer.total_minor === 22200, 'total_minor ' + answer.total_minor + ', the hand figure is 22200');
    expect(heads.rcv && heads.rcv.count === 2 && heads.rcv.total_minor === 23100, 'To collect (rcv) is ' + JSON.stringify(heads.rcv) + ', the hand figure is 2 parties, 23100');
    expect(heads.cadv && heads.cadv.count === 1 && heads.cadv.total_minor === -900, 'customers paid ahead (cadv) is ' + JSON.stringify(heads.cadv) + ', the hand figure is 1 party, -900');
    const sum = Object.keys(heads).reduce((total, key) => total + heads[key].total_minor, 0);
    expect(sum === answer.total_minor, 'the heads add to ' + sum + ', total_minor is ' + answer.total_minor);
  });
  await kase('CS-2', 'the row of X: -900, owes_now false, words "you owe"; ?owing=1 lists Y and W only', async () => {
    const row = (answer.parties || []).find((party) => String(party.party_id) === String(x));
    expect(row, 'no row for X in ' + (answer.parties || []).length + ' rows');
    expect(row.balance_minor === -900 && row.owes_now === false, 'X row ' + JSON.stringify({ b: row.balance_minor, owes_now: row.owes_now }));
    expect(/^you owe /.test(String(row.balance_words)), 'balance_words is "' + row.balance_words + '"');
    const owing = (await read('?owing=1')).parties.map((party) => String(party.party_id)).sort();
    expect(owing.join() === [String(y), String(w)].sort().join(), 'owing list ' + owing.length + ' parties: ' + owing.join());
  });
  await kase('CS-3', 'paging with a minus: limit=1 and `next` reach the 3 parties once; their balances add to total_minor', async () => {
    const seen = []; let after = null, guard = 0, total = null;
    do {
      const page = await read('?limit=1' + (after ? '&after=' + after : ''));
      total = page.total_minor; seen.push(...page.parties); after = page.next; guard++;
    } while (after && guard < 10);
    const ids = seen.map((party) => String(party.party_id));
    expect(seen.length === 3 && new Set(ids).size === 3, 'paged ' + seen.length + ' rows, ' + new Set(ids).size + ' different');
    const sum = seen.reduce((t, party) => t + Number(party.balance_minor || 0), 0);
    expect(sum === total && total === 22200, 'rows add to ' + sum + ', total_minor ' + total + ', the hand figure is 22200');
  });
  await kase('CS-4', 'ACC-577: the Overview To collect is the balance sheet customers, 23100 over the 2 who owe; the 900 X paid ahead stands beside it, never taken off', async () => {
    const view = (await j('/api/books/overview?period=ytd', { token: shop.token })).b, tile = view && view.to_collect;
    const sheet = (await j('/api/books/bs', { token: shop.token })).b;
    const of = (list, role) => (list || []).filter((line) => line.role === role).reduce((total, line) => total + line.amount_minor, 0);
    expect(tile && tile.minor === 23100 && tile.parties === 2, 'overview to_collect is ' + JSON.stringify(tile) + ', the hand figure is 22000 + 1100 = 23100 over 2 parties');
    expect(tile.ahead_minor === 900, 'paid ahead beside the tile is ' + tile.ahead_minor + ', X paid 9.00 more than the bill');
    expect(of(sheet.assets, 'debtors') === tile.minor && of(sheet.liabilities, 'customer_advance') === tile.ahead_minor, 'the sheet says ' + of(sheet.assets, 'debtors') + ' owed and ' + of(sheet.liabilities, 'customer_advance') + ' deposits');
  });
  await kase('CS-4b', 'ACC-577, an entry dated next week: F pays 5.00 ahead today and is billed 5.00 dated next week; today F is paid ahead and owes nothing', async () => {
    const f = await customer('Ahead F');
    ok(await j('/api/books/payments', { method: 'POST', token: shop.token, body: { party_id: f, direction: 'in', amount_minor: 500, currency: 'AUD', mode: 'cash', allocate: 'oldest_first', received_at: DAY, client_ref: RUN + '-f', acknowledge: ACK } }), 'F pays 5.00 ahead');
    const posted = await Books.postEntry(null, shop.entity, { type: 'sale_bill', date: shopDayAt(7, 'Australia/Sydney'), currency: 'AUD', party: f, source_chit_id: chitId(), by_rate: [{ rate: 0, taxable: 5 }], paid: {}, round_off: 0, source_ref: 'future:' + RUN });
    expect(posted && !posted.refused && !posted.error, 'the dated-ahead sale was not posted: ' + JSON.stringify(posted).slice(0, 200));
    const tile = (await j('/api/books/overview?period=ytd', { token: shop.token })).b.to_collect;
    expect(tile.minor === 23100 && tile.ahead_minor === 1400, 'today: To collect ' + tile.minor + ' and paid ahead ' + tile.ahead_minor + ', the hand figures are 23100 and 900 + 500');
  });
  /* a second fresh shop: a credit of exactly 0 and a party on BOTH lists (hand figures, A$ minor units): Z a sale of 11.00 paid in full 11.00 = 0, no row; B a sale of 11.00 to it and a purchase of 20.00 from the SAME party = net -900 */
  const two = await freshShop(RUN + 'c2', 'Dues credit side two', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: two.token }), 'books on (two)');
  const mine = async (name) => idOf(ok(await j('/api/relationships/customers', { method: 'POST', token: two.token, body: { name: name + ' ' + RUN } }), 'customer ' + name));
  const entry = async (type, party, amount) => { const id = chitId(), r = await Books.postEntry(null, two.entity, { type, date: DAY, currency: 'AUD', party, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id }); expect(r && !r.refused && !r.error, type + ' not posted: ' + JSON.stringify(r).slice(0, 200)); };
  const z = await mine('Exact Z'), both = await mine('Both B');
  await entry('sale_bill', z, 11); await entry('sale_bill', both, 11); await entry('purchase_bill', both, 20);
  ok(await j('/api/books/payments', { method: 'POST', token: two.token, body: { party_id: z, direction: 'in', amount_minor: 1100, currency: 'AUD', mode: 'cash', allocate: 'oldest_first', received_at: DAY, client_ref: RUN + '-z', acknowledge: ACK } }), 'Z pays 11.00');
  await kase('CS-5', 'a credit of exactly 0 has no row; a customer AND supplier with net -900 is under To pay, never paid ahead', async () => {
    const got = (await j('/api/books/dues', { token: two.token })).b, heads = got.side_groups || {};
    expect(!(got.parties || []).some((party) => String(party.party_id) === String(z)), 'Z (balance 0) has a row: ' + JSON.stringify((got.parties || []).find((party) => String(party.party_id) === String(z))));
    const row = (got.parties || []).find((party) => String(party.party_id) === String(both));
    expect(row && row.balance_minor === -900, 'B row ' + JSON.stringify(row && { side: row.side, balance_minor: row.balance_minor }));
    expect(heads.pay && heads.pay.count === 1 && heads.pay.total_minor === -900 && heads.cadv.count === 0 && heads.rcv.count === 0, 'heads ' + JSON.stringify(heads) + ', the hand figures: pay 1 party -900, cadv 0, rcv 0');
    expect(got.total_minor === -900, 'total_minor ' + got.total_minor + ', the hand figure is -900');
  });
  finish('dues-credit-side', process.env.OS_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
