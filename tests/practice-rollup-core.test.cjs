#!/usr/bin/env node
// @guard
/** tests/practice-rollup-core.test.cjs — the pure core of the stored client health (lib/practice-rollup.js), offline, no database.
 *  Proves: the stored sort key and the in-process sort agree (REQ R1); the held filter both directions and the tab counts add up; the costs gate on a raise AND a drop (cb-security);
 *  the as-of states (Q1); a cursor from another sort / filter / q / seat is CURSOR_STALE; every placeholder of the page SQL has a value; per-caller parts never reach a stored row.
 *  MUTANTS (each must turn a named check red): byUrgency back on localeCompare → "stored order equals byUrgency"; gateCosts returns the row when the flags differ → "a raise withholds";
 *  heldIds ignores the holder → "held both directions"; storedOf keeps `changed` → "per-caller parts". */
'use strict';
const assert = require('assert');
const health = require('../lib/practice-health');
const R = require('../lib/practice-rollup');
let checks = 0;
const it = (what, fn) => { fn(); checks++; console.log('  ok  ' + what); };

const row = (id, name, status, action, oldest) => ({ entity_id: id, name, action_count: action, health: { status, codes: [], gross_margin_pct: 31.2, profit_quarter_minor: 5000, loss_months_running: 0 }, queries: { open: 1, on_us: 1, oldest_days: oldest }, bas: { due_in_days: 10 }, bank: { state: 'reconciled' }, checked: { n: 1, of: 2 }, grant: { can_see_costs: true, ends_in_days: 90, role: 'auditor', read_only: true }, months_unlocked: 1, stage: 'books_in', to_check: 1, year_end: null, changed: { n: 4 }, last_look: { at: 'x' }, holder: 'someone' });
const rows = [row('c3', 'Zed Ltd', 'good', 0, null), row('c1', 'ábaco Pty', 'help', 2, 5), row('c2', 'Abaco Pty', 'help', 2, 5), row('c4', 'Mira', 'watch', 1, 12)];

it('stored order (status, action, name key, id) equals byUrgency, accents and case included', () => {
  const stored = rows.map((r) => Object.assign({ id: r.entity_id }, R.sortKeysOf(r)));
  stored.sort((a, b) => a.status_rank - b.status_rank || b.action_count - a.action_count || health.compareKeys(a.name_key, b.name_key) || health.compareKeys(a.id, b.id));
  assert.deepStrictEqual(stored.map((s) => s.id), rows.slice().sort(health.byUrgency).map((r) => r.entity_id));
});
it('the name key drops accents and case (ábaco = Abaco), so the tie falls to the id', () => assert.strictEqual(health.nameKeyOf('ábaco Pty'), health.nameKeyOf('Abaco Pty')));
it('an unreadable oldest age is null, never 0', () => assert.strictEqual(R.sortKeysOf(rows[0]).oldest_days, null));
it('per-caller parts never reach a stored row', () => {
  const kept = R.storedOf(rows[1]);
  for (const key of ['changed', 'last_look', 'holder']) assert.ok(!(key in kept), key);
  assert.ok(!('role' in kept.grant) && !('read_only' in kept.grant));
  assert.ok('can_see_costs' in kept.grant, 'the costs flag the row was computed under stays');
});
it('the facts carry what bandOf reads and no per-caller key', () => {
  const facts = R.factsOf(rows[1], true);
  for (const key of ['health', 'bas', 'bank', 'queries', 'checked', 'grant', 'months_unlocked', 'stage', 'to_check']) assert.ok(key in facts, key);
  assert.ok(!('changed' in facts));
});

