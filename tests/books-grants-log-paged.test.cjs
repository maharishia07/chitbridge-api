// @guard
/**
 * tests/books-grants-log-paged.test.cjs - GET /api/books-grants/log SAYS WHEN IT CUT THE LIST: `total` and `next` (14 Dec 2026, additive).
 *
 * OWNS      the proof of lib/books-grant.js looksPage() (looks() stays the plain list): the statement reads limit + 1 rows (page-limit.peek) so `next` is a cursor only when another page exists
 *           (exactly limit rows = null); following `next` reaches every look once (order at DESC, log_id DESC, so looks with the SAME moment are neither missed nor repeated);
 *           `total` counts the looks under the same grant_id filter for THIS owner only (another shop's looks are never counted, never paged); a cursor this list did not give is 400 CURSOR_INVALID.
 * CALLED BY the test library (api T1). No database, no network: db.withEntity is a stand-in that answers the statement the way Postgres would (same filter, same order, same row cut).
 * RED MUTATIONS each check names: (a) LIMIT $3 without + 1 -> `limit+1 rows gives next` fails; (b) ORDER BY at DESC only -> the tie check loses or repeats a row;
 *           (c) count without grantor_entity -> the other-shop check counts it; (d) a cursor read as a bare date -> the bad-cursor check passes a made-up marker.
 */
'use strict';
const assert = require('assert');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = ''; process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const db = require('../db');

const MINE = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222';
const GRANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', GRANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
let nextId = 1;
const table = [];
const add = (grantor, grant, atMs) => table.push({ log_id: nextId++, grantor_entity: grantor, grant_id: grant, at: new Date(atMs) });
const cursorAt = (row) => row.at.toISOString().replace('Z', '000'); /* to_char(... 'YYYY-MM-DD"T"HH24:MI:SS.US') */
const before = (row, atText, id) => cursorAt(row) < atText || (cursorAt(row) === atText && row.log_id < Number(id));
/* the columns the statement selects, in its order (log_id, cursor_at and total_rows are the helpers) */
const shown = (row, total) => ({ at: row.at, grant_id: row.grant_id, grantee_entity: 'G', actor_identity_id: null, preset: null, actor_name: null, actor_entity_name: null, route_pattern: '/x', query_shape: null, status: 200, outcome: 'allowed', log_id: row.log_id, cursor_at: cursorAt(row), total_rows: total });

/* the statements of looks(), answered as Postgres would: the filter, the tuple cursor, ORDER BY at DESC, log_id DESC, LIMIT, and the count of the filter on every row */
const statements = [];
db.withEntity = async (entity, fn) => fn({
  query: async (sql, params) => {
    statements.push(sql);
    const [grantor, grant, limit, atText, id] = params;
    const mine = table.filter((r) => r.grantor_entity === grantor && (grant == null || r.grant_id === grant));
    if (/^SELECT count/.test(sql.trim())) return { rows: [{ total_rows: mine.length }] };
    const ordered = mine.filter((r) => atText == null || before(r, atText.replace(/Z$/, ''), id)).sort((a, b) => b.at - a.at || b.log_id - a.log_id).slice(0, limit);
    return { rows: ordered.map((r) => shown(r, mine.length)) };
  }
});
const grants = require('../lib/books-grant');

