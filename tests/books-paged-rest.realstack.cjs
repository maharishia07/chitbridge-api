'use strict';
/**
 * tests/books-paged-rest.realstack.cjs — ?page= MOVES THE ROWS on the Day book, the Ledger and the cheque list, and the tax ledger pages only its rows, on REAL Postgres through the real routes (14 Dec 2026).
 *
 * owns: the proof of the SQL an offline test cannot prove: lib/books-store.js pageAfterOf (the row-number cursor of page N-1: ACC-316), chequesPage (LIMIT/OFFSET and the window count in one statement)
 *       and routes/tax.js GET /ledger (ACC-291: only `rows` is paged; output, net and count are the whole month's). Same set-up as tests/books-paged-reads.realstack.cjs (tests/lib/truth-harness.cjs).
 * FLOW  fresh IN shops A, B and C (books on). Every write goes through a route; the database is not touched.
 * HAND-COMPUTED  shop A: 12 manual entries E1..E12, each Dr debtors (one customer) · Cr sales of 1000 x i minor (i = 1..12: the whole is 78000), created in this order with these days:
 *       E1 12-05 · E2 12-01 · E3 12-03 · E4 12-01 · E5 12-04 · E6 12-02 · E7 12-03 · E8 12-05 · E9 12-01 · E10 12-03 · E11 12-02 · E12 12-03.
 *       The Day book reads (posting_date, entry_no): 12-01 E2 E4 E9 · 12-02 E6 E11 · 12-03 E3 E7 E10 E12 · 12-04 E5 · 12-05 E1 E8 (five days, ties inside four of them), so the order is
 *       E2 E4 E9 E6 E11 | E3 E7 E10 E12 E5 | E1 E8 and limit 5 gives pages of 5, 5, 2; page 4 is empty and says total 12.
 *   DB-1  pages 1 2 3 of limit 5 are exactly the 12 narrations once each, in the order above, and equal the pages reached by following `next`; page 4 is empty with total 12.
 *   DB-2  the same with a filter on (from 12-02 to 12-03 = E6 E11 E3 E7 E10 E12): limit 4 gives 4 then 2, total 6, page 3 empty with total 6.
 *   LG-1  GET /ledger/debtors limit 5: page 1 ends at running 2000+4000+9000+6000+11000 = 32000; page 2 opens at page_opening_minor 32000 (= page 1's closing running) and ends at 32000+3000+7000+10000+12000+5000 = 69000;
 *         page 3 holds E1 E8 and ends at 69000+1000+8000 = 78000; total 12 on each page.
 *   CQ-1  shop C: 5 cheques received 12-01..12-05 (100001..100005), newest first: limit 2 → [100005 100004] [100003 100002] [100001], total 5, next 2 · 3 · null; page 4 is empty with total 5.
 *   TX-1  shop C: 3 counter bills in this month: GET /api/tax/ledger?limit=2 holds 2 rows of total 3 (next 2), page 2 holds 1; output, itc, net and count are EQUAL on every page and equal the unpaged answer's (the whole month).
 *   ISO-1 shop B (3 entries on the same days, narrations B-1..B-3) never appears in A's Day book or Ledger, and A's totals stay 12.
 * CARD 16-finance/books-and-ledgers
 * Run: API_BASE=http://127.0.0.1:<port> (the harness refuses anything but local or a named SIT box); listed in tests/realstack-exempt.json until the integration job names it.
 */
const H = require('./lib/truth-harness.cjs');
const { shopToday } = require('./lib/shop-day.cjs');
const { j, ok, kase, skip, expect, freshShop, finish } = H;

const RUN = 'prs' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const NOT_REGISTERED = { tax: { registered: false } };
let phoneN = Date.now() % 1e7;
const DAYS = ['2026-12-05', '2026-12-01', '2026-12-03', '2026-12-01', '2026-12-04', '2026-12-02', '2026-12-03', '2026-12-05', '2026-12-01', '2026-12-03', '2026-12-02', '2026-12-03'];
const EXPECT_ORDER = [2, 4, 9, 6, 11, 3, 7, 10, 12, 5, 1, 8];
const WHOLE = { from: '2026-12-01', to: '2026-12-05' };

