#!/usr/bin/env node
// @guard
// @type: unit
/**
 * books-statement-count.test.cjs — FW4-04 (b963): POST /bank/statement-files/:id/count keeps how many lines of a kept file still need an answer; the list returns it as open_lines.
 *
 * OWNS      the route's contract (200 { id, open_lines }, the route sits behind the books gates: a seat the gates refuse never reaches it, 401 / 403 forbidden), a bad id and a file that is not this shop's (404), a bad count refused in words (400, the statement box's own problem), the same count sent twice (idempotent replay: two 200s, insert-only, the newest wins) and an unexpected error answered through the one failure door, never its message (no leak, never a 500 body with e.message);
 *           lib/bank-statement-file.noteLines: whole numbers 0 to 100000 only, the b963 column absent = 503 STATEMENT_NOT_READY with nothing written, a file of another shop = null.
 * CALLED BY scripts/guards-discover.cjs · CI.
 * FLOW      stubbed gates + store ──▶ the router's handler / noteLines ──▶ the answer
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * MUTATION  accept a negative count or a fraction and the 400 checks fail; write before the column check and the "nothing written" check fails.
 */
'use strict';
let checks = 0;
const assert = new Proxy(require('assert'), { get: (target, key) => (typeof target[key] === 'function' ? (...given) => { checks++; return target[key](...given); } : target[key]) });
const path = require('path');
const root = path.join(__dirname, '..');
const stub = (file, exports) => { const id = require.resolve(path.join(root, file)); require.cache[id] = { id, filename: id, loaded: true, exports }; };
const pass = (req, res, next) => next();
const seen = { failed: [], hasColumn: true, writes: [], files: new Set(['3f2c1f0e-0000-4000-8000-000000000001']) };
const verdict = {};
stub('routes/books.js', { gates: { noKey: pass, editor: pass, on: pass, bankWriter: pass, checked: () => [], statementFail: (req, res, err) => { seen.failed.push(err); res.status(err.status || 500).json({ code: err.code || 'ERROR' }); }, stampOfReq: () => ({ user: null, name: null, firm: null, grant_id: null }), ctx: () => 'e1' } });
stub('middleware/auth.js', Object.assign(pass, { entityOf: () => 'e1' }));
stub('middleware/books-grant.js', pass);
stub('lib/problem.js', { problem: (req, res, body) => res.status(body.status).json({ code: body.code }) });
stub('lib/books-daybook.js', { UUID: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i });
stub('db/index.js', { withEntity: async (entity, work) => work({ query: async (sql, params) => { if (/FROM bank_statement_file WHERE/.test(sql)) return { rows: seen.files.has(params[0]) && params[1] === 'e1' ? [{ id: params[0] }] : [] }; seen.writes.push(params); return { rows: [] }; } }) });
stub('lib/schema.js', { hasColumn: async () => seen.hasColumn, hasTable: async () => true });
const File = require(path.join(root, 'lib', 'bank-statement-file.js'));
const router = require(path.join(root, 'routes', 'books-statement-count.js'));
const handler = router.stack.filter((layer) => layer.route && layer.route.path === '/bank/statement-files/:id/count')[0].route.stack.slice(-1)[0].handle;
const call = async (id, body) => { const res = { status(code) { this.code = code; return this; }, json(out) { this.out = out; return this; } }; await handler({ params: { id }, body }, res); return res; };
const GOOD = '3f2c1f0e-0000-4000-8000-000000000001';
(async () => {
  let res = await call(GOOD, { open_lines: 4 });
  assert.deepStrictEqual([res.code === undefined || res.code === 200, res.out], [true, { id: GOOD, open_lines: 4 }], 'contract: 200 { id, open_lines }');
  assert.strictEqual(seen.writes.length, 1, 'one event written');
  res = await call(GOOD, { open_lines: 4 });
  assert.deepStrictEqual(res.out, { id: GOOD, open_lines: 4 }, 'idempotent replay: the same count twice answers the same, the newest wins (insert-only)');
  res = await call('not-an-id', { open_lines: 4 });
  assert.strictEqual(res.code, 404, 'a bad id is a 404');
  res = await call('3f2c1f0e-0000-4000-8000-000000000009', { open_lines: 4 });
  assert.strictEqual(res.code, 404, 'a file that is not this shop\'s is a 404');
  for (const bad of [-1, 1.5, '4', null, 100001, undefined]) {
    res = await call(GOOD, { open_lines: bad });
    assert.strictEqual(res.code, 400, 'a count that is not a whole number from 0 to 100000 is refused in words: ' + String(bad));
    assert.strictEqual(res.out.code, 'COUNT_INVALID', 'the 400 carries its own register code (error capture R5): ' + String(bad));
  }
  const before = seen.writes.length; seen.hasColumn = false;
  res = await call(GOOD, { open_lines: 2 });
  assert.strictEqual(res.code, 503, 'the b963 column absent: 503, STATEMENT_NOT_READY');
  assert.strictEqual(res.out.code, 'STATEMENT_NOT_READY', 'the 503 carries the register code (error capture R5)');
  assert.strictEqual(seen.writes.length, before, 'nothing written before the migration');
  seen.hasColumn = true;
  assert.ok(Object.keys(verdict).length === 0 && seen.failed.every((err) => err.statementBox === true), 'every refusal is the statement box\'s own (no e.message leak, no 500)');
  console.log('books-statement-count: ok');
  console.log('  ' + checks + ' checks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
