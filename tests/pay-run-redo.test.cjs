'use strict';
// @guard
/**
 * tests/pay-run-redo.test.cjs — lib/pay-run-redo.js without a database: the books, the chart and the two readers are stand-ins, the money rules (pay-run-money settle and figures) are the real ones. OWNER cb-people · RISK money
 *   a run redone or taken back: a bad id or no reason is refused · a run already redone is refused and nothing is posted · a database without the tables refuses (fail closed)
 *   the advance follows the money: net below paid posts one advance · no clear advance ledger refuses and posts nothing · an advance already got back is not taken back twice
 *   the plain Reverse: refused on a run with money, open on a run without · before the tables exist it refuses nothing of its own
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * Run: node tests/pay-run-redo.test.cjs
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const path = require('path');
const assert = require('assert');
const API = path.join(__dirname, '..');
const lib = (name) => require.resolve(path.join(API, 'lib', name));
const stub = (name, exports) => { require.cache[lib(name)] = { id: lib(name), filename: lib(name), loaded: true, exports }; };

const posted = [];
let chart = [];
stub('books.js', {
  postEntry: async (handle, entity, ev) => { posted.push(ev); return { entry_id: 'e' + posted.length, posting_date: ev.date }; },
  chartOf: async () => ({ chart }), packOf: () => ({}), curOf: () => 'AUD', settingOf: async () => ({})
});
stub('books-engines.js', { packWith: (pack) => pack, packs: () => ({ accountOf: () => ({ group: 'advances' }) }) });
stub('wages-owed.js', { staffAdvanceGroup: () => 'advances', rolesOf: () => ({ wages_payable_minor: 'wages_payable' }) });

const money = require(path.join(API, 'lib', 'pay-run-money.js'));
const staff = require(path.join(API, 'lib', 'pay-run-staff.js'));
const redo = require(path.join(API, 'lib', 'pay-run-redo.js'));

const KIT = '11111111-1111-4111-8111-111111111111';
const RUN = '44444444-4444-4444-8444-444444444444';
const rowsNow = [];
const added = [];
let ready = true, reversed = false;
money.ready = async () => ready;
money.needTables = async () => { if (!ready) throw Object.assign(new Error('not switched on'), { code: 'PAY_RUN_NOT_SWITCHED_ON' }); };
money.lockRun = async () => {};
money.ofRun = async () => rowsNow;
money.moneyRows = async () => rowsNow;
money.addRows = async (handle, entity, list) => { added.push(...list); };
staff.runOfEntry = async () => ({ run_id: RUN, pay_run: true, reversed });
staff.linesOfRun = async () => [{ employee_id: KIT, person_key: 'kit lowen', net_minor: 2000, currency: 'AUD', retain_until: '2033-06-30' }];
staff.liveRunsAmong = async (handle, entity, ids) => ids.filter((id) => id === 'run-entry').map((id) => ({ entry_id: id, run_id: RUN }));

/* what the ledger query answers: a row when money has come back on the ledger since the advance */
const handleCameBack = (cameBack) => ({ query: async () => ({ rows: cameBack ? [{}] : [] }) });
const paid = (minor) => ({ entry_id: 'p1', run_id: RUN, employee_id: KIT, kind: 'paid', amount_minor: minor, ledger_code: null });
const advance = (minor) => ({ entry_id: 'a1', run_id: RUN, employee_id: KIT, kind: 'to_advance', amount_minor: minor, ledger_code: '1410' });
const reset = (rows) => { posted.length = 0; added.length = 0; rowsNow.length = 0; rowsNow.push(...rows); ready = true; reversed = false; chart = [{ code: '1410' }]; };
const code = (want) => (err) => err.code === want;
const CTX = { settings: {}, date: '2026-07-10', by: 'kit' };
const X = { s: {}, by: 'kit', cur: 'AUD' };
const ASK = { askQuestion: (words) => Object.assign(new Error(words), { code: 'ASK' }) };

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + ': ' + e.message); } };

