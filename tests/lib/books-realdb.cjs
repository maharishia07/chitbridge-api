'use strict';
/**
 * tests/lib/books-realdb.cjs - the shared parts of the day book's real-Postgres steps (api #1462 sales_by_day, #1467 drcr_by_day, #1468 card_unsettled, #1469 entries_by_day): shops made through the real doors,
 * a cash sale posted through the books' own door as the shop (withEntity under cb_app, RLS on), the seeded Mayur shop signed in, and a timed read against a budget.
 * OWNS     one way to make shop A (the CI seed), a fresh shop with books on, one sale, one timing; nothing about what a column means.
 * CALLED BY tests/books-daybook-sales-day.realstack.cjs, tests/books-daybook-drcr-day.realstack.cjs (and any later day-book column that wants a real-Postgres step).
 */
const path = require('path');
const H = require('./truth-harness.cjs');
const { shopAEmail } = require('./run-target.cjs');   /* the seed's own shop A seat (data from the one target file, the seed script is never run from here) */
const Books = require(path.join(__dirname, '..', '..', 'lib', 'books'));
const { j, ok, expect, freshShop } = H;
const RUN = 'rd' + (Date.now() % 1e9).toString(36).padStart(6, '0');
let seq = 0;

/** a fresh IN shop, not tax-registered, books on */
async function newShop(tag) {
  const shop = await freshShop(RUN + tag, 'Day book ' + tag, { tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  return shop;
}
/**
 * the seeded demo shop (scripts/seed-local.cjs --demo-month): the ONE helper every real-Postgres step signs shop A in through.
 * WHY mode:'login' - a plain register is a REGISTRATION and counts against the per-address cap (REGISTER_PER_ADDRESS_MAX, 5 an hour, routes/signin.js askAddressCap); the seed and the earlier
 * steps spent four of the five, so the next step's ask was answered 429, the code the last sign-in spent was never remade, and the verify said SIGNIN_REFUSED (api #1467, #1469).
 * The owner's LOGIN is never counted and remakes the code. The seat is the seed's own spelling (run-target shopAEmail), never a typed copy.
 */
async function shopA() {
  const email = shopAEmail(H.TARGET.emailDomain);
  ok(await j('/api/entities/register', { method: 'POST', body: { email, mode: 'login' } }), 'shop A ask for a code (login mode, never counted)');
  const v = ok(await j('/api/entities/verify', { method: 'POST', body: { email, otp: H.ENTITY_OTP, device_id: process.env.CB_TEST_DEVICE } }), 'shop A sign-in (run scripts/seed-local.cjs --demo-month first)').b;
  return { token: v.token, entity: (v.entity && (v.entity.identity_id || v.entity.entity_id)) || (v.identity && v.identity.identity_id) };
}
/** one cash sale of `amount` (rupees, no tax) on `day`, a distinct source chit each call */
async function sale(shop, day, amount) {
  const n = ++seq, id = '00000000-0000-4000-8000-' + String(Date.now() % 1e8).padStart(8, '0') + String(n).padStart(4, '0');
  const r = await Books.postEntry(null, shop.entity, { type: 'sale_bill', date: day, currency: 'INR', party: null, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: { cash: amount }, round_off: 0, source_ref: 'bill:' + RUN + ':' + n });
  expect(r && !r.refused && !r.error, 'sale of ' + amount + ' on ' + day + ' not posted: ' + JSON.stringify(r).slice(0, 200));
  return r;
}
const daybook = (shop, from, to, extra) => j('/api/books/daybook?from=' + from + '&to=' + to + (extra || ''), { token: shop.token });
/** read `path` 7 times after a warm-up; print and fail when the slowest read is over `budgetMs`. Returns the text for the case's `seen`. */
async function timed(shop, pathAndQuery, budgetMs, label) {
  const ms = [];
  await j(pathAndQuery, { token: shop.token });   /* warm: the first read pays the plan and the pool */
  for (let i = 0; i < 7; i++) { const t = process.hrtime.bigint(), r = await j(pathAndQuery, { token: shop.token }); ms.push(Number(process.hrtime.bigint() - t) / 1e6); expect(r.status === 200, 'status ' + r.status); }
  ms.sort((a, b) => a - b);
  const seen = 'median ' + ms[3].toFixed(1) + ' ms, max ' + ms[6].toFixed(1) + ' ms, budget ' + budgetMs + ' ms';
  console.log('       time: ' + label + ' ' + seen);
  expect(ms[6] <= budgetMs, 'too slow: ' + seen);
  return seen;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
module.exports = { RUN, newShop, shopA, sale, daybook, timed, same };
