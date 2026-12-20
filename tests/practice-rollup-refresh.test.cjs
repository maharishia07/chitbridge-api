#!/usr/bin/env node
// @guard
/** tests/practice-rollup-refresh.test.cjs — the refresh writer, offline (no database): staleness, what is stored, and the enforcer that this file is the ONLY writer of client_health_summary (REQ D1).
 *  The SQL itself and the live read are proven by the integration job and the SIT run, not here.
 *  MUTANTS: a second lib file that writes the table → "one writer"; refreshFirm without noLog → "a refresh is not a look"; without uncapped → "no ceiling"; staleOf ignoring touched_at → "touched after compute". */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = require('../lib/practice-rollup-refresh');
let checks = 0;
const it = (what, fn) => { fn(); checks++; console.log('  ok  ' + what); };
const hour = 3600000, now = Date.parse('2026-12-03T12:00:00Z');
const at = (hoursAgo) => new Date(now - hoursAgo * hour).toISOString();

it('nothing stored is stale', () => assert.strictEqual(R.staleOf({ computed_at: null }, now), true));
it('touched after compute is stale (the books changed)', () => assert.strictEqual(R.staleOf({ computed_at: at(2), touched_at: at(1) }, now), true));
it('touched before compute and young is current (positive control)', () => assert.strictEqual(R.staleOf({ computed_at: at(1), touched_at: at(2) }, now), false));
it('never touched and young is current', () => assert.strictEqual(R.staleOf({ computed_at: at(3), touched_at: null }, now), false));
it('older than the daily age is stale even when untouched (the figures move with the shop day)', () => assert.strictEqual(R.staleOf({ computed_at: at(21), touched_at: null }, now), true));

const grant = { grantee_entity: 'f1', grantor_entity: 'c1', grant_id: 'g1', can_see_costs: false, grantor_timezone: 'Australia/Sydney', grantor_country: 'AU' };
const row = { entity_id: 'c1', name: 'Zed', action_count: 3, health: { status: 'watch', codes: [] }, queries: { oldest_days: 4 }, bas: {}, bank: { state: 'reconciled' }, checked: {}, grant: { can_see_costs: false, role: 'auditor', read_only: true }, changed: { n: 9 }, last_look: { at: 'x' } };
it('the stored values line up with the INSERT (13 values for $1..$13: b955 added the snapshot taken before the read and the firm shop day) and carry the grant, never a name of another firm', () => {
  const values = R.toStore(grant, row, '10:20:', '2026-12-20');
  assert.strictEqual(values.length, 13);
  assert.deepStrictEqual([values[11], values[12]], ['10:20:', '2026-12-20'], 'the snapshot and the shaped-on day ride last');
  assert.deepStrictEqual([values[0], values[1], values[2]], ['f1', 'c1', 'g1']);
  assert.strictEqual(values[4], false, 'costs_ok is the grant flag it was computed under');
  assert.match(String(values[3]), /^\d{4}-\d{2}-\d{2}$/, 'the CLIENT shop day');
});
it('no per-caller part is stored (changed, last look, role, read_only)', () => {
  const json = JSON.parse(R.toStore(grant, row)[10]);
  assert.ok(!('changed' in json) && !('last_look' in json));
  assert.ok(!('role' in json.grant) && !('read_only' in json.grant));
});

const lib = path.join(__dirname, '..', 'lib');
const source = (name) => fs.readFileSync(path.join(lib, name), 'utf8');
it('one writer: only lib/practice-rollup-refresh.js writes client_health_summary', () => {
  const writers = fs.readdirSync(lib).filter((name) => name.endsWith('.js') && /(INSERT INTO|UPDATE|DELETE FROM)\s+client_health_summary/i.test(source(name)));
  assert.deepStrictEqual(writers, ['practice-rollup-refresh.js']);
});
it('a refresh is not a look: no look logged for the firm, its own audit pattern, and no ceiling at 500', () => {
  const text = source('practice-rollup-refresh.js');
  assert.ok(/noLog: true/.test(text) && /uncapped: true/.test(text));
  assert.ok(/pattern: AUDIT_PATTERN/.test(text) && R.AUDIT_PATTERN === 'rollup-refresh');
  assert.ok(!/LIST_READ/.test(text), 'the interactive list-read pattern is never used by the worker');
});
it('the sweep names the enumeration, and the live verdict is the list read own (readLiveClients), not a second test', () => {
  const text = source('practice-rollup-refresh.js');
  assert.ok(/ops\.f_health_pairs\(\)/.test(text) && /books\.readLiveClients/.test(text) && /books\.computeCore/.test(text));
  assert.ok(!/revoked_at|expires_at/.test(text), 'no second liveness test in the writer');
});
it('fail closed: a stored row of a grant that is no longer live is deleted, and no row is written for a grant the live read did not keep', () => {
  const text = source('practice-rollup-refresh.js');
  assert.ok(text.includes('NOT (grant_id = ANY($2::uuid[]))') && text.includes('liveGrantIds'));
  assert.ok(text.includes('batch.kept[i]'), 'rows are written only for grants in the live batch');
});
it('the list read and the refresh share ONE computation (computeCore is called by practice())', () => assert.ok(/computeCore\(live, given, asked, present\)/.test(source('books-practice.js'))));
(async () => {
  const pair = (n) => ({ firm_entity: 'F1', client_entity: 'c' + n, grant_id: 'g' + n, computed_at: null, touched_at: null });
  const world = (count) => { const rows = Array.from({ length: count }, (_, i) => pair(i + 1)); return { rows, pairs: async () => rows.map((r) => Object.assign({}, r)), done: (set) => rows.forEach((r) => { if (set.has(r.client_entity)) r.computed_at = new Date().toISOString(); }) }; };
  const note = (what) => { checks++; console.log('  ok  ' + what); };
  const first = world(250), calls = []; let rests = 0;
  const result = await R.sweep({ pairs: first.pairs, refresh: async (firm, set) => { calls.push(set.size); first.done(set); }, rest: async () => { rests++; } });
  assert.deepStrictEqual(calls, [100, 100, 50], 'a 250-client first fill takes three back-to-back batches');
  assert.strictEqual(result.passes, 3); assert.strictEqual(rests, 3);
  assert.strictEqual((await first.pairs()).filter((r) => !r.computed_at).length, 0, 'no row is left pending');
  note('first fill: pending empties in back-to-back batches without waiting a cadence');
  const stuck = world(150); let attempts = 0;
  await R.sweep({ pairs: stuck.pairs, refresh: async () => { attempts++; }, rest: async () => {} });
  assert.strictEqual(attempts, 2, 'a client that never gets computed is tried once per sweep'); note('a stuck client is tried once per sweep (no endless loop)');
  const slow = world(500); let clock = 0, batches = 0;
  await R.sweep({ pairs: slow.pairs, refresh: async (firm, set) => { batches++; slow.done(set); }, rest: async () => { clock += 1000; }, now: () => clock, budget: 900 });
  assert.strictEqual(batches, 2, 'the time budget stops the back-to-back run'); note('the time budget bounds one sweep');
  const busy = world(10); let release = null; const gate = new Promise((resolve) => { release = resolve; }); let started = 0;
  const running = R.sweep({ pairs: busy.pairs, refresh: async (firm, set) => { started++; await gate; busy.done(set); }, rest: async () => {} });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = await R.sweep({ pairs: busy.pairs, refresh: async () => { started += 100; }, rest: async () => {} });
  assert.deepStrictEqual(second, { skipped: 'a sweep is running' }); release(); await running; assert.strictEqual(started, 1); note('a sweep never overlaps another');
  console.log('\n  ' + checks + ' checks');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
