#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/practice-marks-trips.test.cjs — FIRM LIST (3 Dec 2026): the practice list's marks read costs a FIXED number of round trips, never one per client.
 * The defect (load run 3 Dec, 150 clients): GET /books-grants/practice made 159 DB trips (150 of them one readBatch per client), 7.6 s p95, budget 4.
 * HAND-COMPUTED  N clients, alternating "loud" (2 queries open, 1 checked) and "quiet" (0 open, 1 checked): row i is loud when i is even.
 *   trips(N) <= 6 (MARK_SLICES) for N = 1, 10, 30, 150, 500; trips(500) = trips(150) = trips(30) (no growth with N); every client keeps ITS OWN answer (a loud row reads 2 open, a quiet row 0) and a switch
 *   of binding rides on the first statement of each client (150 clients = 150 switches). One bad client in a slice is read on its own and the others keep their figures.
 * MIN refusal-path · MIN fail-closed (one client the database refuses never shows as zero; its slice is read again client by client)
 * OWNS      the offline check that withMarks is set-based.   CALLED BY scripts/guards.cjs.   CARD  04-network/ACC-176-AUDITOR-GRANT
 */
'use strict';
process.env.NODE_ENV = 'test';
const path = require('path');
const assert = require('assert');
const lib = (name) => path.join(__dirname, '..', 'lib', name);
const canon = require(lib('canon.js'));
const TODAY = '2026-11-16', QS = '2026-10-01';
const unchanged = canon.seal(['successor_id'], { successor_id: null });
const mark = (m) => Object.assign({ adopter: 'acc.audit', note: null, by_name: 'A', by_entity_id: 'x', message_count: 0, seal: unchanged, at: '2026-10-20T00:00:00Z' }, m);
const ENTRIES = { e1: { no: 'J1', date: '2026-10-05' }, e3: { no: 'J3', date: '2026-10-07' }, e4: { no: 'J4', date: '2026-10-08' } };
const LOUD = [mark({ mark_id: 1, subject_id: 'e1', class: 'clear', kind: 'checked', thread_id: 't1' }), mark({ mark_id: 3, subject_id: 'e3', class: 'open', kind: 'query', thread_id: 't3', open_since: '2026-10-21T00:00:00Z' }), mark({ mark_id: 4, subject_id: 'e4', class: 'hold', kind: 'on_hold', thread_id: 't4', open_since: '2026-10-22T00:00:00Z' })];
const QUIET = [LOUD[0]];
const idOf = (i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const isLoud = (id) => Number(id.slice(-12)) % 2 === 0;
let BAD = null; /* set only by the bad-client case */

/** answers one statement of the marks read for the client the connection is bound to */
function answer(bound, sql, params) {
  if (bound === BAD) throw new Error('the unreadable client');
  const marks = isLoud(bound) ? LOUD : QUIET;
  if (/FROM chit_messages/.test(sql)) return { rows: marks.filter((m) => ['open', 'hold'].includes(m.class)).map((m) => ({ thread: m.thread_id, us: false, last_day: null })) }; /* first: its text carries the ids sub-select of the open marks */
  if (/ARRAY[(]SELECT/.test(sql) && /LEFT JOIN LATERAL|FROM journal_entry s/.test(sql)) return { rows: Object.entries(ENTRIES).map(([id, e]) => ({ id, label: e.no, date: e.date, succ_id: null, succ_no: null, succ_at: null, succ_who: null })) }; /* the now-reads: the superset, as Postgres answers the sub-select */
  if (/FROM \(SELECT DISTINCT ON \(subject_id\) subject_id, class, thread_id FROM review_mark/.test(sql)) return { rows: marks.filter((m) => ['open', 'hold'].includes(m.class)) };
  if (/SELECT DISTINCT ON \(subject_id\) subject_id FROM review_mark/.test(sql)) return { rows: marks.map((m) => ({ subject_id: m.subject_id })) };
  if (/SELECT l\.\*/.test(sql)) return { rows: marks.filter((m) => params[2].includes(m.subject_id)) };
  if (/LEFT JOIN LATERAL|FROM journal_entry s/.test(sql)) return { rows: Object.entries(ENTRIES).map(([id, e]) => ({ id, label: e.no, date: e.date, succ_id: null, succ_no: null, succ_at: null, succ_who: null })) };
  if (/count\(\*\)::int AS n FROM journal_entry/.test(sql)) return { rows: [{ n: Object.keys(ENTRIES).length }] };
  if (/l\.subject_id, l\.seal/.test(sql)) return { rows: marks.filter((m) => m.class === 'clear').map((m) => ({ subject_id: m.subject_id, seal: m.seal })) };
  if (/FROM chit_messages/.test(sql)) return { rows: marks.filter((m) => ['open', 'hold'].includes(m.class)).map((m) => ({ thread: m.thread_id, us: false, last_day: null })) };
  throw new Error('unexpected SQL in the test books: ' + sql.slice(0, 80));
}
const db = require(path.join(__dirname, '..', 'db'));
let trips = 0, switches = 0;
db.readBatch = async (entityId, actor, statements) => { /* the real one: the binding is the batch's until a statement names its own */
  trips++;
  let bound = String(entityId);
  return statements.map((one) => { if (one.entity) { bound = String(one.entity); switches++; } return answer(bound, one.text, one.params); });
};
db.inlineSql = (text) => text;
const P = require('../lib/books-practice-marks.js');
const rowsOf = (n) => Array.from({ length: n }, (_, i) => ({ entity_id: idOf(i), quarter_start: QS, setting: { country: 'AU', enabled: true, fy_start_month: 7 }, month_rows: [] }));
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + String((e && e.message) || e).slice(0, 300)); } };
const tripsFor = async (n) => { trips = 0; switches = 0; const rows = rowsOf(n); await P.withMarks(rows, TODAY); return { trips, rows }; };

