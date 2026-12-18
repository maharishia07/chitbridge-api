// @guard
/**
 * tests/crm-rows.test.cjs — the CRM's party read (lib/crm-rows.js): both list statements, narrowed to one party on request, never over another shop's rows.
 *
 * HAND: two shops' rows sit in the stand-in database. rows(shopA) returns only shopA's customers and suppliers (never shopB's); rows(shopA, { party }) returns just that
 * party's row on each list; a missing high-value table (42P01) does not fail the read — the segment falls back to the base segment (fail closed, never an error);
 * a shop with no walk-in rows reads empty and not truncated, and the read never invents one.
 * Offline, with the in-memory stand-in of tests/support/crm-stub.cjs.
 * CARD  11-crm-and-marketing/crm-parties
 */
'use strict';
const assert = require('assert');
const path = require('path');
const { make, row } = require('./support/crm-stub.cjs');
const t = make();
const P = (n) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const cs = (r) => Object.assign({}, r, { customer_type: 'entity', added_via: 'manual', txn_count: 2, last_txn_at: '2026-09-30T10:00:00Z', groups: [], segment: 'regular' });
let checks = 0;
const ok = (value, why) => { assert.ok(value, why); checks++; };
const eq = (actual, expected, why) => { assert.deepStrictEqual(actual, expected, why); checks++; };

(async () => {
  const rowsLib = require(path.join(__dirname, '..', 'lib', 'crm-rows.js'));
  const a = row({ party_id: P(1), display_name: 'Alpha', user_id: 'alpha' });
  const b = row({ party_id: P(2), display_name: 'Beta', user_id: 'beta' });
  const other = row({ party_id: P(3), display_name: 'Elsewhere', user_id: 'else' });
  t.data.cust = [cs(a), cs(b), cs(Object.assign({}, other, { owner: 'other-shop' }))];
  t.data.sup = [Object.assign({}, a, { supplier_list_id: 's1' })];
  t.data.walk = [];
  const owner = a.owner;
  const whole = await rowsLib.rows(owner, {});
  eq(whole.cust.map((x) => x.display_name).sort(), ['Alpha', 'Beta'], "only this shop's customers, never another shop's");
  eq(whole.sup.map((x) => x.display_name), ['Alpha'], 'the supplier list');
  eq([whole.walk, whole.truncated], [[], false], 'no walk-in invented, not truncated');
  const one = await rowsLib.rows(owner, { party: P(2) });
  eq(one.cust.map((x) => x.display_name), ['Beta'], 'narrowed to one party on the customer list');
  eq(one.sup, [], 'and that party is not on the supplier list');
  t.data.hvMissing = true;
  const fallback = await rowsLib.rows(owner, {});
  eq(fallback.cust.length, 2, 'a missing high-value table (42P01) falls back to the base segment: the read is never refused');
  ok(rowsLib.LIST_CAP === 5000, 'the list holds 5000 parties in memory');
  ok(typeof rowsLib.shopRule === 'function', 'the shop rule is exported');
  console.log('\n' + checks + ' checks');
  t.close();
})().catch((e) => { console.error(e); process.exitCode = 1; });