(async () => {
  await t('note: a totals run that replaces nothing has no note; a replaces that is not an id is refused', () => {
    assert.strictEqual(redo.note(X, {}, null), undefined);
    assert.throws(() => redo.note(X, { replaces: 'last week' }, null), /replaces/);
  });
  await t('take back: without the run or the reason it asks; with both it is the reversal of that entry', () => {
    assert.throws(() => redo.buildReverse(X, { reason: 'wrong' }, ASK), code('ASK'));
    assert.throws(() => redo.buildReverse(X, { replaces: RUN }, ASK), code('ASK'));
    const built = redo.buildReverse(X, { replaces: RUN, reason: 'wrong', date: '2026-07-10' }, ASK);
    assert.strictEqual(built.ev.type, 'reversal');
    assert.strictEqual(built.ev.reverses, RUN);
    assert.strictEqual(built.pay_run.alone, true);
  });
  await t('a run already redone is refused and nothing is posted', async () => {
    reset([]); reversed = true;
    await assert.rejects(redo.steps('shop', { replaces: RUN, settings: {} }, {}).before({}), code('PAY_RUN_REPLACED'));
    assert.strictEqual(posted.length, 0);
  });
  await t('fail closed: a redo on a database without the tables is refused', async () => {
    reset([]); ready = false;
    await assert.rejects(redo.steps('shop', { replaces: RUN, settings: {} }, {}).before({}), code('PAY_RUN_NOT_SWITCHED_ON'));
    assert.strictEqual(posted.length, 0);
  });
  await t('the run is now 20.00 and 100.00 was paid: one advance of 80.00, the ledger debited, its row kept', async () => {
    reset([paid(10000)]);
    await redo.rebalance({}, 'shop', RUN, CTX);
    assert.strictEqual(posted.length, 1);
    assert.deepStrictEqual(posted[0].lines.map((l) => [l.account, l.dr, l.cr]), [['1410', 80, 0], ['wages_payable', 0, 80]]);
    assert.deepStrictEqual(added.map((r) => [r.kind, r.amount_minor]), [['to_advance', 8000]]);
  });
  await t('refused: two staff advance ledgers and none chosen posts nothing', async () => {
    reset([paid(10000)]); chart = [{ code: '1410' }, { code: '1411' }];
    await assert.rejects(redo.rebalance({}, 'shop', RUN, CTX), code('PAY_RUN_ADVANCE_LEDGER'));
    assert.strictEqual(posted.length, 0);
  });
  await t('refused: an advance already got back is not taken back a second time', async () => {
    reset([paid(2000), advance(8000)]);
    await assert.rejects(redo.rebalance(handleCameBack(true), 'shop', RUN, CTX), code('PAY_RUN_ADVANCE_RECOVERED'));
    assert.strictEqual(posted.length, 0);
  });
  await t('the money is all settled: the old advance is mirrored whole', async () => {
    reset([paid(2000), advance(8000)]);
    await redo.rebalance(handleCameBack(false), 'shop', RUN, CTX);
    assert.deepStrictEqual(posted.map((p) => [p.type, p.reverses]), [['reversal', 'a1']]);
  });
  await t('plain Reverse: refused on a run with money on it and on an advance journal', async () => {
    reset([paid(10000), advance(8000)]);
    const why = await redo.plainRefusals({}, 'shop', ['run-entry', 'a1']);
    assert.strictEqual(why.get('run-entry').code, 'PAY_RUN_HAS_MONEY');
    assert.strictEqual(why.get('a1').code, 'PAY_RUN_ADVANCE_WITH_PAYMENT');
  });
  await t('plain Reverse: open on a run nobody was paid on, and before the tables exist', async () => {
    reset([]);
    assert.strictEqual((await redo.plainRefusals({}, 'shop', ['run-entry'])).size, 0);
    reset([paid(10000)]); ready = false;
    assert.strictEqual((await redo.plainRefusals({}, 'shop', ['run-entry'])).size, 0);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 200).unref();
})();
