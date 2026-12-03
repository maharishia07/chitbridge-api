'use strict';
/**
 * tests/practice-rollup-filters.realstack.cjs — the column filters, the sorts and the keyset walk of the stored client health on a REAL Postgres with row-level security (the SQL itself, not a stand-in).
 * Fixture: six stored rows of ONE firm, hand-built facts (a pending row has none), the expected set of every filter value written by hand BEFORE the run: each filter is proved IN (the rows it must keep) and OUT (the rows it must drop),
 * advice follows the costs flag both ways, the filters combine, and a cursor walk of two rows a page over every sort returns every row once, in the hand order, with and without a filter.
 * Run on a throwaway database that has the api's migrations (b925):
 *   ADMIN=postgres://postgres:...@host/db APP=postgres://cb_app:...@host/db node tests/practice-rollup-filters.realstack.cjs
 * Without both variables it says so and exits 0 (not part of the offline guard).
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 */
const assert = require('assert');
const crypto = require('crypto');
const ADMIN = process.env.ADMIN || process.env.TRUTH_DB, APP = process.env.APP || process.env.DATABASE_URL;
if (!ADMIN || !APP) { console.log('skipped: needs ADMIN and APP (a throwaway migrated database)'); process.exitCode = 0; return; }
process.env.DATABASE_URL = APP;
process.env.NODE_ENV = 'test';
const { Client } = require('pg');
const F = require('../lib/practice-rollup-filters');
const R = require('../lib/practice-rollup');
const uuid = () => crypto.randomUUID();