const clients = rows.map((r) => ({ client_entity_id: r.entity_id, name: r.name }));
const holders = new Map([['c1', 'me'], ['c2', null], ['c3', 'ann'], ['c4', 'me']]);
it('held both directions: a client is in exactly one of Mine / Unassigned / another holder, and in all', () => {
  const ids = (held) => R.heldIds(clients, holders, held, 'me').map((c) => c.client_entity_id).sort();
  assert.deepStrictEqual(ids('mine'), ['c1', 'c4']);
  assert.deepStrictEqual(ids('unassigned'), ['c2']);
  assert.deepStrictEqual(ids('ann'), ['c3']);
  assert.deepStrictEqual(ids('all'), ['c1', 'c2', 'c3', 'c4']);
  assert.strictEqual(ids('mine').length + ids('unassigned').length + ids('ann').length, ids('all').length);
});
it('the tab counts add up from the same live set (a holder who left reads as Unassigned)', () => {
  assert.deepStrictEqual(R.countsOf(clients, holders, 'me'), { everyone: 4, mine: 2, unassigned: 1, held_by_others: 1 });
  assert.strictEqual(R.countsOf(clients, new Map(), 'me').unassigned, 4);
});
it('q searches the whole live set by the sort key, accents and case ignored', () => assert.deepStrictEqual(clients.filter((c) => R.matchesQ(c, 'ABACO')).map((c) => c.client_entity_id), ['c1', 'c2']));

