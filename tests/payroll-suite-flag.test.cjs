#!/usr/bin/env node
// @guard
// @type: unit
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK privacy
 * tests/payroll-suite-flag.test.cjs — S01 (23 Dec 2026): the one switch of the dark payroll build, policy_flags.payroll_suite. No database: the shop's flags are a spy.
 * OWNS      off by default and only an explicit 'on' opens it · owner-only to write (refusalFor) · the gate answers 409 PAYROLL_SUITE_OFF BEFORE anything else is read, and lets an 'on' shop through · the four older pay flags are unchanged · the route guard: every route in a payroll-suite route file, or marked `@suite`, carries suiteGate (the scanner is shown to catch a route without it)
 * CALLED BY scripts/guards.cjs · CI
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.DATABASE_URL = '';
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const HERE = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + String((e && e.message) || e).slice(0, 400)); } };
const policy = require(path.join(HERE, 'lib', 'policy'));
const payPolicy = require(path.join(HERE, 'lib', 'policy-payroll'));

/* the route files the plan names for the suite (a new file in the plan is added here), and the marker for a route that lives in a shared file such as routes/people.js */
const SUITE_ROUTE_FILES = ['routes/people-leave.js', 'routes/people-calendar.js', 'routes/payroll.js', 'routes/people-payslip.js'];
const ROUTE_LINE = /^\s*router\.(get|post|put|patch|delete)\(/;
/** the route lines of a source that must carry the gate and do not → [line numbers] (wholeFile: every route counts; else only a line the line above marks `@suite`) */
function ungated(source, wholeFile) {
  const lines = source.split('\n');
  const bad = [];
  lines.forEach((line, at) => {
    if (!ROUTE_LINE.test(line)) return;
    const marked = wholeFile || /@suite\b/.test(lines[at - 1] || '') || /@suite\b/.test(line);
    if (marked && !/\bsuiteGate\b/.test(line)) bad.push(at + 1);
  });
  return bad;
}
const run = (flags) => new Promise((resolve) => {
  const out = { nexted: false, status: null, body: null, read: 0 };
  policy.get = async () => { out.read++; return flags; };
  const res = { status(c) { out.status = c; return res; }, json(p) { out.body = p; return res; }, setHeader() {}, type() { return res; }, send(p) { out.body = p; return res; } };
  payPolicy.suiteGate(() => 'e1')({ headers: {}, get: () => null, params: {}, identity: { identity_id: 'i1' } }, res, () => { out.nexted = true; resolve(out); });
  setImmediate(() => resolve(out));
});

(async () => {
  console.log('\nS01 payroll_suite flag');
  await t('the flag exists, defaults to off, and is OWNER-written (a staff PATCH is refused with the owner sentence)', () => {
    const row = policy.FLAGS.payroll_suite;
    assert.ok(row, 'payroll_suite is a policy flag');
    assert.strictEqual(row.def, 'off');
    assert.deepStrictEqual(row.options, ['off', 'on']);
    assert.strictEqual(row.may, 'owner');
    assert.ok(policy.refusalFor({ payroll_suite: 'on' }, false), 'a non-owner is refused');
    assert.strictEqual(policy.refusalFor({ payroll_suite: 'on' }, true), null);
  });
  await t('suiteOn is true only for an explicit on (missing, off, empty, odd text are all off)', () => {
    assert.strictEqual(payPolicy.suiteOn({ payroll_suite: 'on' }), true);
    for (const flags of [undefined, null, {}, { payroll_suite: 'off' }, { payroll_suite: 'ON' }, { payroll_suite: true }, { pay_calc_door: 'on' }]) assert.strictEqual(payPolicy.suiteOn(flags), false);
    assert.strictEqual(payPolicy.suiteRefusal({}).code, 'PAYROLL_SUITE_OFF');
    assert.strictEqual(payPolicy.suiteRefusal({ payroll_suite: 'on' }), null);
  });
  await t('the four older pay flags keep their defaults and rows', () => {
    assert.strictEqual(policy.FLAGS.pay_run_owner_approves.def, 'off');
    assert.strictEqual(policy.FLAGS.pay_frequency.def, 'unset');
    assert.strictEqual(policy.FLAGS.whm_employer_registered.def, 'off');
    assert.strictEqual(policy.FLAGS.pay_calc_door.def, 'off');
    assert.strictEqual(payPolicy.payCalcOn({ payroll_suite: 'on' }), false, 'the suite does not open the calculation door');
    assert.strictEqual(payPolicy.suiteOn({ pay_calc_door: 'on', pay_run_owner_approves: 'on' }), false, 'the older flags do not open the suite');
  });
  await t('gate, flag off: 409 PAYROLL_SUITE_OFF with a sentence, the flags read once, the route never reached', async () => {
    const out = await run({});
    assert.strictEqual(out.nexted, false);
    assert.strictEqual(out.status, 409);
    assert.strictEqual(out.body.code, 'PAYROLL_SUITE_OFF');
    assert.ok(out.body.detail && /switched off/.test(out.body.detail));
    assert.strictEqual(out.read, 1);
  });
  await t('gate, flag on: the request goes on to the route', async () => {
    const out = await run({ payroll_suite: 'on' });
    assert.strictEqual(out.nexted, true);
    assert.strictEqual(out.status, null);
  });
  await t('the code is a register row (409, a sentence, owned by people)', () => {
    const row = require(path.join(HERE, 'docs', 'error-codes.json')).codes.find((c) => c.code === 'PAYROLL_SUITE_OFF');
    assert.ok(row && row.status === '409' && row.owner_area === 'people' && row.shopkeeper && row.shopkeeper !== 'PENDING');
  });
  await t('the route guard: a route without the gate is caught (mutant), a gated one passes', () => {
    assert.deepStrictEqual(ungated("router.get('/a', auth, async () => {})\n", true), [1]);
    assert.deepStrictEqual(ungated("router.get('/a', auth, suiteGate(auth.entityOf), async () => {})\n", true), []);
    assert.deepStrictEqual(ungated("// @suite\nrouter.post('/b', auth, h)\nrouter.get('/c', auth, h)\n", false), [2], 'only the marked route counts in a shared file');
  });
  await t('the route guard: every route of the plan\'s route files, and every @suite route anywhere, carries suiteGate', () => {
    const problems = [];
    for (const file of fs.readdirSync(path.join(HERE, 'routes')).filter((name) => name.endsWith('.js'))) {
      const rel = 'routes/' + file;
      const bad = ungated(fs.readFileSync(path.join(HERE, rel), 'utf8'), SUITE_ROUTE_FILES.includes(rel));
      if (bad.length) problems.push(rel + ':' + bad.join(','));
    }
    assert.deepStrictEqual(problems, []);
  });
  await t('the reader is ONE: policy-payroll owns suiteOn and nothing else reads the raw key (a property read of it)', () => {
    const readers = [];
    for (const dir of ['lib', 'routes']) for (const file of fs.readdirSync(path.join(HERE, dir)).filter((name) => name.endsWith('.js'))) {
      if (dir === 'lib' && file === 'policy-payroll.js') continue;
      if (/\.payroll_suite\b|\[['"]payroll_suite['"]\]/.test(fs.readFileSync(path.join(HERE, dir, file), 'utf8'))) readers.push(dir + '/' + file);
    }
    assert.deepStrictEqual(readers, []);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
