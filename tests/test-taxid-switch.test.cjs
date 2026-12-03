'use strict';
// @guard
// AW-11 (docs/critique/TEST-TAXID-PLAN.md §4): lib/dev-otp.js mayAcceptTestTaxId() — may THIS install accept a reserved test tax ID?
// Three things at once: TEST_TAXID_OK=1 · NODE_ENV a positive open word · a database host that parses and is not a managed host.
// Undo any one of the three and a row below goes red. TESTER_NAMES must change nothing.
// Run: node tests/test-taxid-switch.test.cjs
const assert = require('node:assert');
const makeSwitch = require('../lib/test-taxid-switch');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  XX  ' + name + ' — ' + e.message); fail++; } };

const LOCAL_DB = 'postgres://cb@127.0.0.1:5432/cb_test';
const BOX_DB = 'postgres://cb@db:5432/cb';
const SUPABASE_DB = 'postgres://postgres.abc:pw@aws-0-ap-southeast-2.pooler.supabase.com:6543/postgres';
/** answers under the given env, read with the env applied, then restored */
const ask = (env) => {
  const p = require.resolve('../lib/dev-otp.js');
  delete require.cache[p];
  const saved = { ...process.env };
  ['NODE_ENV', 'TEST_TAXID_OK', 'DATABASE_URL', 'TESTER_NAMES', 'TESTER_CODE', 'DEV_OTP'].forEach((k) => delete process.env[k]);
  Object.assign(process.env, env);
  try {
    const m = require(p);
    return { may: m.mayAcceptTestTaxId(), posture: m.testTaxIdPostureErrors(), boot: m.bootPreflightErrors(), notices: m.testTaxIdNotices() };
  } finally {
    process.env = saved;
  }
};

t('open word + flag + local or box database host: accepted', () => {
  for (const e of ['development', 'dev', 'test', 'local', 'DEVELOPMENT', ' development ']) {
    assert.strictEqual(ask({ NODE_ENV: e, TEST_TAXID_OK: '1', DATABASE_URL: LOCAL_DB }).may, true, e);
  }
  assert.strictEqual(ask({ NODE_ENV: 'test', TEST_TAXID_OK: '1', DATABASE_URL: BOX_DB }).may, true, 'a docker service host on a SIT box');
});
t('the flag is required: every open word without it is refused', () => {
  for (const e of ['development', 'dev', 'test', 'local']) assert.strictEqual(ask({ NODE_ENV: e, DATABASE_URL: LOCAL_DB }).may, false, e);
  for (const f of ['', '0', 'true', 'yes', ' 2']) assert.strictEqual(ask({ NODE_ENV: 'test', TEST_TAXID_OK: f, DATABASE_URL: LOCAL_DB }).may, false, 'flag "' + f + '"');
});
t('the flag set under a sealed or odd NODE_ENV: refused (production, uat, staging, live, prod, " production", prd, preview, empty, unset)', () => {
  for (const e of ['production', 'uat', 'staging', 'live', 'prod', ' production', 'PRODUCTION', 'prd', 'preview', '', undefined]) {
    const env = { TEST_TAXID_OK: '1', DATABASE_URL: LOCAL_DB };
    if (e !== undefined) env.NODE_ENV = e;
    assert.strictEqual(ask(env).may, false, 'NODE_ENV ' + JSON.stringify(e));
  }
});
t('production\'s " development" quirk with the flag and a Supabase-style host: refused (the word alone proves nothing)', () => {
  assert.strictEqual(ask({ NODE_ENV: ' development', TEST_TAXID_OK: '1', DATABASE_URL: SUPABASE_DB }).may, false);
  assert.strictEqual(ask({ NODE_ENV: 'development', TEST_TAXID_OK: '1', DATABASE_URL: 'postgres://u:p@x.railway.internal:5432/r' }).may, false);
});
t('a missing or unparseable DATABASE_URL fails closed', () => {
  assert.strictEqual(ask({ NODE_ENV: 'test', TEST_TAXID_OK: '1' }).may, false);
  assert.strictEqual(ask({ NODE_ENV: 'test', TEST_TAXID_OK: '1', DATABASE_URL: 'not a url' }).may, false);
});
t('TESTER_NAMES, TESTER_CODE and DEV_OTP change nothing', () => {
  assert.strictEqual(ask({ NODE_ENV: 'production', TEST_TAXID_OK: '1', DATABASE_URL: LOCAL_DB, TESTER_NAMES: '*', TESTER_CODE: 'abcdefgh1234' }).may, false);
  assert.strictEqual(ask({ NODE_ENV: 'test', DATABASE_URL: LOCAL_DB, TESTER_NAMES: '*', TESTER_CODE: 'abcdefgh1234', DEV_OTP: '123456' }).may, false);
});
t('boot: the flag under a sealed or non-open env refuses to start; with an open env or no flag it does not', () => {
  const sealed = ask({ NODE_ENV: 'production', TEST_TAXID_OK: '1', DATABASE_URL: LOCAL_DB });
  assert.ok(sealed.posture.length === 1 && /TEST_TAXID_OK is set/.test(sealed.posture[0]));
  assert.ok(sealed.boot.some((line) => /TEST_TAXID_OK is set/.test(line)), 'bootPreflightErrors carries it');
  const unset = ask({ TEST_TAXID_OK: '1', DATABASE_URL: LOCAL_DB });
  assert.ok(unset.boot.some((line) => /TEST_TAXID_OK is set/.test(line)), 'unset NODE_ENV + flag also refuses');
  assert.deepStrictEqual(ask({ NODE_ENV: 'development', TEST_TAXID_OK: '1', DATABASE_URL: LOCAL_DB }).posture, []);
  assert.deepStrictEqual(ask({ NODE_ENV: 'development', DATABASE_URL: LOCAL_DB }).boot, [], 'no flag, open env: nothing to say');
});
t('boot WARN while the flag is set, silent when it is not', () => {
  const on = ask({ NODE_ENV: 'development', TEST_TAXID_OK: '1', DATABASE_URL: LOCAL_DB }).notices;
  assert.ok(on.length === 1 && on[0].level === 'warn' && /TEST tax IDs/.test(on[0].msg));
  assert.ok(/NOT here/.test(ask({ NODE_ENV: 'development', TEST_TAXID_OK: '1', DATABASE_URL: SUPABASE_DB }).notices[0].msg));
  assert.deepStrictEqual(ask({ NODE_ENV: 'development', DATABASE_URL: LOCAL_DB }).notices, []);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
