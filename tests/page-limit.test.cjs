'use strict';
/**
 * page-limit.test.cjs — ⭐ LIM2 (W1-PLAT): THE ONE PAGER, every rule it enforces (DISCIPLINES §7, middleware/lib row).
 *
 *   limitOf   absent → default · above the max → the max · not a number → the default · 0 or negative → 1
 *   pageOf    a whole number ≥ 1
 *   pageArgs  not asked = every row (limit null, offset 0, page 1) · asked = the clamp + the offset · page alone asks · limit alone asks
 *   pageOut   not asked → the whole list, total = its length, limit = total · asked → the slice, total = the whole · a page past the end
 *             → an empty page with the true total · an already-cut page keeps its rows and the statement's total · a non-list → []
 *
 * Offline: no database, no server. Run: node tests/page-limit.test.cjs
 */
const assert = require('assert'), path = require('path');
const PL = require(path.join(__dirname, '..', 'lib', 'page-limit'));

let n = 0, fail = 0;
const ok = (what, fn) => { n++; try { fn(); console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const ROWS = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ id: i }));

console.log('\nTHE ONE PAGER — lib/page-limit\n');

ok('limitOf: absent → default · above the max → the max · not a number → the default · 0 and negative → 1', () => {
  assert.strictEqual(PL.limitOf(undefined, 20, 200), 20);
  assert.strictEqual(PL.limitOf('1000000', 20, 200), 200);
  assert.strictEqual(PL.limitOf('abc', 20, 200), 20);
  assert.strictEqual(PL.limitOf('0', 20, 200), 1);
  assert.strictEqual(PL.limitOf('-5', 20, 200), 1);
});
ok('pageOf: a whole number ≥ 1', () => {
  assert.strictEqual(PL.pageOf('-3'), 1); assert.strictEqual(PL.pageOf('7'), 7); assert.strictEqual(PL.pageOf(undefined), 1); assert.strictEqual(PL.pageOf('2.9'), 2);
});
/* W2-RAIL R2: pageArgs also answers `max` (the route's ceiling) and `capped` (the caller asked for more than it) — the cap words' facts */
ok('pageArgs: nothing asked → every row (limit null = LIMIT NULL, offset 0, page 1), not capped', () => {
  assert.deepStrictEqual(PL.pageArgs({}, 50, 200), { asked: false, page: 1, limit: null, offset: 0, max: 200, capped: false });
  assert.deepStrictEqual(PL.pageArgs(undefined, 50, 200), { asked: false, page: 1, limit: null, offset: 0, max: 200, capped: false });
  assert.strictEqual(PL.WHOLE_LIST, null);
});
ok('pageArgs: asked → the clamp and the offset (page 3 of 200 → offset 400; ?limit=1000000 never beats the max — and says capped)', () => {
  assert.deepStrictEqual(PL.pageArgs({ limit: '1000000', page: '3' }, 50, 200), { asked: true, page: 3, limit: 200, offset: 400, max: 200, capped: true });
});
ok('pageArgs: ?page alone asks (default size) · ?limit alone asks (page 1) — neither capped', () => {
  assert.deepStrictEqual(PL.pageArgs({ page: '2' }, 50, 200), { asked: true, page: 2, limit: 50, offset: 50, max: 200, capped: false });
  assert.deepStrictEqual(PL.pageArgs({ limit: '10' }, 50, 200), { asked: true, page: 1, limit: 10, offset: 0, max: 200, capped: false });
});
ok('capOf / pageOut: a cut list says so (capped + cap_note); a whole list carries nothing (W2-RAIL R2)', () => {
  const asked500 = PL.pageArgs({ limit: '500' }, 20, 200);
  assert.deepStrictEqual(PL.capOf(asked500, 200, 900), { capped: true, cap_note: 'Showing 200 of 900. Narrow the search, or load the next page.' });
  assert.deepStrictEqual(PL.capOf(asked500, 200, null), { capped: true, cap_note: 'A page shows at most 200. Load the next page for more.' });
  assert.deepStrictEqual(PL.capOf(asked500, 3, 3), {});
  assert.deepStrictEqual(PL.capOf(PL.pageArgs({ limit: '50' }, 20, 200), 50, 900), {});
  const cut = PL.pageOut('items', ROWS.slice(0, 2), PL.pageArgs({}, 50, 200), 7);
  assert.strictEqual(cut.capped, true); assert.strictEqual(cut.limit, 2); assert.strictEqual(cut.total, 7);
  assert.deepStrictEqual(Object.keys(PL.pageOut('items', ROWS, PL.pageArgs({}, 50, 200))).sort(), ['items', 'limit', 'page', 'total']);
});
ok('pageOut: not asked → the whole list under its key, total = length, page 1, limit = total', () => {
  const out = PL.pageOut('items', ROWS, PL.pageArgs({}, 50, 200));
  assert.deepStrictEqual(Object.keys(out).sort(), ['items', 'limit', 'page', 'total']);
  assert.strictEqual(out.items.length, 7); assert.strictEqual(out.total, 7); assert.strictEqual(out.page, 1); assert.strictEqual(out.limit, 7);
});
ok('pageOut: asked → the slice, total = the whole (page 2 of 3 → rows 4..6)', () => {
  const out = PL.pageOut('items', ROWS, PL.pageArgs({ page: '2', limit: '3' }, 50, 200));
  assert.deepStrictEqual(out.items.map((r) => r.id), [4, 5, 6]); assert.strictEqual(out.total, 7); assert.strictEqual(out.page, 2); assert.strictEqual(out.limit, 3);
});
ok('pageOut: a page past the end → an empty page with the true total (the end-of-list marker)', () => {
  const out = PL.pageOut('items', ROWS, PL.pageArgs({ page: '9', limit: '3' }, 50, 200));
  assert.deepStrictEqual(out.items, []); assert.strictEqual(out.total, 7); assert.strictEqual(out.page, 9);
});
ok('pageOut: the statement already cut (total given) → rows kept as they are, total = the statement\'s count', () => {
  const out = PL.pageOut('items', ROWS.slice(0, 3), PL.pageArgs({ page: '2', limit: '3' }, 50, 200), '1234');
  assert.strictEqual(out.items.length, 3); assert.strictEqual(out.total, 1234); assert.strictEqual(out.limit, 3);
});
ok('pageOut: an empty list and a non-list both answer [] with total 0 — never "nothing"', () => {
  assert.deepStrictEqual(PL.pageOut('items', [], PL.pageArgs({}, 50, 200)), { items: [], total: 0, page: 1, limit: 0 });
  assert.deepStrictEqual(PL.pageOut('items', null, PL.pageArgs({ limit: '5' }, 50, 200)), { items: [], total: 0, page: 1, limit: 5 });
});