let n = 0;
const check = (name, fn) => Promise.resolve().then(fn).then(() => { n++; }, (e) => { console.log('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; });
const walk = async (query) => {
  const seen = []; let page = await grants.looksPage(MINE, query);
  for (let guard = 0; guard < 50; guard++) { seen.push(page); if (!page.next) break; page = await grants.looksPage(MINE, Object.assign({}, query, { after: page.next })); }
  return seen;
};
const cursorOf = (text) => Buffer.from(text, 'utf8').toString('base64url');

(async () => {
  for (let i = 0; i < 5; i++) add(MINE, GRANT_A, T0 + i * 1000); /* 5 looks of mine, all different moments */
  for (let i = 0; i < 4; i++) add(OTHER, GRANT_A, T0 + i * 1000); /* another shop's looks: never counted, never paged */

  await check('limit+1 rows gives next (RED: LIMIT without + 1)', async () => {
    const first = await grants.looksPage(MINE, { limit: '4' });
    assert.strictEqual(first.looks.length, 4); assert.strictEqual(first.total, 5);
    assert.strictEqual(typeof first.next, 'string');
  });
  await check('exactly limit rows gives next null', async () => {
    const all = await grants.looksPage(MINE, { limit: '5' });
    assert.strictEqual(all.looks.length, 5); assert.strictEqual(all.next, null); assert.strictEqual(all.total, 5);
  });
  await check('the default first page keeps the old keys, newest first, no helper column', async () => {
    const page = await grants.looksPage(MINE, {});
    assert.deepStrictEqual(Object.keys(page.looks[0]), ['at', 'grant_id', 'grantee_entity', 'actor_identity_id', 'preset', 'actor_name', 'actor_entity_name', 'route_pattern', 'query_shape', 'status', 'outcome']);
    assert.ok(page.looks[0].at > page.looks[4].at);
  });
  await check('following next reaches every look once (RED: a cursor that repeats or skips)', async () => {
    const pages = await walk({ limit: '2' });
    assert.deepStrictEqual(pages.map((p) => p.looks.length), [2, 2, 1]);
    const ats = pages.flatMap((p) => p.looks.map((r) => r.at.getTime()));
    assert.strictEqual(new Set(ats).size, 5); assert.deepStrictEqual(ats, ats.slice().sort((a, b) => b - a));
    assert.ok(pages.every((p) => p.total === 5), 'total is the whole log on every page');
    assert.strictEqual(pages[2].next, null);
  });
  await check('same time-stamp ties: none lost, none twice (RED: ORDER BY at only)', async () => {
    for (let i = 0; i < 6; i++) add(MINE, GRANT_B, T0 + 99000); /* six looks at ONE moment */
    const pages = await walk({ limit: '4', grant_id: GRANT_B });
    assert.deepStrictEqual(pages.map((p) => p.looks.length), [4, 2]);
    assert.strictEqual(pages[0].total, 6);
    const everything = await walk({ limit: '3' }); /* the whole log: 11 looks across the tie */
    assert.strictEqual(everything.flatMap((p) => p.looks).length, 11);
  });
  await check('another shop is never counted or paged (RED: count without grantor_entity)', async () => {
    const other = await grants.looksPage(OTHER, { limit: '2' });
    assert.strictEqual(other.total, 4); assert.strictEqual(other.looks.length, 2);
    const mine = await grants.looksPage(MINE, { limit: '200' });
    assert.strictEqual(mine.total, 11); assert.strictEqual(mine.looks.length, 11);
    assert.ok(statements.every((s) => /grantor_entity = \$1/.test(s)), 'every statement, count included, filters on the owner');
  });
  await check('a page past the end has no row to carry the count: total is asked again, never a wrong 0', async () => {
    const past = await grants.looksPage(MINE, { limit: '5', after: cursorOf('2000-01-01T00:00:00.000000Z|1') });
    assert.strictEqual(past.looks.length, 0); assert.strictEqual(past.total, 11); assert.strictEqual(past.next, null);
  });
  await check('a bad cursor is the one 400 CURSOR_INVALID (RED: a loose cursor read)', async () => {
    for (const bad of ['nonsense', cursorOf('2026-12-01|5'), cursorOf('2026-13-45T99:00:00.000000Z|5')]) {
      await assert.rejects(grants.looksPage(MINE, { after: bad }), (e) => e.status === 400 && e.code === 'CURSOR_INVALID' && /page marker/.test(e.words), bad);
    }
    assert.ok((await grants.looksPage(MINE, { after: '' })).looks.length > 0, 'an empty after is none asked');
  });
  console.log('\n' + n + ' checks');
})();
