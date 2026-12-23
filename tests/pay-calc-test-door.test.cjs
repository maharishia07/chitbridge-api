// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money, security
 * tests/pay-calc-test-door.test.cjs — S03 (23 Dec 2026): the pay door's third register state, `test`, honoured ONLY through the ONE posture helper (lib/fault-switch.js postureIsTest, read by lib/pay-door-posture.js). No database, no network.
 *  · POSTURE: a test posture is an open env word + a positive test database host + not a managed host + no RAILWAY_ variable. NODE_ENV alone is never enough (a managed host with NODE_ENV=development, an unset database, a Railway variable, a production word: all NOT test).
 *  · `test` ROW: open only with ALL of: the shop's payroll_suite on, CB_PAY_TEST_DOOR=1, a test posture. Drop any one and the row reads as a draft: PAY_CALC_PACK_DRAFT. A `live` row is open as before; a `draft` row is shut.
 *  · BOOT: a `test` row outside a test posture refuses the boot (the list dev-otp bootPreflightErrors builds); inside one it does not.
 *  · THE 12 HAND CASES of HAND-FIGURES-PAYROLL-AU.md through the real preview (the route's own function, lib/pay-calc-run.js), on a `test` row in a test posture, to the cent; case 10 as one run of three people with totals 7,511.23 / 1,556.00 / 901.35 / 5,955.23. Typed from the hand file, never from the code.
 *  · A pay no row covers is REFUSED with its code, never guessed (a pay day outside the 2026-27 income year).
 *  · SHIPPED STATE: the committed register holds NO test row (the register is only ever draft or live in git).
 *  · MUTANT: with the posture test removed from stateOpen, the 'managed host' case opens the door, so the posture cases can fail.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const nothing = async () => { throw new Error('this test has no database'); };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: nothing, readBatch: nothing, withEntity: nothing, withTransaction: nothing, queryAs: nothing, queryFor: nothing } };
const policy = require('../lib/policy');
const payStore = require('../lib/pay-details-store');
const store = require('../lib/pay-calc-store');
require('../lib/pay-last-run').read = async () => new Map(); /* S04 variance: no earlier lines here; its own proof is pay-last-run.test.cjs and the real-stack run */
const details = require('../lib/pay-details');
const calc = require('../lib/pay-calc');
const posture = require('../lib/pay-door-posture');
const faultSwitch = require('../lib/fault-switch');
const preview = require('../lib/pay-calc-run').preview;
const register = require('../data/pay-door-register.json');
const { PAYROLL } = require('../lib/reg-au-v1017');

let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

const TEST_HOST = 'postgres://u:p@localhost:5432/cb';
const MANAGED = 'postgres://u:p@aws-0.pooler.supabase.com:5432/postgres';
/** run `work` with the process env set as given (undefined removes a key), then put it back */
async function inEnv(vars, work) {
  const keep = {};
  Object.keys(vars).forEach((key) => { keep[key] = process.env[key]; if (vars[key] === undefined) delete process.env[key]; else process.env[key] = vars[key]; });
  try { return await work(); } finally { Object.keys(keep).forEach((key) => { if (keep[key] === undefined) delete process.env[key]; else process.env[key] = keep[key]; }); }
}
const SIT = { NODE_ENV: 'development', DATABASE_URL: TEST_HOST, CB_PAY_TEST_DOOR: '1' };
const SUITE = { payroll_suite: 'on', pay_calc_door: 'on', whm_employer_registered: 'on' };
const asRow = async (state, work) => { const was = register.packs.AU['1.0.17']; register.packs.AU['1.0.17'] = state; try { return await work(); } finally { register.packs.AU['1.0.17'] = was; } };
const PACK = { country: 'AU', version: '1.0.17', payroll: PAYROLL };
const code = (refusal) => (refusal ? refusal.code : null);

