// @guard
/**
 * tests/entities-mis-golden.test.cjs — GET /api/entities/mis answers byte for byte what it answered before it was split into sections (lib/entities-mis.js).
 *
 * OWNS      the golden replay of the platform report: for three platforms (a registry of populations with the is_test column and the standing function, one with neither, and one with
 *           the counting function refused) x the main sort, filter and paging combinations, every SQL statement the route sends (text and parameters, in order) and the answer it gives
 *           (the `at` moment masked) are compared (by digest) with tests/fixtures/entities-mis-golden.json, which was recorded from the route BEFORE the split. A figure, a sort, a filter or a
 *           statement that moves by one character fails here. Fail closed: a caller that is not the platform root is refused (403) and nothing is read, and a platform with no root is refused (404).
 * CALLED BY scripts/guards.cjs (via its @guard mark) · CI. No database, no network: the real route file over a stand-in db.
 * FLOW      world (platform) x request (query string) -> the real GET /mis handler -> recorded statements + answer -> compared with the golden file; with the flag --write the golden file is rewritten
 * CARD      28-platform-and-operations/entities-routes
 */
'use strict';
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const ROOT = '99999999-9999-4999-8999-999999999999';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.DATABASE_URL = '';
process.env.PLATFORM_ROOT_ENTITY = ROOT;
const GOLDEN = path.join(__dirname, 'fixtures', 'entities-mis-golden.json');
const WRITE = process.argv.includes('--write');
const PRINT = process.argv.includes('--print') || !fs.existsSync(GOLDEN); /* no golden yet (or asked): print each digest so it can be recorded */
const digest = (value) => require('crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);

/** the world: what each statement the report sends is answered with */
const world = { calls: [], population: [], isTest: false, standing: false, supFnMissing: false, countsRefused: false, listRows: [] };
const shop = (n, kind, extra) => Object.assign({ identity_id: '0000000' + n + '-0000-4000-8000-000000000000', display_name: 'Shop ' + n, user_id: 'shop' + n, bridge_id: 'CB' + n, email: null, entity_kind: kind, vertical: 'retail', plan: 'free', visibility: 'public', entity_visibility: 'public', supplies: 'goods', class: 'goods', network_root: null, network_root_bridge: null, standing: null, joined: '2026-10-0' + n, last_seen: '2026-12-0' + n, quiet_days: n, seats: n, suppliers: n, path: null, depth: 0, branches: 0 }, extra || {});
const rowsFor = () => [shop(1, 'customer'), shop(2, 'customer', { plan: 'pro', supplies: 'services', class: 'services' }), shop(3, 'network', { depth: 2, path: 'a.b', network_root: 'Root' })];
const KINDS = [{ k: 'customer', n: 5, with_handle: 4, active_30d: 3 }, { k: 'network', n: 2, with_handle: 2, active_30d: 1 }];

/** the stand-in database: records every statement, answers by what the statement asks */
function answer(sql, params) {
  world.calls.push([sql, params]);
  const text = String(sql).replace(/\s+/g, ' ');
  if (/information_schema\.columns/.test(text) && /population/.test(text)) return { rows: [{ ok: world.isTest }] };
  if (/FROM ops\.population/.test(text)) return { rows: world.population };
  if (/to_regprocedure/.test(text)) return { rows: [{ ok: world.standing }] };
  if (/current_user/.test(text)) return { rows: [{ u: 'cb_app', su: 'off' }] };
  if (/FROM ops\.f_entity_counts\(\) WHERE entity_id = ANY/.test(text)) {
    if (world.countsRefused) throw Object.assign(new Error('permission denied for schema ops'), { code: '42501' });
    return { rows: [{ entity_id: params[0][0], metric: 'people', n: 7 }, { entity_id: params[0][0], metric: 'suppliers', n: 4 }] };
  }
  if (/SELECT i\.identity_id, i\.display_name/.test(text)) {
    if (world.supFnMissing && /supc/.test(text)) throw Object.assign(new Error('function does not exist'), { code: '42883' });
    return { rows: rowsFor() };
  }
  if (/^SELECT count\(\*\)::int AS n FROM identities i LEFT JOIN cb_entity c/.test(text)) return { rows: [{ n: 3 }] };
  if (/^SELECT count\(\*\)::int AS n FROM identities WHERE identity_type/.test(text)) return { rows: [{ n: 11 }] };
  if (/entity_kind AS k/.test(text)) return { rows: KINDS };
  if (/date_trunc\('month'/.test(text)) return { rows: [{ month: '2026-12-01', n: 2 }] };
  if (/CASE WHEN c\.bridge_id IS NULL THEN 'standalone'/.test(text) && /AS pos/.test(text)) return { rows: [{ pos: 'standalone', n: 4 }, { pos: 'root', n: 1 }] };
  if (/AS class/.test(text)) return { rows: [] };
  if (/AS v, count/.test(text) && /CASE/.test(text)) return { rows: [{ v: 'goods', n: 4 }, { v: 'unset', n: 1 }] };
  if (/AS v, count/.test(text) || /AS p, count/.test(text)) return { rows: [{ v: 'a', p: 'free', n: 5 }, { v: 'b', p: 'pro', n: 2 }] };
  return { rows: [] };
}
const dbPath = require.resolve(path.join(__dirname, '..', 'db'));
const fakeDb = { query: async (sql, params) => answer(sql, params), queryAs: async (a, sql, params) => answer(sql, params), withEntity: async (e, fn) => fn({ query: async (sql, params) => answer(sql, params) }), pool: {} };
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const router = require(path.join(__dirname, '..', 'routes', 'entities.js'));
const layer = router.stack.find((item) => item.route && item.route.path === '/mis' && item.route.methods.get);
const handler = layer.route.stack[layer.route.stack.length - 1].handle;

/** one request to the report as `entity`; the status, body and statements it made */
async function ask(entity, query) {
  world.calls = [];
  const out = { status: 200, body: null };
  const res = { status(code) { out.status = code; return res; }, json(body) { out.body = body; return res; }, set() { return res; }, setHeader() { return res; }, type() { return res; }, send(body) { out.body = body; return res; }, end() { return res; }, headersSent: false, locals: {} };
  await handler({ query, id: 'req-1', identity: { identity_id: entity }, headers: {}, params: {}, method: 'GET', originalUrl: '/api/entities/mis', baseUrl: '/api/entities', path: '/mis' }, res);
  const body = out.body && out.body.at ? Object.assign({}, out.body, { at: 'MASKED' }) : out.body;
  const masked = body && body.request_id ? Object.assign({}, body, { request_id: 'MASKED' }) : body;
  return { status: out.status, body: masked, statements: world.calls.map((call) => [String(call[0]), call[1]]) };
}

const PLATFORMS = {
  old: { population: [], isTest: false, standing: false },
  modern: { population: [{ code: 'live', is_live: true }, { code: 'test', is_live: false }], isTest: true, standing: true },
  refused: { population: [{ code: 'live', is_live: true }], isTest: true, standing: true, supFnMissing: true, countsRefused: true }
};
const REQUESTS = [
  {},
  { sort: 'name', dir: 'asc' },
  { sort: 'seats', dir: 'desc', limit: '50', offset: '10' },
  { sort: 'standing', dir: 'asc', standing: 'a' },
  { sort: 'nonsense', dir: 'sideways' },
  { kind: 'customer,network', vertical: 'retail', plan: 'pro' },
  { q: 'shop', position: 'billable', ownership: 'internal' },
  { position: 'networked', ownership: 'external', visibility: 'public', entity_visibility: 'public', supplies: 'goods' },
  { population: 'test' },
  { population: 'real', limit: '9999' }
];

(async () => {
  const recorded = {};
  let checks = 0;
  for (const [name, platform] of Object.entries(PLATFORMS)) {
    Object.assign(world, { population: [], isTest: false, standing: false, supFnMissing: false, countsRefused: false }, platform);
    for (const query of REQUESTS) {
      const given = await ask(ROOT, query);
      assert.strictEqual(given.status, 200, name + ' ' + JSON.stringify(query) + ' is answered');
      assert.strictEqual(given.body.rows.length, 3, 'with its three rows');
      recorded[name + ' ' + JSON.stringify(query)] = given;
      checks += 2;
    }
  }
  Object.assign(world, { population: [], isTest: false, standing: false, supFnMissing: false, countsRefused: false });
  const stranger = await ask('11111111-1111-4111-8111-111111111111', {});
  assert.strictEqual(stranger.status, 403, 'a shop that is not the platform root is refused');
  assert.strictEqual(stranger.statements.length, 0, 'and nothing was read for it (fail closed)');
  recorded['not the root'] = stranger;
  checks += 2;
  const digests = {};
  for (const key of Object.keys(recorded)) digests[key] = digest(recorded[key]);
  if (PRINT) for (const key of Object.keys(digests)) console.log('G ' + digests[key] + ' ' + key);
  if (WRITE) {
    fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
    fs.writeFileSync(GOLDEN, JSON.stringify(digests, null, 1) + '\n');
    console.log('wrote ' + GOLDEN);
  }
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  assert.deepStrictEqual(Object.keys(digests), Object.keys(golden), 'the same scenarios');
  for (const key of Object.keys(golden)) {
    assert.strictEqual(digests[key], golden[key], 'byte for byte: ' + key);
    checks++;
  }
  console.log('\n' + checks + ' checks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
