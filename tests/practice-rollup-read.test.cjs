#!/usr/bin/env node
// @guard
/** tests/practice-rollup-read.test.cjs — the stored-path answer of GET /api/books-grants/practice, assembled over a stand-in database (modules replaced in the require cache; no network, no Postgres).
 *  Proves: trips constant in N (the stand-in counts every statement: 5 clients and 300 clients cost the same); held both directions and the tab counts add up; the page is one limit, `more` + `next` follow on;
 *  a cursor from another filter is refused CURSOR_STALE; a stored row under another costs flag is withheld; a client with no stored row is "Being prepared" on the last page; looks are logged for the PAGE only; no ceiling at 500.
 *  The SQL text itself (keyset, RLS) is proven by the integration job; the real trips by X-DB-Trips on SIT.
 *  MUTANTS: count a trip per client in the page build → "trips constant"; drop heldIds → "held both directions"; log every live client's look → "looks for the page only". */
'use strict';
const assert = require('assert');
const path = require('path');
let checks = 0;
const it = async (what, fn) => { await fn(); checks++; console.log('  ok  ' + what); };

const stand = (name, exports) => { const file = require.resolve(name); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
let trips = 0, logged = [];
const world = { clients: [], holders: new Map(), stored: [], match: null };
const rowOf = (n, over) => Object.assign({ firm_entity_id: 'F', client_entity_id: 'c' + n, grant_id: 'g' + n, computed_at: '2026-12-03T01:00:00Z', computed_for_day: '2026-12-03', costs_ok: true, pending: false, status_rank: n % 3, action_count: n % 5, oldest_days: null, name_key: 'client ' + String(n).padStart(4, '0'), row_json: { entity_id: 'c' + n, name: 'Client ' + n, country: 'AU', health: { status: 'watch', profit_quarter_minor: 900, gross_margin_pct: 20, loss_months_running: 0 }, grant: { can_see_costs: true } } }, over || {});
const grantOf = (n, costs) => ({ grantor_entity: 'c' + n, grant_id: 'g' + n, grantor_name: 'Client ' + n, preset: 'auditor', can_see_costs: costs !== false, grantor_timezone: 'Australia/Sydney', grantor_country: 'AU' });
const seed = (count, hold) => {
  world.clients = Array.from({ length: count }, (_, i) => grantOf(i + 1));
  world.holders = new Map();
  world.clients.forEach((g, i) => { const who = hold(i + 1); if (who) world.holders.set(g.grantor_entity, [{ actor_id: who, name: 'x' }]); });
  world.stored = world.clients.map((g, i) => rowOf(i + 1));
};
stand('../db', { withEntity: async (firm, fn) => fn({ query: async (text, params) => {
  trips++;
  if (text.startsWith('SELECT s.client_entity_id')) { const ids = new Set(params[1]); return { rows: [...ids].filter((id) => !world.match || world.match.has(id)).map((id) => ({ client_entity_id: id })) }; }
  if (/ORDER BY/.test(text)) { const ids = new Set(params[1]); const limit = params[4]; return { rows: world.stored.filter((r) => ids.has(r.client_entity_id)).slice(0, limit) }; }
  return { rows: world.stored.map((r) => ({ facts: { health: { status: 'watch', codes: [] }, bas: {}, bank: { state: 'reconciled' }, queries: { on_us: 0 }, checked: {}, grant: { can_see_costs: true }, stage: 'books_in' }, pending: false })) };
} }) });
stand('../lib/books-practice', { stageWords: () => ({}), eachInSlices: async (ids) => { trips++; return { rows: ids.map((id) => ({ entity_id: id, n: 3 })) }; }, filingVerbOf: () => 'lodge', readLiveClients: async () => ({ kept: world.clients, holders: world.holders, zone: { country: 'AU' }, ended: 0, own_trade: false }) });
stand('../lib/books-grant', { asEntity: async (firm, fn) => { trips++; return fn({}); }, roleColumnsReady: async () => false, writeLogRows: async (tx, wr, rows) => { logged.push(rows.length); } });
stand('../lib/books-baseline', { TABLE: 'books_review_baseline', LIST_READ: 'list', sinceFor: (points, client, grantStart) => ({ at: grantStart || null, never: true }), changedWhere: (alias, param) => alias + '.created_at > ' + param + '::timestamptz' });
const R = require('../lib/practice-rollup-read');
const boundBand = (answer) => answer.band.bands.flatMap((one) => one.tiles || []);
const call = (query, extra) => R.storedPractice('F', Object.assign({ actor: 'me', query, today: '2026-12-03', roles: ['auditor'] }, extra), ['auditor'], { books_review_baseline: true });

(async () => {
  await it('trips are constant in N: 5 clients and 300 clients cost the same statements', async () => {
    seed(5, () => null); trips = 0; await call({ held: 'all' }); const small = trips;
    seed(300, () => null); trips = 0; await call({ held: 'all' }); assert.strictEqual(trips, small);
    assert.ok(small <= 5, 'page + changed + band facts + one look write, got ' + small);
  });
  await it('no ceiling at 500: 700 live clients are all counted and reachable', async () => {
    seed(700, () => null); const answer = await call({ held: 'all', limit: 50 });
    assert.strictEqual(answer.counts.everyone, 700); assert.strictEqual(answer.truncated, false);
    assert.strictEqual(answer.total, 700); assert.strictEqual(answer.total_capped, false);
    seed(1001, () => null); const big = await call({ held: 'all' }); assert.deepStrictEqual([big.total, big.total_capped], [1000, true]);
  });
  await it('held both directions and the counts add up (Mine + Unassigned + others = Everyone)', async () => {
    seed(6, (n) => (n % 3 === 0 ? 'me' : n % 3 === 1 ? 'ann' : null));
    const ids = async (held) => (await call({ held })).clients.map((c) => c.entity_id).sort();
    const mine = await ids('mine'), un = await ids('unassigned'), all = await ids('all');
    assert.ok(mine.length && un.length); assert.strictEqual(mine.filter((x) => un.includes(x)).length, 0);
    const counts = (await call({ held: 'all' })).counts;
    assert.strictEqual(counts.mine + counts.unassigned + counts.held_by_others, counts.everyone);
    assert.strictEqual(all.length, 6);
  });
  await it('pick-up-next is server-side: the first Unassigned row of the health order is the first row of held=unassigned', async () => {
    seed(6, (n) => (n % 2 ? 'ann' : null)); const first = (await call({ held: 'unassigned', limit: 1 })).clients[0];
    assert.ok(first && ['c2', 'c4', 'c6'].includes(first.entity_id));
  });
  await it('a page is one limit, more + next follow, and a cursor of another filter is CURSOR_STALE', async () => {
    seed(6, () => null); const page = await call({ held: 'all', limit: 2 });
    assert.strictEqual(page.more, true); assert.ok(page.next);
    await assert.rejects(() => call({ held: 'mine', cursor: page.next }), (e) => e.code === 'CURSOR_STALE' && e.status === 400 && typeof e.words === 'string');
    await assert.rejects(() => call({ sort: 'bogus' }), (e) => e.code === 'SORT_NOT_ALLOWED' && e.status === 422);
    await assert.rejects(() => call({ held: 'a b;' }), (e) => e.code === 'HELD_NOT_ALLOWED' && e.status === 422);
  });
  await it('fail closed: a stored row computed with costs, read for a grant that lost costs, shows no costed figure', async () => {
    seed(2, () => null); world.clients[0] = grantOf(1, false);
    const row = (await call({ held: 'all' })).clients.find((c) => c.entity_id === 'c1');
    assert.strictEqual(row.health.profit_quarter_minor, null); assert.strictEqual(row.rollup.costs_withheld, true);
    const other = (await call({ held: 'all' })).clients.find((c) => c.entity_id === 'c2'); assert.strictEqual(other.health.profit_quarter_minor, 900);
  });
  await it('a live client with no stored row is "Being prepared", last, never missing', async () => {
    seed(3, () => null); world.stored = world.stored.slice(0, 2);
    const clients = (await call({ held: 'all' })).clients; assert.strictEqual(clients.length, 3);
    assert.strictEqual(clients[2].rollup.code, 'ROLLUP_PENDING');
  });
  await it('a stored pending row is paged and shown as Being prepared (never unreachable)', async () => {
    seed(3, () => null); world.stored[2] = rowOf(3, { pending: true, computed_at: null, computed_for_day: null, row_json: {} });
    const clients = (await call({ held: 'all' })).clients;
    assert.strictEqual(clients.length, 3); assert.strictEqual(clients.find((c) => c.entity_id === 'c3').rollup.code, 'ROLLUP_PENDING');
  });
  await it('a column filter narrows the list AND the tab counts (one statement for the match, constant in N)', async () => {
    seed(6, (n) => (n % 2 ? 'me' : null)); world.match = new Set(['c1', 'c2', 'c3']); trips = 0;
    const answer = await call({ held: 'all', status: 'help' }); const small = trips;
    assert.deepStrictEqual(answer.clients.map((c) => c.entity_id).sort(), ['c1', 'c2', 'c3']);
    assert.deepStrictEqual(answer.counts, { everyone: 3, mine: 2, unassigned: 1, held_by_others: 0 }, 'the tabs add up over the FILTERED set');
    assert.strictEqual(answer.total, 3);
    seed(300, () => null); world.match = new Set(world.clients.slice(0, 120).map((g) => g.grantor_entity)); trips = 0; await call({ held: 'all', status: 'help' });
    assert.strictEqual(trips, small, 'trips do not follow the number of clients'); world.match = null;
  });
  await it('role is decided on the live grant (no SQL): only that role stays, counts follow', async () => {
    seed(4, () => null); world.clients[0].preset = 'adviser'; world.clients[1].preset = 'adviser';
    const answer = await call({ held: 'all', role: 'adviser' });
    assert.deepStrictEqual(answer.clients.map((c) => c.entity_id).sort(), ['c1', 'c2']); assert.strictEqual(answer.counts.everyone, 2);
  });
  await it('fail closed: an unknown filter value is 422 in words; a cursor from other filters is CURSOR_STALE', async () => {
    seed(6, () => null); world.match = null;
    await assert.rejects(() => call({ status: 'bogus' }), (e) => e.status === 422 && e.code === 'FILTER_VALUE_NOT_ALLOWED' && typeof e.words === 'string');
    await assert.rejects(() => call({ sort: 'bogus' }), (e) => e.status === 422 && e.code === 'SORT_NOT_ALLOWED');
    const page = await call({ held: 'all', limit: 2, bank: 'none' });
    assert.ok(page.next, 'a next cursor exists');
    await assert.rejects(() => call({ held: 'all', limit: 2, bank: 'reconciled', cursor: page.next }), (e) => e.code === 'CURSOR_STALE' && e.status === 400);
    await call({ held: 'all', limit: 2, bank: 'none', cursor: page.next });
  });
  await it('a request with ONLY a filter word takes the stored path: a good value narrows, a bad value is 422 (never dropped)', async () => {
    assert.strictEqual(R.wanted({ status: 'help' }), true); assert.strictEqual(R.wanted({ role: 'auditor' }), true); assert.strictEqual(R.wanted({ page: '1', limit: '50' }), false);
    seed(5, () => null); world.match = new Set(['c2', 'c4']);
    const answer = await call({ status: 'help' });
    assert.deepStrictEqual(answer.clients.map((c) => c.entity_id).sort(), ['c2', 'c4']); assert.strictEqual(answer.counts.everyone, 2);
    await assert.rejects(() => call({ status: 'bogus' }), (e) => e.status === 422 && e.code === 'FILTER_VALUE_NOT_ALLOWED'); world.match = null;
  });
  await it('the new sorts are accepted and the page answers (name, oldest, due, ends)', async () => {
    seed(5, () => null);
    for (const sort of ['health', 'name', 'oldest', 'due', 'ends']) assert.ok((await call({ held: 'all', sort })).clients.length > 0, sort);
  });
  await it('looks are logged for the PAGE only, never for every live client', async () => {
    seed(300, () => null); logged = []; await call({ held: 'all', limit: 50 });
    assert.deepStrictEqual(logged, [50]);
  });
  await it('changed: each page row carries its own count from one grouped read, and the band draws no changed tile (never a false 0)', async () => {
    seed(4, () => null); const answer = await call({ held: 'all' });
    assert.ok(answer.clients.every((row) => row.changed && row.changed.n === 3), 'the page rows carry changed.n');
    assert.ok(!boundBand(answer).some((tile) => tile.key === 'changed'), 'no changed tile on the stored path');
  });
  await it('stale rows are said: an older day turns the row to older / warn and the answer counts them', async () => {
    seed(3, () => null); world.stored[0].computed_for_day = '2026-12-02'; world.stored[1].computed_for_day = '2026-12-01';
    const answer = await call({ held: 'all' }); assert.strictEqual(answer.stale_n, 2);
    assert.deepStrictEqual(answer.clients.map((c) => c.rollup.state).sort(), ['current', 'older', 'warn']);
    assert.ok(answer.as_of_oldest);
  });
  console.log('\n  ' + checks + ' checks');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
