// @guard
/**
 * CARD  11-crm-and-marketing/parties-one-record-timeline-interactions
 * tests/crm-parties-q-merged-hidden.test.cjs - GET /api/crm/parties?q= never returns a party that was merged into another (merged_into) or hidden (hidden_at) (reviewer, 15 Dec 2026).
 *
 * HAND: three parties all match q "zeta": one live, one merged into it, one hidden: only the live one comes back. The same holds with ?limit=4 and with paging over six live parties:
 *   the dropped rows (merged and hidden, named to sort FIRST) take no place of a live one, so the pages together hold every live party once, and total counts live parties only.
 * GUARD: lib/crm.js assemble() live(): take out `if (row.merged_into)` or `if (row.hidden_at) return false` and the matching case goes red.
 * Offline (tests/support/crm-stub.cjs: the real router and lib/crm over an in-memory stand-in). Run: node tests/crm-parties-q-merged-hidden.test.cjs
 */
'use strict';
const assert = require('assert');
const { make, row } = require('./support/crm-stub.cjs');
const t = make();
const P = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const cs = (r) => Object.assign({}, r, { customer_type: 'entity', added_via: 'manual', txn_count: 4, last_txn_at: '2026-09-30T10:00:00Z', groups: [], segment: 'regular' });
const named = (n, name, extra) => cs(Object.assign(row({ party_id: P(n), display_name: name, user_id: 'zeta' + n, party_no: 'P-' + String(n).padStart(4, '0') }), extra || {}));
let pass = 0;
const ita = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n      ')); process.exitCode = 1; } };
const names = (body) => body.parties.map((p) => p.display_name);

(async () => {
  await ita('one live, one merged into it, one hidden, all matching q: only the live one comes back (total 1)', async () => {
    t.data.cust = [named(1, 'Zeta Live'), named(2, 'Zeta Merged', { merged_into: P(1) }), named(3, 'Zeta Hidden', { hidden_at: '2026-10-01T00:00:00Z' })];
    t.data.sup = []; t.data.walk = [];
    const r = await t.get('/parties?q=zeta');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(names(r.body), ['Zeta Live']);
    assert.strictEqual(r.body.total, 1); assert.strictEqual(r.body.count, 1);
  });
  await ita('six live parties with a merged and a hidden one that sort first: limit=4 gives 4 live, page 2 the other 2, nothing dropped is counted', async () => {
    const live = [4, 5, 6, 7, 8, 9].map((n) => named(n, 'Zeta Live ' + n));
    t.data.cust = [named(20, 'Aaa Zeta Merged', { merged_into: P(4) }), named(21, 'Aaa Zeta Hidden', { hidden_at: '2026-10-01T00:00:00Z' })].concat(live);
    const first = await t.get('/parties?q=zeta&limit=4&page=1'), second = await t.get('/parties?q=zeta&limit=4&page=2');
    assert.strictEqual(first.status, 200); assert.strictEqual(second.status, 200);
    assert.strictEqual(first.body.parties.length, 4, 'a dropped row did not take a place on page 1');
    assert.strictEqual(second.body.parties.length, 2);
    assert.strictEqual(first.body.total, 6); assert.strictEqual(second.body.total, 6);
    const all = names(first.body).concat(names(second.body)).sort();
    assert.deepStrictEqual(all, ['Zeta Live 4', 'Zeta Live 5', 'Zeta Live 6', 'Zeta Live 7', 'Zeta Live 8', 'Zeta Live 9']);
    assert.ok(!all.some((one) => /Merged|Hidden/.test(one)));
    assert.strictEqual(first.body.next, 2); assert.strictEqual(second.body.next, null);
  });
  await ita('a q that matches only the merged and the hidden party returns nothing (they are not listed under any search)', async () => {
    t.data.cust = [named(30, 'Yodel Merged', { merged_into: P(31) }), named(32, 'Yodel Hidden', { hidden_at: '2026-10-01T00:00:00Z' }), named(31, 'Other')];
    const r = await t.get('/parties?q=yodel');
    assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.body.parties, []); assert.strictEqual(r.body.total, 0);
  });
  console.log('crm-parties-q-merged-hidden: ' + pass + ' ok');
  t.close();
})();