/* ── the rest of the module's exports (helper-test lane, 14 Dec 2026): hand-counted from the what-lines in lib/page-limit.js. Each names the one-line change that turns it red. ── */
ok('limitOf: always a whole number in [1, max] - a default above the max is clamped to it, "" and "2.9" read as the default and 2, 0.5 reads 0 and clamps to 1 (RED if: Math.min(max, ..) is dropped, or parseInt becomes Number)', () => {
  assert.strictEqual(PL.limitOf(undefined, 500, 200), 200);
  assert.strictEqual(PL.limitOf('', 20, 200), 20);
  assert.strictEqual(PL.limitOf('2.9', 20, 200), 2);
  assert.strictEqual(PL.limitOf(0.5, 20, 200), 1);
  assert.strictEqual(PL.limitOf(200, 20, 200), 200);
});
ok('pageOf never passes the last page the pager serves (10000): a 20-digit page is 10000, "0" and text are 1 (RED if: pageOf stops clamping to bounds.PAGE_MAX)', () => {
  assert.strictEqual(PL.pageOf('99999999999999999999'), 10000);
  assert.strictEqual(PL.pageOf('0'), 1);
  assert.strictEqual(PL.pageOf('abc'), 1);
});
ok('offsetOf: a whole number from 0 - negative and text are 0, 40 is 40, a 20-digit offset is clamped to 10000 x 200 = 2000000 (RED if: the clamp or the floor at 0 is removed)', () => {
  assert.strictEqual(PL.offsetOf('-5'), 0);
  assert.strictEqual(PL.offsetOf('abc'), 0);
  assert.strictEqual(PL.offsetOf('40'), 40);
  assert.strictEqual(PL.offsetOf('99999999999999999999'), 2000000);
});
ok('firstPageOf: NOTHING asked still means ONE default page (asked true, page 1, limit = the default, offset 0); ?limit=500 is capped to 200 and says so; ?page=3 of 50 is offset 100 (RED if: firstPageOf passes the query on unchanged, which would answer every row)', () => {
  assert.deepStrictEqual(PL.firstPageOf({}, 50, 200), { asked: true, page: 1, limit: 50, offset: 0, max: 200, capped: false });
  assert.deepStrictEqual(PL.firstPageOf(undefined, 50, 200), { asked: true, page: 1, limit: 50, offset: 0, max: 200, capped: false });
  assert.deepStrictEqual(PL.firstPageOf({ limit: '500' }, 50, 200), { asked: true, page: 1, limit: 200, offset: 0, max: 200, capped: true });
  assert.deepStrictEqual(PL.firstPageOf({ page: '3' }, 50, 200), { asked: true, page: 3, limit: 50, offset: 100, max: 200, capped: false });
});
ok('peek: the statement read limit + 1 rows - 5 rows at limit 3 keep 3, more true, next = the key of the last kept row (3); exactly 3 or fewer say more false, next null (RED if: `<=` becomes `<`, or the key is taken from the extra row)', () => {
  assert.deepStrictEqual(PL.peek(ROWS.slice(0, 5), 3, (row) => row.id), { rows: ROWS.slice(0, 3), more: true, next: 3 });
  assert.deepStrictEqual(PL.peek(ROWS.slice(0, 3), 3, (row) => row.id), { rows: ROWS.slice(0, 3), more: false, next: null });
  assert.deepStrictEqual(PL.peek(ROWS.slice(0, 2), 3, (row) => row.id), { rows: ROWS.slice(0, 2), more: false, next: null });
});
ok('peek: no key reader gives next null (more still true), and a non-list is an empty page, never a throw (RED if: the typeof keyOf guard is removed, or a null list is read as .length)', () => {
  assert.deepStrictEqual(PL.peek(ROWS.slice(0, 5), 3), { rows: ROWS.slice(0, 3), more: true, next: null });
  assert.deepStrictEqual(PL.peek(null, 3, (row) => row.id), { rows: [], more: false, next: null });
});
const SPEC = { alias: { limit: 'marks_limit', before: 'marks_before' }, noPage: ['page', 'offset'], say: (word) => 'say ' + word, codes: { before: 'BEFORE_CODE', limit: 'LIMIT_CODE' } };
const refuse = (message, code, status) => Object.assign(new Error(message), { code, status });
const wordsOf = (query) => { try { return PL.standardWords(query, SPEC, refuse); } catch (error) { return { threw: error.message, code: error.code, status: error.status }; } };
ok('standardWords: a standard word fills the list\'s own name (limit 5 -> marks_limit 5), the same value in both is fine, nothing is mutated, no query is {} (RED if: the copy to the own name is removed)', () => {
  const asked = { limit: '5' };
  assert.deepStrictEqual(wordsOf(asked), { limit: '5', marks_limit: '5' });
  assert.deepStrictEqual(asked, { limit: '5' });
  assert.deepStrictEqual(wordsOf({ limit: '5', marks_limit: '5' }), { limit: '5', marks_limit: '5' });
  assert.deepStrictEqual(wordsOf(undefined), {});
});
ok('standardWords: a word sent twice with two values is REFUSED 400 with the word\'s own code (limit 5 vs marks_limit 7) (RED if: the String() comparison is dropped, so the second value silently wins)', () => {
  assert.deepStrictEqual(wordsOf({ limit: '5', marks_limit: '7' }), { threw: 'Send ONE of limit and marks_limit, or the same value in both.', code: 'LIMIT_CODE', status: 400 });
  assert.deepStrictEqual(wordsOf({ before: 'y', marks_before: 'x' }), { threw: 'Send ONE of before and marks_before, or the same value in both.', code: 'BEFORE_CODE', status: 400 });
});
ok('standardWords: a paging word the list cannot honour (page, offset) is REFUSED with spec.say(word) and the before-code; a blank one is not (RED if: noPage is ignored, or a blank "" counts as sent)', () => {
  assert.deepStrictEqual(wordsOf({ page: '2' }), { threw: 'say page', code: 'BEFORE_CODE', status: 400 });
  assert.deepStrictEqual(wordsOf({ offset: '0' }), { threw: 'say offset', code: 'BEFORE_CODE', status: 400 });
  assert.deepStrictEqual(wordsOf({ page: '' }), { page: '' });
});

