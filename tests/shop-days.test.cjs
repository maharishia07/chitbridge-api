/**
 * shop-days.test.cjs — the shop's own list of days (lib/shop-days, routes/shop-days, lib/shop-days-contract; REQ-SHOP-HOLIDAYS).
 * The library: what is cleaned at the door, one entry for one day, kind and name, the refusal of a second add that differs only in "every year", the 500 cap, a table that is not there yet (503, refused closed).
 * The doors: success, the contract's three operations, a key and a co-assist refused (403, OWNER_ONLY), a bad input (4xx), the same add twice (idempotent replay), and a fault that answers 500 without its message (no leak).
 * Pure: a stand-in database in memory. Run: node tests/shop-days.test.cjs
 */
// @guard
// @type: unit
'use strict';
let checks = 0;
const assert = new Proxy(require('assert'), { get: (target, key) => (typeof target[key] === 'function' ? (...given) => { checks++; return target[key](...given); } : target[key]) });
const path = require('path');
const root = path.join(__dirname, '..');
const stub = (file, exports) => { const id = require.resolve(path.join(root, file)); require.cache[id] = { id, filename: id, loaded: true, exports }; };

/** the one table in memory, answering the statements the library sends */
const table = { rows: [], fail: null };
const db = {
  async query(sql, params) {
    if (/^SELECT count/.test(sql)) return { rows: [{ n: table.rows.length }] };
    if (/^INSERT/.test(sql)) {
      const [, date, name, kind, every_year] = params;
      const row = { id: '3f2c1f0e-0000-4000-8000-' + String(table.rows.length + 1).padStart(12, '0'), date, name, kind, every_year };
      table.rows.push(row);
      return { rows: [row] };
    }
    if (/^DELETE/.test(sql)) {
      const at = table.rows.findIndex((row) => row.id === params[1]);
      return { rows: at >= 0 ? table.rows.splice(at, 1) : [] };
    }
    if (/lower\(name\)/.test(sql)) return { rows: table.rows.filter((row) => row.date === params[1] && row.kind === params[2] && row.name.toLowerCase() === params[3].toLowerCase()) };
    return { rows: table.rows.slice() };
  }
};
const withEntity = async (entity, work) => {
  if (table.fail) throw table.fail;
  return work(db);
};
stub('db/index.js', { withEntity });
const changes = []; /* what the one change writer (books_change_log) was handed */
stub('lib/books-store.js', { logChange: async (handle, entity, change) => { changes.push(change); } });
stub('middleware/auth.js', Object.assign((req, res, next) => next(), { entityOf: () => 'shop' }));
stub('lib/problem.js', Object.assign({}, require('../lib/problem'), { problem: (req, res, body) => res.status(body.status).json({ code: body.code, detail: body.detail }) })); /* the real module, only its answer replaced */

const shopDays = require('../lib/shop-days');
const contract = require('../lib/shop-days-contract');
const router = require('../routes/shop-days');

/** every middleware of one door in turn, as express would run them */
async function call(method, at, req) {
  const route = router.stack.filter((layer) => layer.route && layer.route.path === at && layer.route.methods[method])[0].route;
  const res = { status(code) { this.code = code; return this; }, json(out) { this.out = out; return this; } };
  const asked = Object.assign({ method: method.toUpperCase(), baseUrl: '/api/shop-days', route, params: {}, query: {}, body: {}, identity: { identity_id: 'me', identity_type: 'entity' } }, req);
  for (const layer of route.stack) {
    let passed = false;
    await layer.handle(asked, res, () => { passed = true; });
    if (!passed) break;
  }
  return res;
}

const PONGAL = { date: '2027-01-14', name: '  Pongal ', kind: 'holiday' };
const reset = () => { table.rows.length = 0; table.fail = null; };

