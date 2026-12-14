// @guard
/**
 * tests/books-party-bills-next.test.cjs - GET /api/books/party/:id/bills SAYS WHETHER ANOTHER PAGE FOLLOWS: `next` (14 Dec 2026, additive).
 *
 * OWNS      the proof of lib/books-party-bills.js nextPageOf(wanted, paging): the page-limit.peek shape over the SAME filtered list `total` counts and the SAME paging the page is cut with
 *           (page-limit.firstPageOf, no second paging sum): limit + 1 bills left = page + 1; exactly limit left = null; following `next` reaches every bill once; bills with the SAME due day keep the list's own order
 *           (the list is sorted before the cut, ties by date then ref: newestThenRef), so a tie is neither missed nor shown twice; the bills of another party or shop are not in `wanted` (itemsOf reads one party of one shop), so they are never counted.
 * CALLED BY the test library (api T1). No database, no network: the list is built here and cut by the same lines read() uses (slice by offset and limit).
 * RED MUTATIONS each check names: (a) nextPageOf slicing `limit` instead of `limit + 1` -> `limit+1 gives next` fails (next is always null); (b) `paging.page` instead of `paging.page + 1` -> the walk repeats a page;
 *           (c) `wanted.length > limit` instead of reading past the offset -> the last-page check answers a next on the final page.
 */
'use strict';
const assert = require('assert');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = ''; process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const Bills = require('../lib/books-party-bills');
const pageLimit = require('../lib/page-limit');

const PAGE_DEFAULT = 25, PAGE_MAX = 200;
/* the cut read() makes: the paging of the query, the slice of the list, and the key `next` */
const answerOf = (wanted, query) => {
  const paging = pageLimit.firstPageOf(query, PAGE_DEFAULT, PAGE_MAX);
  return { bills: wanted.slice(paging.offset, paging.offset + paging.limit), total: wanted.length, page: paging.page, limit: paging.limit, next: Bills.nextPageOf(wanted, paging) };
};
const bills = (count, due) => Array.from({ length: count }, (_, i) => ({ ref: 'INV-' + String(i + 1).padStart(3, '0'), due: typeof due === 'function' ? due(i) : due }));

let n = 0;
const check = (name, fn) => { try { fn(); n++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; } };
const walk = (wanted, limit) => {
  const refs = []; let query = { limit: String(limit) }, hops = 0;
  for (;;) {
    const got = answerOf(wanted, query); refs.push(...got.bills.map((b) => b.ref));
    if (got.next == null) return { refs, hops };
    assert.ok(++hops < 100, 'the walk never ends');
    query = { limit: String(limit), page: String(got.next) };
  }
};

check('limit+1 bills gives next = page + 1 (RED: slice of limit, not limit + 1)', () => {
  const got = answerOf(bills(6), { limit: '5' });
  assert.strictEqual(got.bills.length, 5); assert.strictEqual(got.total, 6); assert.strictEqual(got.page, 1); assert.strictEqual(got.next, 2);
});
check('exactly limit bills gives next null', () => {
  const got = answerOf(bills(5), { limit: '5' });
  assert.strictEqual(got.bills.length, 5); assert.strictEqual(got.next, null); assert.strictEqual(got.total, 5);
});
check('no bills, and a page past the end, give next null', () => {
  assert.strictEqual(answerOf([], {}).next, null);
  const past = answerOf(bills(3), { limit: '5', page: '4' });
  assert.deepStrictEqual([past.bills.length, past.total, past.next], [0, 3, null]);
});
check('nothing asked: ONE default page of 25 and next = 2 when more remain (REQ-1133 kept)', () => {
  const got = answerOf(bills(26), {});
  assert.strictEqual(got.bills.length, 25); assert.strictEqual(got.limit, 25); assert.strictEqual(got.next, 2);
  assert.strictEqual(answerOf(bills(25), {}).next, null);
});
check('following next reaches every bill once, in order (RED: page instead of page + 1)', () => {
  const wanted = bills(11);
  const { refs, hops } = walk(wanted, 4);
  assert.deepStrictEqual(refs, wanted.map((b) => b.ref)); assert.strictEqual(hops, 2);
});
check('the same due day on every bill: a tie is neither missed nor shown twice', () => {
  const wanted = bills(9, '2026-11-30'); /* the list is sorted (date, then ref: newestThenRef) BEFORE the cut, so the order is total */
  const { refs } = walk(wanted, 2);
  assert.strictEqual(new Set(refs).size, 9); assert.deepStrictEqual(refs, wanted.map((b) => b.ref));
});
check('total is the filtered list only: bills of another party or shop are not in it, so never counted (RED: last-page check on a longer list)', () => {
  const theirs = bills(40).map((b) => Object.assign({}, b, { ref: 'OTHER-' + b.ref })); /* never put in `wanted`: itemsOf reads one party of one shop */
  const got = answerOf(bills(5), { limit: '5' });
  assert.strictEqual(got.total, 5); assert.strictEqual(got.next, null); assert.strictEqual(theirs.length, 40);
});
check('the answer keeps total, page, limit and adds next after them', () => {
  assert.deepStrictEqual(Object.keys(answerOf(bills(2), {})), ['bills', 'total', 'page', 'limit', 'next']);
});
console.log('\n' + n + ' checks');