const FACTS = { tfn_declaration_held: true, student_loan: false, offsets_claimed: false, medicare_adjustment: false, foreign_resident: false };
const person = (basis, rate, frequency, facts) => ({ pay_basis: basis, rate_minor: rate, frequency, start_date: '2026-01-01', pack_json: Object.assign({}, FACTS, facts) });
const cents = (line) => [line.gross_minor, line.withheld_minor, line.super_minor, line.net_minor];
/* the 12 hand cases (case 10 is the run below): [name, pay day, pay row, line, [wages paid, PAYG, super, net] in cents], typed from HAND-FIGURES-PAYROLL-AU.md */
const CASES = [
  ['1 weekly salary, threshold', '2026-07-10', person('salary', 6240000, 'weekly', { tax_free_threshold: true, scale: '2' }), {}, [120000, 20200, 14400, 99800]],
  ['2 fortnightly salary, threshold', '2026-07-17', person('salary', 8500000, 'fortnightly', { tax_free_threshold: true, scale: '2' }), {}, [326923, 68200, 39231, 258723]],
  ['3 monthly salary, 33 cents', '2026-07-31', person('salary', 10000000, 'monthly', { tax_free_threshold: true }), {}, [833333, 188100, 100000, 645233]],
  ['4 weekly hourly, no threshold', '2026-07-24', person('hourly', 3200, 'weekly', { tax_free_threshold: false }), { hours: '28' }, [89600, 21500, 10752, 68100]],
  ['5 fortnightly hourly, no TFN', '2026-08-14', person('hourly', 2500, 'fortnightly', { tfn_declaration_held: false }), { hours: '72.5' }, [181250, 85100, 21750, 96150]],
  ['6 fortnightly, student loan', '2026-08-28', person('salary', 11465350, 'fortnightly', { tax_free_threshold: true, student_loan: true }), {}, [440975, 130800, 52917, 310175]],
  ['7 working holiday maker', '2026-08-07', person('hourly', 2269, 'weekly', { whm: true }), { hours: '30', paid_before_minor: 0 }, [68070, 10200, 8168, 57870]],
  ['8 casual with overtime', '2026-08-21', person('hourly', 3750, 'weekly', { tax_free_threshold: true }), { hours: '30', overtime_minor: 33750 }, [146250, 28600, 13500, 117650]],
  ['9 salary sacrifice', '2026-09-11', person('salary', 7280000, 'fortnightly', { tax_free_threshold: true }), { sacrifice_minor: 40000 }, [240000, 40400, 73600, 199600]],
  ['11 monthly, student loan', '2026-09-30', person('salary', 12753456, 'monthly', { tax_free_threshold: false, student_loan: true }), {}, [1062788, 413400, 127535, 649388]],
  ['12 nil withholding', '2026-12-18', person('hourly', 2600, 'weekly', { tax_free_threshold: true }), { hours: '14' }, [36400, 0, 4368, 36400]]
];
const RUN10 = [
  ['Jun Abara', person('salary', 8500000, 'fortnightly', { tax_free_threshold: true, scale: '2' }), {}, [326923, 68200, 39231, 258723]],
  ['Kit Lowen', person('hourly', 2950, 'fortnightly', { tax_free_threshold: false, scale: '1' }), { hours: '76' }, [224200, 57400, 26904, 166800]],
  ['Mel Soren', person('hourly', 2500, 'fortnightly', { whm: true }), { hours: '80', paid_before_minor: 0 }, [200000, 30000, 24000, 170000]]
];
const id = (n) => '66666666-6666-4666-8666-0000000000' + String(10 + n);

/** the preview, on the real route function, with the shop's reads as spies; `rows` = [[pay row, line]] in order */
async function previewOf(payDate, rows) {
  const keep = { ready: payStore.ready, get: policy.get, settingOf: store.settingOf, read: store.read, logAccess: details.logAccess };
  payStore.ready = async () => ({ pay: true, items: true });
  policy.get = async () => SUITE;
  store.settingOf = async () => ({ entity_id: 'e1', enabled: true, country: 'AU', pack_version: '1.0.17', pack_history: null });
  store.read = async () => ({ known: true, payRows: new Map(rows.map(([pay], at) => [id(at), Object.assign({ person_id: id(at) }, pay)])) });
  details.logAccess = () => {};
  try {
    return await preview({ body: { pay_date: payDate, extra_pay_period: false, lines: rows.map(([, line], at) => Object.assign({ person_id: id(at) }, line)) }, headers: {}, identity: { identity_id: 'i1' } }, 'e1', 'i1', { notReady: { status: 409, code: 'PAY_DETAILS_UNAVAILABLE' }, noPerson: { status: 404, code: 'NOT_FOUND' } });
  } finally { Object.assign(payStore, { ready: keep.ready }); policy.get = keep.get; store.settingOf = keep.settingOf; store.read = keep.read; details.logAccess = keep.logAccess; }
}