async function library() {
  for (const [body, code] of [
    [{ ...PONGAL, date: '2027-02-29' }, 'DAY_NOT_A_DATE'],
    [{ ...PONGAL, date: '2027-13-01' }, 'DAY_NOT_A_DATE'],
    [{ ...PONGAL, date: '1999-12-31' }, 'DAY_NOT_A_DATE'],
    [{ ...PONGAL, name: '   ' }, 'DAY_NO_NAME'],
    [{ ...PONGAL, name: 'x'.repeat(61) }, 'DAY_NAME_LONG'],
    [{ ...PONGAL, kind: 'leave' }, 'DAY_KIND_UNKNOWN']
  ]) assert.strictEqual(shopDays.checkEntry(body).code, code, code);

  reset();
  const first = await shopDays.addDay(withEntity, 'shop', PONGAL, 'me');
  assert.strictEqual(first.added, true);
  assert.strictEqual(first.entry.name, 'Pongal');
  assert.strictEqual((await shopDays.addDay(withEntity, 'shop', { ...PONGAL, name: 'PONGAL' }, 'me')).added, false);
  assert.strictEqual(table.rows.length, 1);
  const other = await shopDays.addDay(withEntity, 'shop', { ...PONGAL, every_year: true }, 'me');
  assert.strictEqual(other.refused.code, 'DAY_ALREADY_THERE');
  assert.ok(/different every-year choice/.test(other.refused.detail));
  assert.deepStrictEqual([changes.length, changes[0].field, changes[0].by], [1, 'added', 'me'], 'the add is recorded once; a replay and a refusal record nothing');
  assert.strictEqual(shopDays.checkEntry({ ...PONGAL, name: 'Pon\u0000gal' }).entry.name, 'Pongal', 'a control character is dropped');
  assert.strictEqual(shopDays.checkEntry({ ...PONGAL, name: '\u0000\u0007' }).code, 'DAY_NO_NAME', 'only control characters is no name');
  assert.strictEqual((await shopDays.addDay(withEntity, 'shop', { ...PONGAL, kind: 'busy' }, 'me')).added, true, 'a day may carry two entries');
  for (let index = table.rows.length; index < shopDays.MOST; index++) table.rows.push({ id: 'f' + index, date: '2030-01-01', name: 'n' + index, kind: 'busy', every_year: false });
  assert.strictEqual((await shopDays.addDay(withEntity, 'shop', { ...PONGAL, name: 'Another' }, 'me')).refused.code, 'DAY_LIST_FULL');

  reset();
  table.fail = Object.assign(new Error('no table'), { code: '42P01' });
  assert.deepStrictEqual(await shopDays.list(withEntity, 'shop'), { kept: false, entries: [] });
  assert.strictEqual((await shopDays.addDay(withEntity, 'shop', PONGAL, 'me')).refused.code, 'SHOP_DAYS_NOT_READY', 'no table: the write is refused closed, 503');
  assert.strictEqual(await shopDays.remove(withEntity, 'shop', 'f1'), false);
}

async function doors() {
  reset();
  assert.deepStrictEqual(Object.keys(contract.ROUTES), ['GET /', 'POST /', 'DELETE /:id'], 'contract: three operations');
  const added = await call('post', '/', { body: PONGAL });
  assert.strictEqual(added.out.added, true, 'success: added');
  const again = await call('post', '/', { body: PONGAL });
  assert.deepStrictEqual([again.out.added, again.out.entry.id], [false, added.out.entry.id], 'idempotent replay: the same add answers the same entry');
  assert.strictEqual((await call('get', '/', {})).out.entries.length, 1);
  const staff = { identity: { identity_id: 'a', identity_type: 'actor', parent_entity_id: 'shop' } };
  for (const who of [{ api_key: 'k' }, staff]) assert.strictEqual((await call('post', '/', Object.assign({ body: PONGAL }, who))).code, 403, 'a key and a co-assist are forbidden to add');
  assert.strictEqual((await call('delete', '/:id', Object.assign({ params: { id: added.out.entry.id } }, staff))).out.code, 'OWNER_ONLY');
  assert.strictEqual((await call('post', '/', { body: { ...PONGAL, name: '' } })).code, 422, 'bad input is a 4xx in words');
  const extra = await call('post', '/', { body: { ...PONGAL, entity_id: 'another' } });
  assert.ok(extra.code >= 400 && extra.code < 500, 'a field the door does not take is refused');
  const kept = table.rows.length;
  for (const every_year of ['true', 1, null]) {
    const asText = await call('post', '/', { body: { ...PONGAL, name: 'Another', every_year } });
    assert.ok(asText.code >= 400 && asText.code < 500, 'every year is true or false, nothing else: ' + String(every_year));
  }
  assert.strictEqual(table.rows.length, kept, 'nothing was stored for them');
  assert.strictEqual((await call('delete', '/:id', { params: { id: 'not-an-id' } })).code, 404);
  assert.strictEqual((await call('delete', '/:id', { params: { id: added.out.entry.id } })).out.removed, true);
  const last = changes[changes.length - 1];
  assert.deepStrictEqual([last.field, last.by, last.row_id, JSON.parse(last.old).name], ['removed', 'me', added.out.entry.id, 'Pongal'], 'the removal keeps who and what');
  table.fail = new Error('password=secret');
  const broken = await call('get', '/', {});
  assert.strictEqual(broken.code, 500);
  assert.ok(!JSON.stringify(broken.out).includes('secret'), 'no leak of e.message');
}

(async () => {
  await library();
  await doors();
  console.log('shop-days: ok');
  console.log('  ' + checks + ' checks');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