(async () => {
  console.log('\nFIRM LIST · the marks read is set-based (trips do not grow with the clients)');
  await t('no client = no trip', async () => assert.strictEqual((await tripsFor(0)).trips, 0));
  for (const n of [1, 10, 30, 150, 500]) await t(n + ' clients: trips <= 6 (the slice count), not ' + n, async () => { const r = await tripsFor(n); assert.ok(r.trips <= 6 && r.trips >= 1, 'trips ' + r.trips); });
  await t('the count does NOT grow with N: 500 clients cost the same trips as 150 and as 30', async () => {
    const [a, b, c] = [await tripsFor(30), await tripsFor(150), await tripsFor(500)];
    assert.strictEqual(a.trips, b.trips); assert.strictEqual(b.trips, c.trips);
  });
  await t('every client names its own binding once (150 switches for 150 clients)', async () => { await tripsFor(150); assert.strictEqual(switches, 150); });
  await t('each client keeps ITS OWN answer across slice borders: loud = 2 open and 1 checked, quiet = 0 open', async () => {
    const { rows } = await tripsFor(150);
    rows.forEach((row, i) => assert.deepStrictEqual([row.queries.open, row.entries_checked], [i % 2 === 0 ? 2 : 0, 1], 'client ' + i));
  });
  await t('fail closed: one unreadable client (the database refuses it) is never shown as zero, its slice is read client by client, the others keep their figures, the bad one keeps its row as it was', async () => {
    BAD = idOf(7);
    const rows = rowsOf(30); trips = 0;
    await P.withMarks(rows, TODAY);
    const used = trips; BAD = null;
    assert.strictEqual(rows[7].queries, undefined, 'the bad row is untouched');
    rows.forEach((row, i) => { if (i !== 7) assert.strictEqual(row.queries.open, i % 2 === 0 ? 2 : 0, 'client ' + i); });
    assert.ok(used <= 6 + 5, 'the bad slice costs its own clients only: ' + used);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