const stored = (costsOk) => ({ costs_ok: costsOk, row_json: rows[3] });
it('fail closed: a drop withholds the costed figures', () => {
  const gated = R.gateCosts(stored(true), false);
  assert.strictEqual(gated.withheld, true);
  for (const key of R.COSTED) assert.strictEqual(gated.row.health[key], null);
  assert.strictEqual(gated.row.health.withheld.costs, 'costs');
});
it('fail closed: a raise withholds too, until the row is recomputed', () => assert.strictEqual(R.gateCosts(stored(false), true).withheld, true));
it('the same flag keeps the figures (positive control)', () => {
  const gated = R.gateCosts(stored(true), true);
  assert.strictEqual(gated.withheld, false);
  assert.strictEqual(gated.row.health.profit_quarter_minor, 5000);
});
it('the stored row is not mutated by the gate', () => { const s = stored(true); R.gateCosts(s, false); assert.strictEqual(s.row_json.health.profit_quarter_minor, 5000); });
/* SEC-219: the client's list is cut for the PERSON who reads it, not for the grant alone */
it('SEC-219: a hidden loss leaves no status, reason or code behind, and says the seat hides it', () => {
  const lossy = { costs_ok: true, row_json: { health: { status: 'help', reasons: ['loss 3 months'], codes: ['loss'], loss_months_running: 3, profit_quarter_minor: -90000, cash_days: 4 } } };
  const gated = R.gateCosts(lossy, R.costsFor({ can_see_costs: true, reader_blind: true }), 'seat');
  assert.deepStrictEqual([gated.row.health.status, gated.row.health.codes, gated.row.health.withheld.costs], ['none', [], 'seat']);
  for (const key of R.COSTED) assert.strictEqual(gated.row.health[key], null);
  assert.ok(!/loss/.test(JSON.stringify(gated.row.health.reasons)));
});
it('SEC-219: the owner sees; a person of the firm only with their own right; unknown is no', () => {
  const { personSeesCosts } = require('../lib/owner');
  assert.deepStrictEqual([personSeesCosts({}), personSeesCosts({ parent_entity_id: 'f', can_see_costs: true }), personSeesCosts({ parent_entity_id: 'f' }), personSeesCosts(undefined)], [true, true, false, false]);
});
it('SEC-219 guard: no code of the firm list or the grant door decides costs from the grant alone', () => {
  const fs = require('fs'), path = require('path');
  const allowed = [/costsFor = |hiddenWhy = |grantViewOf\(grant, today, grant\.can_see_costs|personSeesCosts\(real\)|const expect = /];
  const files = ['lib/books-practice.js', 'lib/practice-rollup.js', 'lib/practice-rollup-read.js', 'middleware/books-grant.js'];
  const bare = files.flatMap((file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').split('\n').filter((line) => /\b(grant|g|c\.grant)\.can_see_costs === true/.test(line) && !allowed[0].test(line)).map((line) => file + ': ' + line.trim()));
  assert.deepStrictEqual(bare, [], 'ask practice-rollup costsFor or cost.personSeesCosts (the refresh sweep, practice-rollup-refresh, is grant-only by design)');
});

it('as-of states: this shop day current, yesterday older, two days warn, none pending, touched-after older', () => {
  const at = (day) => ({ computed_at: day + 'T03:00:00Z', computed_for_day: day });
  assert.strictEqual(R.stateOf(at('2026-12-03'), '2026-12-03').state, 'current');
  assert.strictEqual(R.stateOf(at('2026-12-02'), '2026-12-03').state, 'older');
  assert.strictEqual(R.stateOf(at('2026-12-03'), '2026-12-03', true).state, 'older');
  const warn = R.stateOf(at('2026-12-01'), '2026-12-03');
  assert.deepStrictEqual([warn.state, warn.code, warn.day], ['warn', 'ROLLUP_REFRESHING', '2026-12-01']);
  assert.strictEqual(R.stateOf(null, '2026-12-03').code, 'ROLLUP_PENDING');
  assert.strictEqual(R.stateOf({ pending: true }, '2026-12-03').state, 'pending');
});
it('a cursor from another sort, filter, q or seat is CURSOR_STALE; its own is read back', () => {
  const bound = { sort: 'urgency', held: 'mine', q: '', seat: 'auditor' };
  const cursor = R.cursorOf('urgency', bound, { status_rank: 1, action_count: 2, name_key: 'mira', client_entity_id: 'c4' });
  assert.deepStrictEqual(R.decode(cursor, bound).key, [1, 2, 'mira', 'c4']);
  for (const other of [{ sort: 'oldest' }, { held: 'all' }, { q: 'x' }, { seat: 'accountant' }]) assert.throws(() => R.decode(cursor, Object.assign({}, bound, other)), (e) => e.code === 'CURSOR_STALE' && e.status === 400 && typeof e.words === 'string' && e.words.length > 3);
  assert.throws(() => R.decode('not-a-cursor', bound), (e) => e.code === 'CURSOR_STALE');
  assert.strictEqual(R.decode(null, bound), null);
});
it('every placeholder of the page SQL has a value, for each sort, first page and next, null and non-null cursor', () => {
  const cases = [['urgency', null], ['urgency', { key: [1, 2, 'mira', 'c4'] }], ['oldest', null], ['oldest', { key: [5, 'abaco', 'c1'] }], ['oldest', { key: [null, 'abaco', 'c1'] }]];
  for (const [sort, cursor] of cases) {
    const { text, params } = R.pageSql(sort, cursor, 50);
    const highest = Math.max(...[...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    const used = new Set([...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    assert.strictEqual(4 + params.length, highest, sort + ' ' + JSON.stringify(cursor) + ': placeholders vs params');
    for (let n = 5; n <= highest; n++) assert.ok(used.has(n), '$' + n + ' is skipped');
    assert.strictEqual(params[0], 51, 'limit + 1 (peek)');
    assert.ok(/WHERE TRUE/.test(text) && !/NOT s\.pending/.test(text) && /\$1::uuid/.test(text), 'firm named in the SQL, pending rows paged too');
  }
});
it('the page SQL names the firm and joins the live set (a row of a client not in the set is unreachable)', () => assert.ok(/unnest\(\$2::uuid\[\], \$3::uuid\[\], \$4::boolean\[\]\)/.test(R.pageSql('urgency', null, 10).text)));
it('the seat picks the sort, never a client word', () => { assert.strictEqual(R.seatSort('accountant'), 'oldest'); assert.strictEqual(R.seatSort('auditor'), 'urgency'); });
console.log('\n  ' + checks + ' checks');
