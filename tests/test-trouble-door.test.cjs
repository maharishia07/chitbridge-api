/**
 * test-trouble-door.test.cjs — GET /api/test/trouble answers 200 only on a test server for a test shop; with the live posture it is 404 even for a shop marked is_test.
 * Run: node tests/test-trouble-door.test.cjs
 */
'use strict';
const assert = require('assert');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
let posture = true, shopIsTest = true, reads = 0;
const stand = (file, exports) => {
  const full = require.resolve(path.join(root, file));
  require.cache[full] = Object.assign(new Module(full), { exports, loaded: true, filename: full });
};
const auth = (req, res, next) => next();
auth.entityOf = () => 'shop-1';
stand('middleware/auth', auth);
stand('db', { query: async () => { reads++; return { rows: [{ is_test: shopIsTest }] }; } });
stand('lib/fault-switch', { postureIsTest: () => posture });
const router = require(path.join(root, 'routes', 'test-trouble'));

const ask = async () => {
  const res = { code: 200, body: null, locals: {}, status(n) { this.code = n; return this; }, set() {}, getHeader() {}, json(b) { this.body = b; return this; } };
  await router.troubleDoor({ headers: {}, originalUrl: '/api/test/trouble' }, res, (e) => { throw e; });
  return res;
};

(async () => {
  let res = await ask();
  assert.strictEqual(res.code, 200, 'a test server, a test shop');
  assert.deepStrictEqual(res.body, { ok: true });
  shopIsTest = false;
  res = await ask();
  assert.strictEqual(res.code, 404, 'a test server, a real shop');
  shopIsTest = true; posture = false; reads = 0;
  res = await ask();
  assert.strictEqual(res.code, 404, 'the live posture: 404 even for a shop marked is_test');
  assert.strictEqual(reads, 0, 'and nothing is read');
  const rows = [{ source_ref: 'manual:bank:abc:1' }, { source_ref: 'pay:9', pay_ref: 'bank:abc:2' }, { source_ref: 'manual:bank:abc:1' }, { source_ref: 'chit:5', chit_ref: 'bank:abc:3' }, { source_ref: 'manual:bank:abc:9' }];
  assert.deepStrictEqual(router.countRefs(rows, ['bank:abc:1', 'bank:abc:2', 'bank:abc:3', 'bank:abc:4']), { books: 3, twice: 1 }, 'three of the four asked are in, one of them twice; a line not asked is not counted');
  console.log('  ✓ 4 cases passed');
})().catch((e) => { console.log('  ✗ ' + e.message); process.exit(1); });