async function customer(shop, tag) {
  const r = ok(await j('/api/crm/walk-ins/add', { method: 'POST', token: shop.token, body: { name: 'PRS ' + tag + ' ' + RUN, phone: '6' + String(1e7 + (phoneN++ % 9e6)).slice(-8) } }), 'party').b;
  return r.party_id || (r.party && r.party.party_id) || r.id;
}
async function booksShop(tag) {
  const shop = await freshShop(RUN + tag, 'Paged rest ' + tag, NOT_REGISTERED);
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const chart = ok(await j('/api/books/accounts', { token: shop.token }), 'accounts').b.accounts;
  shop.roles = { debtors: String(chart.find((a) => a.role === 'debtors').code), sales: String(chart.find((a) => a.role === 'sales').code) };
  shop.party = await customer(shop, tag);
  return shop;
}
/** an entry: Dr debtors (the customer) · Cr sales of `minor`, on `day` */
async function entry(shop, narration, day, minor) {
  const body = { narration, date: day, lines: [{ code: shop.roles.debtors, dr_minor: minor, party_id: shop.party }, { code: shop.roles.sales, cr_minor: minor }] };
  return ok(await j('/api/books/entries', { method: 'POST', token: shop.token, body }), 'entry ' + narration);
}
const query = (parts) => Object.entries(parts).filter(([, value]) => value != null).map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&');
const daybook = async (shop, parts) => ok(await j('/api/books/daybook?' + query(parts), { token: shop.token }), 'daybook ' + JSON.stringify(parts)).b;
const ledger = async (shop, parts) => ok(await j('/api/books/ledger/debtors?' + query(parts), { token: shop.token }), 'ledger ' + JSON.stringify(parts)).b;
const noteOf = (page) => page.entries.map((item) => item.narration);

