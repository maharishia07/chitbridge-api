#!/usr/bin/env node
// @guard
/** tests/practice-rollup-fresh.test.cjs — A0-13: the firm list serves a stored row only when it is EXACTLY fresh. Offline: the one isFresh helper, the hybrid split over a stand-in database, and b955 read as text (its SQL is proven on a real database by tests/practice-store-exact.realstack.cjs).
 *  Both directions of every rule: the row that must be served IS, the row that must be recomputed IS (the books changed, the costs flag, the shop day, the grant, never computed, pending, the daily floor).
 *  MUTANTS (each must fail the check named): isFresh ignoring books_fresh → "books changed"; ignoring costsOk → "costs flag"; ignoring the grant → "a renewed grant"; b955 with a 5-second debounce back → "no debounce"; f_health_fresh taking a firm argument → "bound to the caller". */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let checks = 0;
const it = async (what, fn) => { await fn(); checks++; console.log('  ok  ' + what); };

const stand = (name, exports) => { const file = require.resolve(name); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
const world = { stored: [], flags: [], column: true };
stand('../db', { withEntity: async (firm, fn) => fn({ query: async (text) => ({ rows: /f_health_fresh/.test(text) ? world.flags : world.stored }) }) });
stand('../lib/schema', { hasColumn: async () => world.column });
const R = require('../lib/practice-rollup');
const Read = require('../lib/practice-rollup-read');

const GRANT = { granted_at: '2026-11-01T00:00:00.000Z', expires_at: '2027-05-01T00:00:00.000Z', can_see_costs: true };
const stored = (over) => Object.assign({ pending: false, computed_at: '2026-12-20T01:00:00Z', computed_for_day: '2026-12-20', computed_today: '2026-12-20', costs_ok: true, row_json: { entity_id: 'c1', name: 'Old name', health: { status: 'good' }, grant: Object.assign({}, GRANT) } }, over || {});
const expect = (over) => Object.assign({ costsOk: true, clientDay: '2026-12-20', firmDay: '2026-12-20', grant: Object.assign({}, GRANT, { granted_at: new Date(GRANT.granted_at), expires_at: new Date(GRANT.expires_at) }) }, over || {});

(async () => {
  await it('a row that is current in every way is fresh (positive control)', () => assert.strictEqual(R.isFresh(stored(), true, expect()), true));
  await it('books changed: the database says not fresh, so the row is not served', () => assert.strictEqual(R.isFresh(stored(), false, expect()), false));
  await it('no verdict from the database (a missing flag) is never fresh', () => assert.strictEqual(R.isFresh(stored(), null, expect()), false));
  await it('never computed, pending, or no row: not fresh', () => { assert.strictEqual(R.isFresh(stored({ computed_at: null }), true, expect()), false); assert.strictEqual(R.isFresh(stored({ pending: true }), true, expect()), false); assert.strictEqual(R.isFresh(undefined, true, expect()), false); });
  await it('costs flag: a row computed under the other flag is not served, on a raise and on a drop', () => { assert.strictEqual(R.isFresh(stored({ costs_ok: false }), true, expect({ costsOk: true })), false); assert.strictEqual(R.isFresh(stored({ costs_ok: true }), true, expect({ costsOk: false })), false); });
  await it('shop day: another client day or another firm day is not served', () => { assert.strictEqual(R.isFresh(stored({ computed_for_day: '2026-12-19' }), true, expect()), false); assert.strictEqual(R.isFresh(stored({ computed_today: '2026-12-19' }), true, expect()), false); assert.strictEqual(R.isFresh(stored({ computed_today: null }), true, expect()), false); });
  await it('a renewed or narrowed grant: the stored grant must equal the live one', () => {
    const live = (over) => expect({ grant: Object.assign({}, expect().grant, over) });
    assert.strictEqual(R.isFresh(stored(), true, live({ expires_at: new Date('2027-06-01T00:00:00.000Z') })), false);
    assert.strictEqual(R.isFresh(stored(), true, live({ granted_at: new Date('2026-11-02T00:00:00.000Z') })), false);
    assert.strictEqual(R.isFresh(stored(), true, live({ can_see_costs: false })), false);
  });
  await it('the sweep asks the same helper: books_fresh decides, the daily floor still applies, and nothing named is not checked', () => {
    const E = require('../lib/practice-rollup-refresh');
    const now = Date.parse('2026-12-20T10:00:00Z');
    assert.strictEqual(E.staleOf({ computed_at: '2026-12-20T09:00:00Z', books_fresh: true }, now), false);
    assert.strictEqual(E.staleOf({ computed_at: '2026-12-20T09:00:00Z', books_fresh: false }, now), true);
    assert.strictEqual(E.staleOf({ computed_at: '2026-12-19T01:00:00Z', books_fresh: true }, now), true, 'older than the daily floor');
    assert.strictEqual(E.staleOf({ computed_at: null, books_fresh: true }, now), true);
  });
  await it('before b955 (no books_fresh on the pair) the old stamp still decides', () => {
    assert.strictEqual(R.isFresh({ computed_at: '2026-12-20T01:00:00Z', touched_at: '2026-12-20T02:00:00Z' }, undefined), false);
    assert.strictEqual(R.isFresh({ computed_at: '2026-12-20T03:00:00Z', touched_at: '2026-12-20T02:00:00Z' }, undefined), true);
  });

  const grantOf = (n, over) => Object.assign({ grantor_entity: 'c' + n, grant_id: 'g' + n, grantor_name: 'Client ' + n, preset: 'auditor', last_look: null, grantor_timezone: 'Australia/Sydney', grantor_country: 'AU' }, GRANT, over || {});
  const rowOf = (n, over) => Object.assign({ client_entity_id: 'c' + n, grant_id: 'g' + n }, stored(over));
  const live = { kept: [grantOf(1), grantOf(2), grantOf(3), grantOf(4)] };
  const seed = (flags) => { world.stored = [rowOf(1), rowOf(2), rowOf(3, { costs_ok: false }), rowOf(4)]; world.flags = flags.map((fresh, i) => ({ client_entity: 'c' + (i + 1), grant_id: 'g' + (i + 1), books_fresh: fresh })); };
  await it('the split: fresh rows are served with the LIVE name, role and grant; the stale ones, and the costs-mismatched one, go to the live read', async () => {
    seed([true, false, true, true]);
    const split = await Read.splitFresh('F', live, { today: '2026-12-20' }, '2026-12-20');
    assert.deepStrictEqual([...split.served.keys()].sort(), ['c1', 'c4']);
    assert.deepStrictEqual(split.rest.map((grant) => grant.grantor_entity), ['c2', 'c3'], 'c2: books changed, c3: computed under the other costs flag');
    assert.strictEqual(split.served.get('c1').name, 'Client 1', 'the name is the live grant name, never the stored one');
    assert.strictEqual(split.served.get('c1').role, 'auditor');
    assert.strictEqual(split.served.get('c1').grant_id, 'g1');
  });
  await it('a client with no stored row at all is computed, never served and never dropped', async () => {
    seed([true, true, true, true]); world.stored = world.stored.filter((row) => row.client_entity_id !== 'c1');
    const split = await Read.splitFresh('F', live, { today: '2026-12-20' }, '2026-12-20');
    assert.ok(split.rest.some((grant) => grant.grantor_entity === 'c1'));
    assert.strictEqual(split.served.size + split.rest.length, 4, 'every live client is in exactly one of the two');
  });
  await it('before b955 nothing is served (the whole list is computed, as before)', async () => {
    seed([true, true, true, true]); world.column = false;
    const split = await Read.splitFresh('F', live, { today: '2026-12-20' }, '2026-12-20');
    world.column = true;
    assert.strictEqual(split.served.size, 0); assert.strictEqual(split.rest.length, 4);
  });

  /* A0-13 real size: a stale big book must never fail the list. The books stand-in answers each client's entry count. */
  const sizes = (n) => ({ eachInSlices: async (ids) => ({ rows: ids.map((id) => ({ entity_id: id, n: n[id] })) }) });
  const stale4 = () => seed([false, false, false, false]);
  await it('budget: a stale client over the entry budget is shown with its LAST STORED row flagged refreshing, the small ones are computed', async () => {
    stale4();
    const split = await Read.splitFresh('F', live, { today: '2026-12-20' }, '2026-12-20', sizes({ c1: 100, c2: 41015, c3: 200, c4: 300 }));
    const big = split.served.get('c2');
    assert.ok(big && big.rollup.state === 'warn' && big.rollup.code === 'ROLLUP_REFRESHING' && big.rollup.as_of === '2026-12-20T01:00:00Z', 'flagged, with its as_of, the stored path words');
    assert.strictEqual(big.name, 'Client 2', 'live name'); const sum = R.staleSummary([...split.served.values()]); assert.deepStrictEqual(sum, { stale_n: 1, as_of_oldest: '2026-12-20T01:00:00Z' });
    assert.deepStrictEqual(split.rest.map((grant) => grant.grantor_entity).sort(), ['c1', 'c3', 'c4'], 'the small stale clients are recomputed');
  });
  await it('budget: the smallest are computed first until the budget is spent (20 books just under it still do not all compute)', async () => {
    stale4();
    const each = Math.floor(Read.ENTRY_BUDGET / 2) + 1;
    const split = await Read.splitFresh('F', live, { today: '2026-12-20' }, '2026-12-20', sizes({ c1: each, c2: each, c3: each, c4: each }));
    assert.strictEqual(split.rest.length, 1, 'only one fits');
    assert.strictEqual(R.staleSummary([...split.served.values()]).stale_n, 3, 'c2 and c4 are shown stale; c3 (other costs flag) is being prepared: all three are not current');
    assert.strictEqual(split.served.get('c3').rollup.state, 'pending');
  });
  await it('budget, other direction: a stale big row computed under ANOTHER costs flag is never shown stale: it is being prepared, not served with costed figures', async () => {
    stale4();
    const split = await Read.splitFresh('F', live, { today: '2026-12-20' }, '2026-12-20', sizes({ c1: 1, c2: 1, c3: 41015, c4: 1 }));
    const row = split.served.get('c3');
    assert.ok(row && row.rollup.state === 'pending' && row.rollup.code === 'ROLLUP_PENDING', 'c3 was stored under costs_ok false while the live grant sees costs');
    assert.ok(!split.rest.some((grant) => grant.grantor_entity === 'c3'));
  });
  await it('budget, other direction: a stale big row whose grant was renewed since is being prepared, never shown stale; a big never-stored client too', async () => {
    stale4(); world.stored[1] = rowOf(2, { row_json: Object.assign({}, stored().row_json, { grant: Object.assign({}, GRANT, { expires_at: '2026-12-31T00:00:00.000Z' }) }) }); world.stored = world.stored.filter((row) => row.client_entity_id !== 'c4');
    const split = await Read.splitFresh('F', live, { today: '2026-12-20' }, '2026-12-20', sizes({ c1: 1, c2: 41015, c3: 1, c4: 41015 }));
    assert.strictEqual(split.served.get('c2').rollup.state, 'pending'); assert.strictEqual(split.served.get('c4').rollup.state, 'pending');
    assert.strictEqual(R.staleSummary([...split.served.values()]).as_of_oldest, null, 'nothing served stale: no as-of');
  });
  await it('ONE rule for stale_n and as_of_oldest: the stored path and the hybrid path, given the same rows, give the same answer; a fresh list says 0 and null', async () => {
    const rows = [{ rollup: { state: 'current', as_of: '2026-12-20T05:00:00Z' } }, { rollup: { state: 'warn', code: 'ROLLUP_REFRESHING', as_of: '2026-12-19T03:00:00Z' } }, { rollup: { state: 'older', as_of: '2026-12-20T02:00:00Z' } }, { rollup: { state: 'pending', code: 'ROLLUP_PENDING' } }, {}];
    assert.deepStrictEqual(R.staleSummary(rows), { stale_n: 3, as_of_oldest: '2026-12-19T03:00:00Z' });
    assert.deepStrictEqual(R.staleSummary([{}, { rollup: { state: 'current', as_of: 'x' } }]), { stale_n: 0, as_of_oldest: null });
    const read = fs.readFileSync(path.join(__dirname, '..', 'lib', 'practice-rollup-read.js'), 'utf8'), practice = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-practice.js'), 'utf8');
    assert.ok(/rollup\.staleSummary\(clients\)/.test(read) && /staleSummary\(clients\)/.test(practice), 'both paths call the one helper');
    assert.ok(!/as_of_oldest:/.test(read) && !/stale_n:/.test(practice), 'no second computation in either path');
  });
  await it('budget: nothing stale = no count statement and nothing flagged; the exactly-fresh rows are untouched', async () => {
    seed([true, true, true, true]); let asked = 0;
    const split = await Read.splitFresh('F', { kept: [grantOf(1), grantOf(2), grantOf(4)] }, { today: '2026-12-20' }, '2026-12-20', { eachInSlices: async () => { asked++; return { rows: [] }; } });
    assert.strictEqual(asked, 0); assert.strictEqual(split.served.size, 3); assert.ok(![...split.served.values()].some((row) => row.rollup));
  });

  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'b955_practice_store_exact_fresh.sql'), 'utf8');
  await it('b955: no debounce, one stamp per transaction, the writer xid kept', () => {
    assert.ok(!/interval '5 seconds'/.test(sql.replace(/--.*$/gm, '')), 'no debounce');
    assert.ok(/touch_xid IS DISTINCT FROM pg_current_xact_id\(\)/.test(sql) && /ADD COLUMN IF NOT EXISTS touch_xid xid8/.test(sql));
    assert.ok(/ADD COLUMN IF NOT EXISTS computed_snapshot pg_snapshot/.test(sql) && /pg_visible_in_snapshot\(t\.touch_xid, s\.computed_snapshot\)/.test(sql));
  });
  const fresh = (/CREATE FUNCTION ops\.f_health_fresh\(\)[\s\S]*?\$\$;/.exec(sql) || [''])[0];
  await it('b955: the freshness function is a definer bound to the CALLER (no firm argument), ids and one boolean, execute to the app only', () => {
    assert.ok(/SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp/.test(fresh));
    assert.ok(/f_health_fresh\(\)\s+RETURNS TABLE\(client_entity uuid, grant_id uuid, books_fresh boolean\)/.test(fresh), 'no argument, ids and a boolean');
    assert.ok(/g\.grantee_entity = NULLIF\(current_setting\('app\.current_entity', true\), ''\)::uuid/.test(fresh));
    assert.ok(/REVOKE ALL ON FUNCTION ops\.f_health_fresh\(\) FROM PUBLIC/.test(sql) && /GRANT EXECUTE ON FUNCTION ops\.f_health_fresh\(\) TO cb_app/.test(sql));
  });
  await it('b955: the stamps b925 missed (ledger_account, customer_list credit days, entity_governance) and the enumeration carries the exact verdict', () => {
    assert.ok(/ON public\.ledger_account REFERENCING NEW TABLE AS nt/.test(sql));
    assert.ok(/ON public\.customer_list FOR EACH ROW WHEN \(OLD\.credit_days IS DISTINCT FROM NEW\.credit_days\)/.test(sql));
    assert.ok(/ON public\.entity_governance FOR EACH ROW WHEN/.test(sql));
    const pairs = (/CREATE FUNCTION ops\.f_health_pairs\(\)[\s\S]*?\$\$;/.exec(sql) || [''])[0];
    assert.ok(/computed_at timestamptz, books_fresh boolean\)/.test(pairs) && /SECURITY DEFINER/.test(pairs));
  });
  console.log(checks + ' checks passed');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