(async () => {
  console.log('\nS03 pay door test state');
  await it('posture: a test posture is an open word AND a test database host AND no Railway variable; the word alone is nothing', async () => {
    assert.strictEqual(await inEnv({ NODE_ENV: 'development', DATABASE_URL: TEST_HOST, RAILWAY_ENVIRONMENT: undefined }, () => faultSwitch.postureIsTest()), true);
    assert.strictEqual(await inEnv({ NODE_ENV: 'development', DATABASE_URL: MANAGED }, () => faultSwitch.postureIsTest()), false, 'a managed host');
    assert.strictEqual(await inEnv({ NODE_ENV: 'development', DATABASE_URL: undefined }, () => faultSwitch.postureIsTest()), false, 'no database');
    assert.strictEqual(await inEnv({ NODE_ENV: 'development', DATABASE_URL: TEST_HOST, RAILWAY_ENVIRONMENT: 'production' }, () => faultSwitch.postureIsTest()), false, 'a Railway variable');
    assert.strictEqual(await inEnv({ NODE_ENV: 'production', DATABASE_URL: TEST_HOST }, () => faultSwitch.postureIsTest()), false, 'a production word');
    assert.strictEqual(await inEnv({ NODE_ENV: undefined, DATABASE_URL: TEST_HOST }, () => faultSwitch.postureIsTest()), false, 'no word');
    assert.strictEqual(await inEnv({ NODE_ENV: 'staging', DATABASE_URL: 'postgres://u:p@sit-db:5432/cb', CB_FAULT_HOST: undefined }, () => faultSwitch.postureIsTest()), false, 'staging must name its host exactly');
    assert.strictEqual(await inEnv({ NODE_ENV: 'staging', DATABASE_URL: 'postgres://u:p@sit-db:5432/cb', CB_FAULT_HOST: 'sit-db' }, () => faultSwitch.postureIsTest()), true);
  });
  await it('the fault switch still needs its flag and key on top of the same posture', async () => {
    assert.strictEqual(await inEnv({ ...SIT, CB_FAULT_SWITCH: undefined, CB_FAULT_KEY: undefined }, () => faultSwitch.mayFault()), false);
    assert.strictEqual(await inEnv({ ...SIT, CB_FAULT_SWITCH: '1', CB_FAULT_KEY: 'k'.repeat(16) }, () => faultSwitch.mayFault()), true);
    assert.strictEqual(await inEnv({ ...SIT, DATABASE_URL: MANAGED, CB_FAULT_SWITCH: '1', CB_FAULT_KEY: 'k'.repeat(16) }, () => faultSwitch.mayFault()), false);
  });
  await it('a `test` row opens ONLY with the suite flag, CB_PAY_TEST_DOOR=1 and a test posture; drop any one and it reads as a draft', async () => {
    await asRow('test', async () => {
      assert.strictEqual(await inEnv(SIT, () => code(calc.doorRefusal(SUITE, PACK))), null, 'all three: open');
      assert.strictEqual(await inEnv({ ...SIT, CB_PAY_TEST_DOOR: undefined }, () => code(calc.doorRefusal(SUITE, PACK))), 'PAY_CALC_PACK_DRAFT', 'no env switch');
      assert.strictEqual(await inEnv({ ...SIT, CB_PAY_TEST_DOOR: '0' }, () => code(calc.doorRefusal(SUITE, PACK))), 'PAY_CALC_PACK_DRAFT', 'env switch off');
      assert.strictEqual(await inEnv(SIT, () => code(calc.doorRefusal({ pay_calc_door: 'on' }, PACK))), 'PAY_CALC_PACK_DRAFT', 'the shop flag payroll_suite off');
      assert.strictEqual(await inEnv({ ...SIT, DATABASE_URL: MANAGED }, () => code(calc.doorRefusal(SUITE, PACK))), 'PAY_CALC_PACK_DRAFT', 'a managed database');
      assert.strictEqual(await inEnv({ ...SIT, DATABASE_URL: undefined }, () => code(calc.doorRefusal(SUITE, PACK))), 'PAY_CALC_PACK_DRAFT', 'no database');
      assert.strictEqual(await inEnv({ ...SIT, RAILWAY_ENVIRONMENT: 'production' }, () => code(calc.doorRefusal(SUITE, PACK))), 'PAY_CALC_PACK_DRAFT', 'a Railway variable');
      assert.strictEqual(await inEnv({ ...SIT, NODE_ENV: 'production' }, () => code(calc.doorRefusal(SUITE, PACK))), 'PAY_CALC_PACK_DRAFT', 'a production word');
      assert.strictEqual(code(calc.doorRefusal({ pay_calc_door: 'off', payroll_suite: 'on' }, PACK)), 'PAY_CALC_DOOR_OFF', 'the shop flag pay_calc_door is still first');
    });
  });
  await it('a `live` row is open as before, a `draft` row is shut, in any posture', async () => {
    await asRow('live', async () => assert.strictEqual(await inEnv({ NODE_ENV: 'production', DATABASE_URL: MANAGED, CB_PAY_TEST_DOOR: undefined }, () => code(calc.doorRefusal({ pay_calc_door: 'on' }, PACK))), null));
    await asRow('draft', async () => assert.strictEqual(await inEnv(SIT, () => code(calc.doorRefusal(SUITE, PACK))), 'PAY_CALC_PACK_DRAFT'));
  });
  await it('boot: a `test` row outside a test posture refuses the start; inside one it does not; the shipped register has none', async () => {
    assert.deepStrictEqual(posture.bootErrors(), [], 'the committed register holds no test row');
    const shipped = JSON.parse(fs.readFileSync(path.join(API, 'data', 'pay-door-register.json'), 'utf8'));
    assert.ok(Object.values(shipped.packs).every((versions) => Object.values(versions).every((state) => state === 'draft' || state === 'live')), 'git holds only draft or live');
    await asRow('test', async () => {
      const refused = await inEnv({ NODE_ENV: 'production', DATABASE_URL: MANAGED }, () => require('../lib/dev-otp').bootPreflightErrors());
      assert.ok(refused.some((line) => /pay-door-register/.test(line) && /AU 1\.0\.17/.test(line)), refused.join(' | '));
      assert.deepStrictEqual(await inEnv({ NODE_ENV: 'development', DATABASE_URL: TEST_HOST }, () => posture.bootErrors()), []);
    });
  });
  for (const [name, payDay, pay, line, expected] of CASES) {
    await it('hand case ' + name + ' through the preview on a test row: ' + expected.join(' / '), async () => {
      await asRow('test', async () => {
        const out = await inEnv(SIT, () => previewOf(payDay, [[pay, line]]));
        assert.ok(out.answer, JSON.stringify(out.problem));
        assert.deepStrictEqual(cents(out.answer.lines[0]), expected);
      });
    });
  }
  await it('hand case 10: three people on one run, each line to the cent, totals 7,511.23 / 1,556.00 / 901.35 / 5,955.23', async () => {
    await asRow('test', async () => {
      const out = await inEnv(SIT, () => previewOf('2026-09-25', RUN10.map(([, pay, line]) => [pay, line])));
      assert.ok(out.answer, JSON.stringify(out.problem));
      RUN10.forEach((row, at) => assert.deepStrictEqual(cents(out.answer.lines[at]), row[3], row[0]));
      assert.deepStrictEqual(out.answer.totals.by_currency.map((row) => [row.gross_minor, row.withheld_minor, row.super_minor, row.net_minor]), [[751123, 155600, 90135, 595523]]);
      assert.strictEqual(751123, 326923 + 224200 + 200000);
    });
  });
  await it('with the door shut (draft row) the same case answers PAY_CALC_PACK_DRAFT and no figure', async () => {
    await asRow('draft', async () => {
      const out = await inEnv(SIT, () => previewOf('2026-07-17', [[CASES[1][2], CASES[1][3]]]));
      assert.strictEqual(out.problem.code, 'PAY_CALC_PACK_DRAFT');
      assert.ok(!out.answer);
    });
  });
  await it('a pay no row covers is refused with its code, never guessed (a pay day outside the 2026-27 income year)', async () => {
    await asRow('test', async () => {
      const out = await inEnv(SIT, () => previewOf('2027-07-16', [[CASES[1][2], CASES[1][3]]]));
      const line = out.answer ? out.answer.lines[0] : null;
      assert.ok(line && line.refused && /^(AU_PAYG|PAY_CALC)_/.test(line.refused.code), JSON.stringify(out));
      assert.ok(!('gross_minor' in line));
    });
  });
  await it('MUTANT: with the posture test removed from stateOpen, a managed host would open the test row (so the posture cases above can fail)', async () => {
    const src = fs.readFileSync(path.join(API, 'lib', 'pay-door-posture.js'), 'utf8');
    assert.ok(/suiteOn\(flags\) && envSwitch\(\) && postureIsTest\(\)/.test(src));
    const mutant = (state, flags) => state === 'live' || (state === 'test' && posture.stateOpen && true && flags && flags.payroll_suite === 'on' && String(process.env.CB_PAY_TEST_DOOR) === '1');
    assert.strictEqual(await inEnv({ ...SIT, DATABASE_URL: MANAGED }, () => mutant('test', SUITE)), true, 'the mutant opens on a managed host');
    assert.strictEqual(await inEnv({ ...SIT, DATABASE_URL: MANAGED }, () => posture.stateOpen('test', SUITE)), false, 'the real one does not');
  });
  console.log(pass + ' passed');
})();
