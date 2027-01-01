'use strict';
// @guard
/**
 * tests/pay-run-people.test.cjs — lib/pay-run-people.js without a database: the two readers and the pay seat are stand-ins, the money rules are the real ones. OWNER cb-people · RISK money, privacy
 *   the body: every fault at once, 422 · the record: a person not on the run, a line by name alone, more than the run owes · the seat: inside the business with the pay seat only; a run is taken back by the owner alone
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * Run: node tests/pay-run-people.test.cjs
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const path = require('path');
const assert = require('assert');
const API = path.join(__dirname, '..');
const lib = (name) => require.resolve(path.join(API, name));
const stub = (name, exports) => { require.cache[lib(name)] = { id: lib(name), filename: lib(name), loaded: true, exports }; };

let paySeat = true;
stub('lib/pay-details.js', { payDetailsGate: () => paySeat });
stub('lib/problem.js', { problem: (req, res, refusal) => { res.refused = refusal; } });
stub('middleware/auth.js', { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id });

const money = require(path.join(API, 'lib', 'pay-run-money.js'));
const staff = require(path.join(API, 'lib', 'pay-run-staff.js'));
const people = require(path.join(API, 'lib', 'pay-run-people.js'));

const KIT = '11111111-1111-4111-8111-111111111111';
const RUN = '44444444-4444-4444-8444-444444444444';
let ready = true;
money.needTables = async () => { if (!ready) throw Object.assign(new Error('not switched on'), { code: 'PAY_RUN_NOT_SWITCHED_ON' }); };
money.ofRun = async () => [];
staff.linesOfRun = async () => [
  { employee_id: KIT, person_key: 'kit lowen', net_minor: 10000, currency: 'AUD', retain_until: '2033-06-30' },
  { employee_id: null, person_key: 'sam reid', net_minor: 10000, currency: 'AUD', retain_until: '2033-06-30' }
];

const code = (want) => (err) => err.code === want;
const named = (person, minor) => ({ run_id: RUN, people: [{ person, amount_minor: minor }] });
/** the seat gate over one request → 'through' or the refusal's status */
function gate(body, more, isOwner) {
  const res = {};
  let through = false;
  people.seatGate(() => !!isOwner)(Object.assign({ body, identity: { identity_id: 'shop' } }, more), res, () => { through = true; });
  return through ? 'through' : res.refused.status;
}

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + ': ' + e.message); } };

(async () => {
  await t('a body that names nobody is left alone', () => assert.strictEqual(people.read({}, 'AUD', 100), null));
  await t('every fault of the body comes back at once, 422', () => {
    assert.throws(() => people.read({ people: [{ person: '', amount_minor: 0 }, { person: 'a', amount_minor: 5 }, { person: 'A', amount_minor: 5 }] }, 'AUD', null),
      (err) => err.status === 422 && ['RUN_MISSING', 'PERSON_MISSING', 'AMOUNT_INVALID', 'PERSON_TWICE'].every((want) => err.errors.some((one) => one.code === want)));
  });
  await t('the people cannot add up to more than the payment', () => {
    assert.throws(() => people.read(named(KIT, 101), 'AUD', 100), (err) => err.errors[0].code === 'ABOVE_PAYMENT');
    assert.strictEqual(people.read(named(KIT, 100), 'AUD', 100).people[0].amount_minor, 100);
  });
  await t('the record: within what the run owes them, and no more', async () => {
    const [row] = await people.judge({}, 'shop', named(KIT, 10000), 'AUD');
    assert.strictEqual(row.employee_id, KIT);
    await assert.rejects(people.judge({}, 'shop', named(KIT, 10001), 'AUD'), code('STAFF_PAYMENT_ABOVE_RUN_OWED'));
  });
  await t('refused: not on the run, and a line known by name alone', async () => {
    await assert.rejects(people.judge({}, 'shop', named('nobody', 1), 'AUD'), code('STAFF_PAYMENT_PERSON_NOT_ON_RUN'));
    await assert.rejects(people.judge({}, 'shop', named('sam reid', 1), 'AUD'), code('STAFF_PAYMENT_PERSON_NOT_LINKED'));
  });
  await t('fail closed: a database without the tables judges nothing', async () => {
    ready = false;
    await assert.rejects(people.judge({}, 'shop', named(KIT, 1), 'AUD'), code('PAY_RUN_NOT_SWITCHED_ON'));
    ready = true;
  });
  await t('seat: naming people needs the pay seat, by every spelling of the body', () => {
    paySeat = true; assert.strictEqual(gate(named(KIT, 1)), 'through');
    paySeat = false;
    assert.strictEqual(gate(named(KIT, 1)), 403);
    assert.strictEqual(gate({ event: named(KIT, 1) }), 403);
    assert.strictEqual(gate({ events: [{ kind: 'expense' }, named(KIT, 1)] }), 403);
    assert.strictEqual(gate({ store_id: 'shop', kind: 'event', body: named(KIT, 1) }), 403);
    assert.strictEqual(gate({ kind: 'expense' }), 'through');
    paySeat = true;
  });
  await t('seat: someone from outside names nobody, whatever seat they hold at home', () => {
    assert.strictEqual(gate(named(KIT, 1), { acting_for_grant: 'g1' }), 403);
    assert.strictEqual(gate({ store_id: 'another shop', kind: 'event', body: named(KIT, 1) }), 403);
  });
  await t('seat: a run is taken back by the owner alone', () => {
    assert.strictEqual(gate({ kind: 'pay_run_reverse' }), 403);
    assert.strictEqual(gate({ kind: 'pay_run_reverse' }, {}, true), 'through');
  });
  await t('seat: a run entered again in place of another takes it back, so it is the owner’s alone, in the same words', () => {
    const again = { kind: 'pay_run', replaces: KIT };
    assert.strictEqual(gate(again), 403);
    assert.strictEqual(gate({ event: again }), 403);
    assert.strictEqual(gate({ events: [again] }), 403);
    assert.strictEqual(gate({ store_id: 'shop', kind: 'event', body: again }), 403);
    assert.strictEqual(gate(again, {}, true), 'through');
    assert.strictEqual(gate({ kind: 'pay_run' }), 'through');
  });
  await t('the money door names people whatever the body says: the seat is asked even of an empty body', () => {
    const ask = (more, seated) => {
      const res = {};
      let through = false;
      paySeat = seated;
      people.doorGate(Object.assign({ body: {}, identity: { identity_id: 'shop' } }, more), res, () => { through = true; });
      paySeat = true;
      return through ? 'through' : res.refused.status;
    };
    assert.strictEqual(ask({}, true), 'through');
    assert.strictEqual(ask({}, false), 403);
    assert.strictEqual(ask({ acting_for_grant: 'g1' }, true), 403);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 200).unref();
})();