(async () => {
  console.log('\n══ paged rest · daybook · ledger · cheques · tax ledger · ' + RUN + ' ══\n');
  const A = await booksShop('a'), B = await booksShop('b'), C = await booksShop('c');
  for (let i = 1; i <= 12; i++) await entry(A, RUN + '-A' + i, DAYS[i - 1], i * 1000);
  for (let i = 1; i <= 3; i++) await entry(B, RUN + '-B' + i, DAYS[i], i * 700);
  const A_ORDER = EXPECT_ORDER.map((i) => RUN + '-A' + i);

  await kase('DB-1', 'limit 5: pages 1 2 3 are exactly the 12 entries once each, in (date, entry_no) order, equal to following next; page 4 is empty with total 12', async () => {
    const byPage = [];
    for (const page of [1, 2, 3]) byPage.push(await daybook(A, Object.assign({ limit: 5, page }, WHOLE)));
    expect(JSON.stringify(byPage.map((p) => p.entries.length)) === '[5,5,2]', 'page sizes ' + JSON.stringify(byPage.map((p) => p.entries.length)) + ' (expected 5,5,2)');
    const asked = byPage.flatMap(noteOf);
    expect(new Set(asked).size === 12, 'none twice, none missing: ' + asked.length + ' rows, ' + new Set(asked).size + ' distinct');
    expect(JSON.stringify(asked) === JSON.stringify(A_ORDER), 'order was ' + asked.map((n) => n.slice(-3)).join(' ') + ' (expected E' + EXPECT_ORDER.join(' E') + ')');
    expect(byPage.every((p) => p.total === 12) && byPage.map((p) => p.page).join() === '1,2,3', 'total 12 and page echoed on each page');
    const followed = []; let after = null;
    for (let hop = 0; hop < 6; hop++) {
      const p = await daybook(A, Object.assign({ limit: 5 }, WHOLE, after ? { after } : {}));
      followed.push(...noteOf(p));
      if (!p.next) break;
      after = p.next;
    }
    expect(JSON.stringify(followed) === JSON.stringify(asked), 'following next gives the same rows in the same order as ?page=');
    const past = await daybook(A, Object.assign({ limit: 5, page: 4 }, WHOLE));
    expect(past.entries.length === 0 && past.total === 12 && past.page === 4, 'page 4: ' + past.entries.length + ' rows, total ' + past.total);
  });

  await kase('DB-2', 'the same with a filter on (12-02 to 12-03): limit 4 → 4 then 2, total 6; page 3 empty with total 6', async () => {
    const range = { from: '2026-12-02', to: '2026-12-03' };
    const one = await daybook(A, Object.assign({ limit: 4, page: 1 }, range)), two = await daybook(A, Object.assign({ limit: 4, page: 2 }, range)), three = await daybook(A, Object.assign({ limit: 4, page: 3 }, range));
    const want = [6, 11, 3, 7, 10, 12].map((i) => RUN + '-A' + i);
    expect(JSON.stringify(noteOf(one).concat(noteOf(two))) === JSON.stringify(want), 'rows ' + noteOf(one).concat(noteOf(two)).map((n) => n.slice(-3)).join(' ') + ' (expected E6 E11 E3 E7 E10 E12)');
    expect(one.total === 6 && two.total === 6 && two.entries.length === 2, 'total 6, page 2 holds 2');
    expect(three.entries.length === 0 && three.total === 6, 'page 3: ' + three.entries.length + ' rows, total ' + three.total);
  });

  await kase('LG-1', 'Ledger of debtors, limit 5: page 2 opens where page 1 closed (32000), page 3 ends at 78000; total 12', async () => {
    const pages = [];
    for (const page of [1, 2, 3]) pages.push(await ledger(A, Object.assign({ limit: 5, page }, WHOLE)));
    const lastRunning = (p) => p.lines[p.lines.length - 1].running_minor;
    expect(pages.every((p) => p.total === 12) && JSON.stringify(pages.map((p) => p.lines.length)) === '[5,5,2]', 'sizes ' + JSON.stringify(pages.map((p) => p.lines.length)) + ', totals ' + pages.map((p) => p.total));
    expect(lastRunning(pages[0]) === 32000, 'page 1 closes at ' + lastRunning(pages[0]) + ' (expected 2000+4000+9000+6000+11000 = 32000)');
    expect(pages[1].page_opening_minor === lastRunning(pages[0]) && pages[1].page_opening_minor === 32000, 'page 2 opens at ' + pages[1].page_opening_minor + ' (expected page 1\'s closing, 32000)');
    expect(lastRunning(pages[1]) === 69000 && pages[2].page_opening_minor === 69000 && lastRunning(pages[2]) === 78000, 'page 2 ends ' + lastRunning(pages[1]) + ', page 3 opens ' + pages[2].page_opening_minor + ' and ends ' + lastRunning(pages[2]) + ' (expected 69000, 69000, 78000)');
    expect(pages.every((p) => p.closing_minor === 78000), 'the range\'s closing is 78000 on every page');
  });

  await kase('ISO-1', 'shop B\'s entries (B-1..B-3) never appear in A\'s Day book or Ledger, and A stays at 12', async () => {
    const all = await daybook(A, Object.assign({ limit: 100 }, WHOLE));
    expect(all.total === 12 && noteOf(all).every((n) => n.startsWith(RUN + '-A')), 'A holds ' + all.total + ' entries, all its own');
    const bBook = await daybook(B, Object.assign({ limit: 100 }, WHOLE));
    expect(bBook.total === 3 && noteOf(bBook).every((n) => n.startsWith(RUN + '-B')), 'B holds its own 3 only: ' + bBook.total);
    const bLedger = await ledger(B, Object.assign({ limit: 2, page: 2 }, WHOLE));
    expect(bLedger.total === 3 && bLedger.lines.length === 1, 'B\'s ledger page 2 of limit 2 holds 1 of 3: ' + bLedger.total + '/' + bLedger.lines.length);
  });

  await kase('CQ-1', 'shop C: 5 cheques, limit 2 → [100005 100004] [100003 100002] [100001], total 5, next 2 · 3 · null; page 4 empty with total 5', async () => {
    for (let n = 1; n <= 5; n++) {
      ok(await j('/api/books/payments', { method: 'POST', token: C.token, body: { party_id: C.party, direction: 'in', amount_minor: 1000 * n, currency: 'INR', mode: 'cheque', cheque_no: String(100000 + n), received_at: '2026-12-0' + n } }), 'cheque ' + n);
    }
    const page = async (number) => ok(await j('/api/books/cheques?limit=2&page=' + number, { token: C.token }), 'cheques page ' + number).b;
    const [one, two, three, four] = [await page(1), await page(2), await page(3), await page(4)];
    const numbers = (p) => p.cheques.map((row) => row.cheque_no);
    expect(JSON.stringify([numbers(one), numbers(two), numbers(three)]) === JSON.stringify([['100005', '100004'], ['100003', '100002'], ['100001']]), 'pages ' + JSON.stringify([numbers(one), numbers(two), numbers(three)]));
    expect([one, two, three].every((p) => p.total === 5) && one.next === 2 && two.next === 3 && three.next === null, 'total/next ' + JSON.stringify([one, two, three].map((p) => [p.total, p.next])));
    expect(four.cheques.length === 0 && four.total === 5 && four.next === null, 'page 4: ' + four.cheques.length + ' rows, total ' + four.total);
    const whole = ok(await j('/api/books/cheques', { token: C.token }), 'cheques whole').b;
    expect(whole.cheques.length === 5 && whole.total === 5 && whole.limit === 200 && whole.next === null, 'nothing asked: the whole list of 5 on one page of 200');
  });

  await kase('TX-1', 'shop C: 3 counter bills this month: tax ledger limit 2 → rows 2 then 1 of total 3; output, itc, net and count equal on every page and to the unpaged answer', async () => {
    const product = ok(await j('/api/products', { method: 'POST', token: C.token, body: { item_data: { name: 'PRS tea ' + RUN, unit: 'piece', price: 100 } } }), 'product').b.item;
    const p = { id: product.item_id, name: 'PRS tea ' + RUN, unit: 'piece', price: 100 };
    for (let n = 1; n <= 3; n++) ok(await j('/api/chits/send', { method: 'POST', token: C.token, body: H.bill(RUN + '-T' + n, [[p, n]], { billedAt: new Date().toISOString() }) }), 'bill ' + n);
    const month = shopToday().slice(0, 7); /* the shop's own day, never the UTC one */
    const get = async (extra) => ok(await j('/api/tax/ledger?month=' + month + (extra ? '&' + extra : ''), { token: C.token }), 'tax ledger ' + extra).b;
    const whole = await get('');
    if (!whole.total) return skip('TX-1', 'tax ledger rows paged', 'the month holds no tax rows for this shop (the bills left no tax chit): nothing to page');
    const one = await get('limit=2'), two = await get('limit=2&page=2');
    expect(one.rows.length === Math.min(2, whole.total) && one.total === whole.total && one.limit === 2 && one.page === 1, 'page 1: ' + one.rows.length + ' of ' + one.total);
    expect(whole.total > 2 ? one.next === 2 && two.rows.length === whole.total - 2 && two.next === null : one.next === null, 'next ' + one.next + ', page 2 holds ' + two.rows.length);
    const figures = (a) => JSON.stringify([a.output, a.itc, a.net, a.count]);
    expect(figures(one) === figures(whole) && figures(two) === figures(whole), 'output, itc, net and count are the whole month\'s on every page: ' + figures(one) + ' vs ' + figures(whole));
    expect(whole.total === 3 || whole.total === whole.count, 'rows total ' + whole.total + ' (3 bills sent; count ' + whole.count + ')');
  });

  finish('books-paged-rest');
})().catch((e) => {
  console.error('FATAL', e.stack || e);
  process.exit(1);
});
