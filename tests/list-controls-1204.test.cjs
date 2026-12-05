// @guard
/* tests/list-controls-1204.test.cjs: sort, search and "all ids matching" for a list route (lib/list-controls.js, REQ-1133 section 14), the audience route's register row first.
 * CARD      28-platform-and-operations/page-limit
 * HAND CASES: (i) the ids out are exactly the rows that match q, in the asked order, each once; (ii) sort name, -name, owes_minor, last_visit order the rows and a missing value goes last either way, ties fall to the id so pages never wobble;
 * (iii) an unknown sort key is refused 422 SORT_NOT_ALLOWED in a sentence; (iv) a match above ID_LIST_MAX (5,000) is refused 422 TOO_MANY_TO_SELECT in a sentence and nothing is cut, exactly 5,000 passes; (v) q matches name or phone, case-insensitive,
 * trimmed, at most 100 characters; (vi) an empty list answers no ids and total 0; (vii) ids=1 and ids=true ask for ids, anything else does not; (viii) a route with no register row refuses any sort. Pure functions: no DB, no network. */
'use strict';
const assert = require('assert');
const LC = require('../lib/list-controls');
const ROUTE = 'GET /api/crm/segments/:key/audience';
let fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok  ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n      ' + e.message); } };
const row = (n, over) => Object.assign({ party_id: 'P' + String(n).padStart(5, '0'), name: (n % 2 ? 'Odd ' : 'Even ') + n, phone: '0400 000 ' + String(n).padStart(3, '0'), owes_minor: n * 100, late_days: n % 7, last_visit: n % 5 ? '2026-11-' + String(10 + (n % 18)).padStart(2, '0') : null, consent: n % 3 ? 'OK' : 'NO_CONSENT' }, over || {});
const rows = Array.from({ length: 40 }, (_, at) => row(at + 1));
const refused = (fn) => { try { fn(); } catch (e) { return e; } return null; };
t('the ids out are exactly the rows matching q, in the asked order, each once', () => {
  const kept = LC.apply(ROUTE, rows, { q: 'odd 1', sort: 'name' }), out = LC.idsOf(ROUTE, kept);
  assert.deepStrictEqual(out.ids, rows.filter((r) => /odd 1/i.test(r.name)).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0) || a.party_id.localeCompare(b.party_id)).map((r) => r.party_id));
  assert.strictEqual(out.total, out.ids.length); assert.strictEqual(new Set(out.ids).size, out.ids.length);
});
t('sort name, -name, owes_minor orders the rows; the id breaks ties', () => {
  assert.deepStrictEqual(LC.apply(ROUTE, rows, { sort: 'owes_minor' }).map((r) => r.owes_minor), rows.map((r) => r.owes_minor));
  assert.deepStrictEqual(LC.apply(ROUTE, rows, { sort: '-owes_minor' }).map((r) => r.owes_minor), rows.map((r) => r.owes_minor).reverse());
  const lateAsc = LC.apply(ROUTE, rows, { sort: 'late_days' });
  for (let at = 1; at < lateAsc.length; at++) assert.ok(lateAsc[at - 1].late_days < lateAsc[at].late_days || (lateAsc[at - 1].late_days === lateAsc[at].late_days && lateAsc[at - 1].party_id < lateAsc[at].party_id), 'ties fall to the id');
});
t('a missing value goes last whichever way the list runs', () => {
  const up = LC.apply(ROUTE, rows, { sort: 'last_visit' }), down = LC.apply(ROUTE, rows, { sort: '-last_visit' });
  assert.strictEqual(up[up.length - 1].last_visit, null); assert.strictEqual(down[down.length - 1].last_visit, null);
  assert.ok(up[0].last_visit !== null && down[0].last_visit !== null);
});
t('an unknown sort key is refused 422 SORT_NOT_ALLOWED in a sentence', () => {
  const e = refused(() => LC.sortOf(ROUTE, { sort: 'password' }));
  assert.ok(e && e.status === 422 && e.code === 'SORT_NOT_ALLOWED' && e.message === 'You cannot sort by that.');
  assert.ok(refused(() => LC.sortOf(ROUTE, { sort: '-nope' })));
});
t('a match above 5,000 is refused TOO_MANY_TO_SELECT in a sentence; exactly 5,000 passes; nothing is cut', () => {
  const big = Array.from({ length: LC.ID_LIST_MAX + 1 }, (_, at) => row(at + 1)), ok = big.slice(0, LC.ID_LIST_MAX);
  const e = refused(() => LC.idsOf(ROUTE, big));
  assert.ok(e && e.status === 422 && e.code === 'TOO_MANY_TO_SELECT' && /Too many to select at once \(5001\)\. Narrow the search\./.test(e.message));
  assert.strictEqual(LC.idsOf(ROUTE, ok).ids.length, 5000); assert.strictEqual(LC.ID_LIST_MAX, 5000);
});
t('q matches name or phone, any case, trimmed and at most 100 characters', () => {
  assert.ok(LC.apply(ROUTE, rows, { q: '  EVEN 4 ' }).every((r) => /even 4/i.test(r.name)));
  assert.deepStrictEqual(LC.apply(ROUTE, rows, { q: '0400 000 007' }).map((r) => r.party_id), ['P00007']);
  assert.strictEqual(LC.searchOf({ q: 'x'.repeat(300) }).length, 100); assert.strictEqual(LC.searchOf({}), ''); assert.strictEqual(LC.searchOf({ q: 5 }), '');
});
t('an empty list answers no ids and total 0', () => assert.deepStrictEqual(LC.idsOf(ROUTE, LC.apply(ROUTE, [], { q: 'x' })), { ids: [], total: 0 }));
t('ids=1 and ids=true ask for ids, anything else does not', () => {
  assert.ok(LC.wantsIds({ ids: '1' }) && LC.wantsIds({ ids: 'true' }));
  assert.ok(!LC.wantsIds({ ids: '0' }) && !LC.wantsIds({}) && !LC.wantsIds(null));
});
t('a route with no register row refuses any sort', () => assert.ok(refused(() => LC.sortOf('GET /api/nothing', { sort: 'name' }))));
console.log(fail ? fail + ' failed' : 'all ok');
process.exitCode = fail ? 1 : 0;