/* W2-CRM: totalOf — the window count (total_rows on every row); an empty page past the end asks again for one row; page 1 empty = 0 without asking */
(async () => {
  let asked = 0;
  const again = async () => { asked++; return [{ total_rows: 42 }]; };
  const counted = ROWS.slice(0, 3).map((r) => Object.assign({ total_rows: 42 }, r));
  try {
    assert.strictEqual(await PL.totalOf(counted, PL.pageArgs({ page: '1', limit: '3' }, 50, 200), again), 42); assert.strictEqual(asked, 0);
    assert.strictEqual(await PL.totalOf([], PL.pageArgs({ page: '9', limit: '3' }, 50, 200), again), 42, 'a page past the end re-asks'); assert.strictEqual(asked, 1);
    assert.strictEqual(await PL.totalOf([], PL.pageArgs({}, 50, 200), again), 0, 'page 1 empty = an empty set, nothing asked'); assert.strictEqual(asked, 1);
    assert.strictEqual(await PL.totalOf([{ total_rows: 'x' }], PL.pageArgs({}, 50, 200)), 0, 'a count that is not a number answers 0, never NaN');
    assert.strictEqual(PL.TOTAL_COLUMN, 'total_rows');
    n++; console.log('  ok  totalOf: first row · past the end re-asks · page 1 empty = 0 · never NaN');
  } catch (e) { fail++; console.log('  FAIL totalOf\n      ' + e.message); }
  /* keysetAll: 5 rows, pages of 2. Read to the end = 3 reads after null · 2 · 4; capped at 2 pages = 4 rows and more; exactly 4 rows = a third, empty read and nothing more */
  const readerOf = (rows, seen) => async (after) => { seen.push(after); return { rows: rows.filter((row) => after === null || row.id > after).slice(0, 2) }; };
  try {
    let seen = [];
    assert.deepStrictEqual(await PL.keysetAll(readerOf(ROWS.slice(0, 5), seen), { size: 2, pages: 20, key: 'id' }), { rows: ROWS.slice(0, 5), more: false }); assert.deepStrictEqual(seen, [null, 2, 4]);
    seen = [];
    assert.deepStrictEqual(await PL.keysetAll(readerOf(ROWS.slice(0, 5), seen), { size: 2, pages: 2, key: 'id' }), { rows: ROWS.slice(0, 4), more: true }); assert.deepStrictEqual(seen, [null, 2]);
    seen = [];
    assert.deepStrictEqual(await PL.keysetAll(readerOf(ROWS.slice(0, 4), seen), { size: 2, pages: 20, key: 'id' }), { rows: ROWS.slice(0, 4), more: false }); assert.deepStrictEqual(seen, [null, 2, 4]);
    n++; console.log('  ok  keysetAll: to the end · the page cap says more · a full last page asks once more');
  } catch (e) { fail++; console.log('  FAIL keysetAll\n      ' + e.message); }
  console.log('\n' + n + ' checks' + (fail ? ', ' + fail + ' FAILED' : ''));
  if (fail) process.exitCode = 1;
})();
