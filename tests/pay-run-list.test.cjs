'use strict';
// @guard
/**
 * tests/pay-run-list.test.cjs — lib/pay-run-list.js: the past pay runs as they stand. No DB, no network: the database, the books' currency and the ledger's split are stood in. Every figure is worked by hand.
 * OWNER cb-people · RISK money, privacy
 *   per person: paid, still to pay and advance from the money naming them · a person taken off the run stays only while money of the run is theirs · no ledger figure is said as null, never nil ·
 *   a second money is refused and a failed read answers nothing
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * Run: node tests/pay-run-list.test.cjs
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const stub = (name, exports) => { const file = require.resolve(name); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
const nothing = async () => { throw new Error('this test has no database'); };
stub('../db', { query: nothing, readBatch: nothing, withEntity: nothing, withTransaction: nothing, queryAs: nothing, queryFor: nothing });
stub('../lib/books', { curOf: () => 'AUD' });
let split = null;
stub('../lib/pay-run-redo', { owedSplit: async () => split });
const schema = require('../lib/schema');
schema.hasTable = async () => true;
schema.hasColumn = async () => true;
const PayRuns = require('../lib/pay-run-list');

const head = { entry_id: 'e1', entry_no: 'PR/1', pay_day: '2026-09-25', total_rows: '3' };
const line = (person, net, live) => ({ run_id: 'r1', person_key: person, person_name: 'Person ' + person, employee_id: person, net_minor: String(net), currency: 'AUD', live, period_from: '2026-09-12', period_to: '2026-09-25' });
const paid = (person, minor, kind, currency) => ({ run_id: 'r1', employee_id: person, kind: kind || 'paid', amount_minor: String(minor), currency: currency || 'AUD' });
const handleOf = ({ heads = [head], lines = [], rows = [], fails }) => ({
  query: async (text) => {
    const said = String(text);
    if (fails && fails.test(said)) throw new Error('the database did not answer');
    if (/OVER \(\) AS total_rows/.test(said)) return { rows: heads.map((one) => Object.assign({}, one)) };
    if (/DISTINCT ON/.test(said)) return { rows: lines.map((one) => Object.assign({}, one)) };
    if (/FROM pay_run_money/.test(said)) return { rows: rows.map((one) => Object.assign({}, one)) };
    return { rows: [{ entry_id: 'e1', run_id: 'r1' }] };
  }
});
const list = (world, page) => PayRuns.list(handleOf(world), 'shop', {}, page || { page: 1, limit: 12, offset: 0 });
const figures = (one) => [one.net_minor, one.paid_minor, one.owed_minor, one.advance_minor];

let pass = 0, fail = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok   ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };

(async () => {
  await it('paid in part, paid in full and not paid: 100.00 - 40.00 = 60.00 to pay; the run is the sum of its people, the ledger says what it owes', async () => {
    split = { runs: [{ run_id: 'r1', amount_minor: 16000, unnamed_minor: 500 }] };
    const out = await list({ lines: [line('a', 10000, true), line('b', 5000, true), line('c', 10000, true)], rows: [paid('a', 4000), paid('b', 5000)] });
    assert.strictEqual(out.total, 3);
    const run = out.runs[0];
    assert.deepStrictEqual(run.people.map(figures), [[10000, 4000, 6000, 0], [5000, 5000, 0, 0], [10000, 0, 10000, 0]]);
    assert.deepStrictEqual([run.net_minor, run.paid_minor, run.owed_minor, run.unnamed_minor, run.period_from], [25000, 9000, 16000, 500, '2026-09-12']);
  });
  await it('paid above the net of the run as it stands: the difference is an advance and nothing is owed', async () => {
    split = { runs: [] };
    const out = await list({ lines: [line('a', 9000, true)], rows: [paid('a', 10000), paid('a', 1000, 'to_advance')] });
    assert.deepStrictEqual(figures(out.runs[0].people[0]), [9000, 10000, 0, 1000]);
    assert.strictEqual(out.runs[0].owed_minor, 0);
  });
  await it('taken off the run: kept while money of the run is theirs (net nil), dropped when none is', async () => {
    split = { runs: [] };
    const out = await list({ lines: [line('a', 10000, false), line('b', 10000, false)], rows: [paid('a', 10000), paid('a', 10000, 'to_advance')] });
    assert.deepStrictEqual(out.runs[0].people.map((one) => [one.person].concat(figures(one))), [['a', 0, 10000, 0, 10000]]);
  });
  await it('no ledger figure for wages owed: the run says null, never nil; no run at all is an empty list', async () => {
    split = null;
    const out = await list({ lines: [line('a', 10000, true)] });
    assert.deepStrictEqual([out.runs[0].owed_minor, out.runs[0].unnamed_minor], [null, null]);
    assert.deepStrictEqual(await list({ heads: [] }), { runs: [], total: 0 });
  });
  await it('a page past the last one is empty and still says how many runs there are', async () => {
    split = null;
    const world = handleOf({});
    const past = { query: async (text, values) => (/AS total_rows/.test(String(text)) && values[2] > 0 ? { rows: [] } : world.query(text)) };
    assert.deepStrictEqual(await PayRuns.list(past, 'shop', {}, { page: 9, limit: 12, offset: 96 }), { runs: [], total: 3 });
  });
  await it('one person: their line, their figures and their still to pay; money naming nobody is nobody\'s', async () => {
    split = { runs: [{ run_id: 'r1', amount_minor: 11000, unnamed_minor: 500 }] };
    const out = await list({ lines: [line('a', 10000, true), line('b', 5000, true)], rows: [paid('a', 4000), paid('b', 5000)] }, { page: 1, limit: 12, offset: 0, person: 'a' });
    const run = out.runs[0];
    assert.deepStrictEqual(run.people.map((one) => one.person), ['a']);
    assert.deepStrictEqual(figures(run).concat(run.unnamed_minor), [10000, 4000, 6000, 0, null]);
  });
  await it('money in a second currency is refused (409), never added', async () => {
    split = null;
    await assert.rejects(list({ lines: [line('a', 10000, true)], rows: [paid('a', 100, 'paid', 'NZD')] }), (failure) => failure.code === 'MONEY_CURRENCY_MISMATCH' && failure.status === 409);
  });
  await it('any read that fails fails the list: no part of it is answered', async () => {
    split = null;
    for (const fails of [/OVER \(\)/, /DISTINCT ON/, /FROM pay_run_money/]) await assert.rejects(list({ lines: [line('a', 1, true)], fails }), /did not answer/);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