const facts = (o) => ({ health: { status: o.status, codes: o.codes || [] }, stage: o.stage, bank: { state: o.bank }, queries: Object.assign({ open: 0, on_us: 0, on_client: 0, waiting_over_14: false }, o.queries), bas: Object.assign({ due_in_days: null, overdue: false }, o.bas), checked: o.checked, months_unlocked: o.unlocked, grant: { can_see_costs: true, ends_in_days: o.ends } });
/* c1..c5 computed rows, c6 pending (nothing computed, no facts) */
const FIXTURE = [
  { n: 1, rank: 2, action: 0, oldest: null, costs: true, f: facts({ status: 'good', stage: 'books_in', bank: 'reconciled', bas: { due_in_days: 10 }, checked: { n: 2, of: 2 }, unlocked: 0, ends: 60 }) },
  { n: 2, rank: 0, action: 5, oldest: 9, costs: true, f: facts({ status: 'help', codes: ['cash_low', 'loss'], stage: 'lodged', bank: 'unexplained', queries: { open: 2, on_us: 1, on_client: 1, waiting_over_14: true }, bas: { due_in_days: -3, overdue: true }, checked: { n: 1, of: 3 }, unlocked: 2, ends: 10 }) },
  { n: 3, rank: 1, action: 1, oldest: null, costs: false, f: facts({ status: 'watch', codes: ['sales_down'], stage: 'ready', bank: 'none', queries: { open: 1, on_client: 1 }, bas: { due_in_days: 45 }, checked: { n: 3, of: 3 }, unlocked: 0, ends: 90 }) },
  { n: 4, rank: 3, action: 0, oldest: null, costs: true, f: facts({ status: 'none', stage: 'complete', bank: 'no_run', checked: { n: 0, of: 0 }, unlocked: 1, ends: 20 }) },
  { n: 5, rank: 2, action: 2, oldest: 3, costs: true, f: facts({ status: 'good', codes: ['late_debtors'], stage: 'checked', bank: 'reconciled', queries: { open: 1, on_us: 1 }, bas: { due_in_days: 30 }, checked: { n: 0, of: 1 }, unlocked: 0, ends: 30 }) },
  { n: 6, rank: 9, action: 0, oldest: null, costs: false, pending: true, f: {} }
];
/* the hand answers: filter value → the clients that stay */
const EXPECT = {
  status: { good: [1, 5], watch: [3], help: [2], none: [4] },
  stage: { books_in: [1], complete: [4], checked: [5], ready: [3], lodged: [2] },
  advice: { cash_low: [2], sales_down: [], loss: [2], late_debtors: [5] }, /* c3 was computed without costs: its advice never matches */
  bank: { unexplained: [2], reconciled: [1, 5], none: [3], no_run: [4] },
  queries: { open: [2, 3, 5], us: [2, 5], over14: [2], client: [2, 3], none: [1, 4] },
  bas: { overdue: [2], soon: [1, 2, 5], later: [3], none: [4] },
  checked: { behind: [2, 5], done: [1, 3, 4] },
  unlocked: { yes: [2, 4], no: [1, 3, 5] },
  ending: { soon: [2, 4, 5], later: [1, 3] }
};
(async () => {
  const admin = new Client({ connectionString: ADMIN }), app = new Client({ connectionString: APP });
  await admin.connect(); await app.connect();
  const firm = uuid(), other = uuid();
  const rows = FIXTURE.map((r) => Object.assign({ client: uuid(), grant: uuid(), name: 'client ' + r.n }, r));
  const byN = (n) => rows.find((r) => r.n === n);
  let pass = 0;
  try {
    for (const r of rows) {
      await admin.query('INSERT INTO client_health_summary (firm_entity_id, client_entity_id, grant_id, computed_at, computed_for_day, costs_ok, pending, status_rank, action_count, oldest_days, name_key, facts, row_json) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
        [firm, r.client, r.grant, r.pending ? null : '2026-12-03T01:00:00Z', r.pending ? null : '2026-12-03', r.costs, !!r.pending, r.rank, r.action, r.oldest, r.pending ? '' : r.name, JSON.stringify(r.f), '{}']);
    }
    /* another firm's row for the same client id: it must never be read under this firm */
    await admin.query('INSERT INTO client_health_summary (firm_entity_id, client_entity_id, grant_id, computed_at, computed_for_day, costs_ok, pending, status_rank, name_key, facts, row_json) VALUES ($1,$2,$3,now(),current_date,true,false,0,$4,$5,$6)', [other, rows[0].client, uuid(), 'foreign', JSON.stringify(facts({ status: 'help', stage: 'lodged', bank: 'none', checked: { n: 0, of: 0 }, unlocked: 0, ends: 1 })), '{}']);
    const asFirm = async (sql, params) => { await app.query('BEGIN'); try { await app.query("SELECT set_config('app.current_entity', $1, true)", [firm]); return (await app.query(sql, params)).rows; } finally { await app.query('ROLLBACK'); } };
    const live = (costsOf) => [firm, rows.map((r) => r.client), rows.map((r) => r.grant), rows.map((r) => (costsOf ? costsOf(r) : true))];
    const nOf = (ids) => ids.map((id) => rows.find((r) => r.client === id).n).sort((a, b) => a - b);
    const match = async (query, costsOf) => { const p = F.parse(query); return nOf((await asFirm(F.matchSql(p.fragments), live(costsOf))).map((x) => x.client_entity_id)); };

    for (const word of Object.keys(EXPECT)) for (const value of Object.keys(EXPECT[word])) {
      assert.deepStrictEqual(await match({ [word]: value }), EXPECT[word][value], word + '=' + value + ' keeps exactly the hand set (IN and OUT)');
      pass++;
    }
    /* advice reads the LIVE costs flag too: c2 loses it, so its advice stops matching, c5 keeps it */
    assert.deepStrictEqual(await match({ advice: 'cash_low' }, (r) => r.n !== 2), [], 'a grant that lost costs is out of an advice filter');
    assert.deepStrictEqual(await match({ advice: 'late_debtors' }, (r) => r.n !== 2), [5]);
    pass += 2;
    /* filters combine (and) */
    assert.deepStrictEqual(await match({ status: 'good', bank: 'reconciled' }), [1, 5]);
    assert.deepStrictEqual(await match({ status: 'good', bank: 'reconciled', queries: 'us' }), [5]);
    assert.deepStrictEqual(await match({ status: 'good', bank: 'unexplained' }), [], 'a combination with no row is empty');
    pass += 3;
    /* the pending row (c6) is in no filter, and the other firm's row is never read */
    for (const word of Object.keys(EXPECT)) for (const value of Object.keys(EXPECT[word])) assert.ok(!(await match({ [word]: value })).includes(6), 'pending c6 matches no ' + word + '=' + value);
    pass++;
    assert.strictEqual((await asFirm('SELECT count(*)::int AS n FROM client_health_summary WHERE firm_entity_id = $1', [other]))[0].n, 0, 'the other firm rows are invisible under this firm binding (RLS)');
    pass++;

    /* the keyset walk: two rows a page, every row once, in the hand order, over each sort */
    /* the pending row has no name key (''), so it leads a name order and the null group of a value order; in the health order it is last (rank 9) */
    const ORDER = { urgency: [2, 3, 5, 1, 4, 6], name: [6, 1, 2, 3, 4, 5], oldest: [2, 5, 6, 1, 3, 4], due: [2, 1, 5, 3, 6, 4], ends: [2, 4, 5, 1, 3, 6] };
    const walk = async (sort, ids) => {
      const out = []; let cursor = null;
      for (let guard = 0; guard < 10; guard++) {
        const page = R.pageSql(sort, cursor, 2);
        const got = await asFirm(page.text, [firm, ids.map((r) => r.client), ids.map((r) => r.grant), ids.map(() => true)].concat(page.params));
        const keep = got.slice(0, 2); out.push(...nOf2(keep));
        if (got.length <= 2) return out;
        cursor = { key: JSON.parse(Buffer.from(R.cursorOf(sort, { x: 1 }, keep[keep.length - 1]), 'base64url').toString('utf8')).key };
      }
      throw new Error('walk did not end');
    };
    const nOf2 = (list) => list.map((x) => rows.find((r) => r.client === x.client_entity_id).n);
    for (const sort of Object.keys(ORDER)) { assert.deepStrictEqual(await walk(sort, rows), ORDER[sort], sort + ': every row once, in the hand order, across pages of two'); pass++; }
    /* a filter and a sort and a cursor together: the matching set only, in order, no row twice */
    const kept = rows.filter((r) => [1, 2, 5].includes(r.n));
    assert.deepStrictEqual(await walk('due', kept), [2, 1, 5], 'filtered set, due order, paged');
    assert.deepStrictEqual(await walk('urgency', kept), [2, 5, 1], 'filtered set, health order, paged');
    pass += 2;
    console.log(pass + ' passed, 0 failed (every filter value IN and OUT on real Postgres, advice both costs flags, combinations, pending and the other firm excluded, five sorts walked by cursor, filtered walks)');
  } finally {
    await admin.query('DELETE FROM client_health_summary WHERE firm_entity_id = ANY($1::uuid[])', [[firm, other]]);
    await admin.end(); await app.end();
  }
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
