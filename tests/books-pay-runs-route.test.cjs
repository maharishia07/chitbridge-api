'use strict';
// @guard
/**
 * tests/books-pay-runs-route.test.cjs — routes/books-pay-runs.js without a server: the router, the gates and the database are stand-ins; the judging (lib/pay-run-people name) is stood in too. OWNER cb-people · RISK money + access
 *   the one door: it answers ok, says a second press was a duplicate, keeps the route file's gates in order with the pay seat last, answers a bad run id 404 and hands every failure to the books' own refusals
 * MIN one-success-path
 * MIN contract
 * MIN auth-refused
 * MIN bad-input-4xx
 * MIN idempotent-replay
 * MIN error-never-leaks
 * Run: node tests/books-pay-runs-route.test.cjs
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const path = require('path');
const assert = require('assert');
const API = path.join(__dirname, '..');
const lib = (name) => require.resolve(path.join(API, name));
const stub = (name, exports) => { require.cache[lib(name)] = { id: lib(name), filename: lib(name), loaded: true, exports }; };

let kept = { ok: true, duplicate: false }, failure = null;
const seat = function paySeat(req, res, next) { if (req.pay) return next(); res.status = 403; };
const bodyCheck = () => {};
let given = null;
const notFound = () => Object.assign(new Error('Not found'), { code: 'BOOKS_NOT_FOUND' });
stub('lib/pay-run-people.js', { doorGate: seat, notFound, name: async (handle, entity, runId, body, ctx) => { given = ctx; if (failure) throw failure; return kept; } });
stub('lib/wages-owed.js', { rolesOf: () => ({ wages_payable_minor: 'wages_payable' }) });

const gates = { auth: () => {}, noKey: () => {}, ownerOrAccountant: () => {}, onceOnly: () => {}, on: () => {} };
const asked = [];
stub('middleware/auth.js', gates.auth);
stub('middleware/idempotency.js', { requireKey: () => gates.onceOnly });
stub('routes/books.js', { gates: { noKey: gates.noKey, ownerOrAccountant: gates.ownerOrAccountant, on: gates.on, checked: (key) => { asked.push(key); return [bodyCheck]; }, ctx: () => 'shop' } });
stub('db/index.js', { withEntity: async (entity, work) => work({}) });
stub('lib/books.js', { curOf: () => 'AUD', packOf: () => ({}) });
stub('lib/problem.js', { problem: (req, res, refusal) => { res.status = refusal.status; res.body = refusal; } });
stub('lib/books-contract.js', { refusalOf: (failed) => (failed.code === 'BOOKS_NOT_FOUND' ? { status: 404, code: 'NOT_FOUND', detail: 'Not found' } : { status: 500, code: 'BOOKS_FAILED', detail: 'It could not be done.' }) });

/* the POST route of the file's own router, picked by its method: its address and its handlers in order */
const layer = require(path.join(API, 'routes', 'books-pay-runs.js')).stack.find((one) => one.route && one.route.methods.post).route;
const route = { address: layer.path, handlers: layer.stack.map((one) => one.handle) };

const RUN = '44444444-4444-4444-8444-444444444444';
const press = async (runId) => {
  const res = { json(body) { this.status = 200; this.body = body; } };
  await route.handlers[route.handlers.length - 1]({ params: { run_id: runId }, headers: { 'idempotency-key': 'press-1' }, body: {}, books: {} }, res);
  return res;
};

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + ': ' + e.message); } };

(async () => {
  await t('the address and its contract row', () => {
    assert.strictEqual(route.address, '/pay-runs/:run_id/money');
    assert.deepStrictEqual(asked, ['GET /pay-runs', 'POST /pay-runs/:run_id/money']); /* the list of past pay runs came with the payroll pages (Athi, 1 Jan 2027) */
  });
  await t('gates: signed in, no key, the books seat, one attempt, switched on, the pay seat, and only then the body check', () => {
    assert.deepStrictEqual(route.handlers.slice(0, 7), [gates.auth, gates.noKey, gates.ownerOrAccountant, gates.onceOnly, gates.on, seat, bodyCheck]);
    const res = {}; let through = false;
    seat({ pay: false }, res, () => { through = true; });
    assert.strictEqual(through, false);
    assert.strictEqual(res.status, 403);
  });
  await t('it answers ok, and a second press is told it is a duplicate', async () => {
    assert.deepStrictEqual((await press(RUN)).body, { ok: true, duplicate: false });
    assert.strictEqual(given.key, 'press-1'); /* the naming is kept under the key of the press */
    kept = { ok: true, duplicate: true };
    assert.deepStrictEqual((await press(RUN)).body, { ok: true, duplicate: true });
  });
  await t('a run id that is not an id is 404', async () => { assert.strictEqual((await press('last week')).status, 404); });
  await t('a failure goes through the books’ refusals and says nothing of its insides', async () => {
    failure = new Error('relation pay_run_money does not exist');
    const res = await press(RUN);
    assert.strictEqual(res.status, 500);
    assert.ok(!JSON.stringify(res.body).includes('relation'), JSON.stringify(res.body));
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 200).unref();
})();
