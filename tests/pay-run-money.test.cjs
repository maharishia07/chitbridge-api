// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money, privacy
 * tests/pay-run-money.test.cjs — the money of a pay run per person and per run (b994). No DB, no network. Every figure is worked by hand (minor units).
 *  · SETTLE: still to move = should be - already moved. Should be: advance = paid - net of the live run; owed = net - (paid - advance).
 *  · HOLDS AFTER EVERY STEP: paid = settled + advance, and settled + owed = net.
 *  · OWED PER RUN: named money off its own run first, what names nobody laid oldest first and SEEN as not said to whom; runs + undated = the ledger's balance.
 *  · BEFORE b994: no statement names the new table or column.
 */
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const dbFile = require.resolve('../db');
const nothing = async () => { throw new Error('this test has no database'); };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { query: nothing, readBatch: nothing, withEntity: nothing, withTransaction: nothing, queryAs: nothing, queryFor: nothing } };
const schema = require('../lib/schema');
const money = require('../lib/pay-run-money');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

/** one step: settle, check what always holds, and answer the advance after the move */
function step(net, paid, advance) {
  const out = money.settle({ net_minor: net, paid_minor: paid, advance_minor: advance }, 'AUD');
  const after = advance + Number(out.move_minor);
  assert.strictEqual(paid, Number(out.settled_minor) + after, 'paid = settled + advance');
  assert.strictEqual(net, Number(out.settled_minor) + Number(out.owed_minor), 'settled + owed = net');
  return { move: Number(out.move_minor), advance: after, owed: Number(out.owed_minor) };
}

/* a handle that answers the three reads from lists, and keeps what was asked */
function handle({ runs = [], rows = [], ids = [] }) {
  const seen = [];
  return { seen, query: async (text) => { seen.push(String(text)); return { rows: /FROM pay_run_money/.test(text) ? rows : /FROM pay_run_line/.test(text) ? ids : runs }; } };
}
async function withSchema(there, work) {
  const keep = { hasTable: schema.hasTable, hasColumn: schema.hasColumn };
  schema.hasTable = async () => there; schema.hasColumn = async () => there;
  try { return await work(); } finally { Object.assign(schema, keep); }
}
const run = (id, day, minor) => ({ entry_id: id, day, cr_minor: String(minor), dr_minor: '0' });
const row = (run_id, person_key, kind, minor) => ({ run_id, person_key, employee_id: null, kind, amount_minor: String(minor), currency: 'AUD' });
const ctx = (owed) => ({ role: 'wages_payable', owedMinor: owed, asOf: '2026-10-31', currency: 'AUD' });
const brief = (out) => ({ runs: out.runs.map((r) => [r.pay_day, Number(r.amount_minor), Number(r.unnamed_minor)]), undated: Number(out.undated_minor) });

(async () => {
  await it('S1 second redo: 80.00, then 10.00 more (90.00 in all, never 170.00), 10.00 back, then 80.00 back with 20.00 owed', () => {
    assert.deepStrictEqual(step(10000, 10000, 0), { move: 0, advance: 0, owed: 0 });
    assert.deepStrictEqual(step(2000, 10000, 0), { move: 8000, advance: 8000, owed: 0 });
    assert.deepStrictEqual(step(1000, 10000, 8000), { move: 1000, advance: 9000, owed: 0 });
    assert.deepStrictEqual(step(2000, 10000, 9000), { move: -1000, advance: 8000, owed: 0 });
    assert.deepStrictEqual(step(12000, 10000, 8000), { move: -8000, advance: 0, owed: 2000 });
  });
  await it('S2 the payment behind an advance is taken back: the advance falls with it, 20.00 owed', () => {
    assert.deepStrictEqual(step(2000, 0, 8000), { move: -8000, advance: 0, owed: 2000 });
  });
  await it('S6 reversed alone then run again: 2,069.50 to the advance, then 1,989.50 back; 80.00 stands, nothing owed', () => {
    assert.deepStrictEqual(step(0, 206950, 0), { move: 206950, advance: 206950, owed: 0 });
    assert.deepStrictEqual(step(198950, 206950, 206950), { move: -198950, advance: 8000, owed: 0 });
  });
  await it('owed per run: Jun 2,587.23 and Kit 1,000.00 named on the 5,574.73 run: 1,987.50 owed, nothing unnamed', async () => {
    const h = handle({ runs: [run('e1', '2026-09-25', 557473)], rows: [row('e1', 'jun', 'paid', 258723), row('e1', 'kit', 'paid', 100000)] });
    await withSchema(true, async () => assert.deepStrictEqual(brief(await money.owedPerRun(h, 'shop', ctx(198750))), { runs: [['2026-09-25', 198750, 0]], undated: 0 }));
  });
  await it('owed per run: 1,000.00 left the bank naming nobody: 4,574.73 owed and 1,000.00 is SEEN as not said to whom', async () => {
    const h = handle({ runs: [run('e1', '2026-09-25', 557473)] });
    await withSchema(true, async () => assert.deepStrictEqual(brief(await money.owedPerRun(h, 'shop', ctx(457473))), { runs: [['2026-09-25', 457473, 100000]], undated: 0 }));
  });
  await it('owed per run: 300.00 left of 11 Sep and the 25 Sep run paid by name: only the 300.00 stays owed, runs + undated = the ledger', async () => {
    const h = handle({ runs: [run('e2', '2026-09-25', 557473), run('e1', '2026-09-11', 50000)], rows: [row('e2', 'all', 'paid', 557473)] });
    await withSchema(true, async () => assert.deepStrictEqual(brief(await money.owedPerRun(h, 'shop', ctx(30000))), { runs: [['2026-09-11', 30000, 20000]], undated: 0 }));
  });
  await it('owed per run: the advance journal credit belongs to its run, never undated (paid 5,574.73, net now 5,494.73, 80.00 advance)', async () => {
    const rows = [row('r1', 'all', 'paid', 557473), row('r1', 'all', 'to_advance', 8000)];
    const h = handle({ runs: [run('e2', '2026-09-25', 549473)], rows, ids: [{ entry_id: 'e2', run_id: 'r1' }] });
    await withSchema(true, async () => assert.deepStrictEqual(brief(await money.owedPerRun(h, 'shop', ctx(0))), { runs: [], undated: 0 }));
  });
  await it('before b994: one read, of the runs; nothing names the new table or column', async () => {
    const h = handle({ runs: [run('e1', '2026-09-25', 557473)] });
    await withSchema(false, async () => assert.deepStrictEqual(brief(await money.owedPerRun(h, 'shop', ctx(557473))), { runs: [['2026-09-25', 557473, 0]], undated: 0 }));
    assert.strictEqual(h.seen.length, 1);
    assert.ok(!/pay_run_money|run_id/.test(h.seen[0]));
  });
  await it('a second money among the rows is refused (409), never added: by the sum, and by one person\'s figures', async () => {
    const second = (failure) => failure.code === 'MONEY_CURRENCY_MISMATCH' && failure.status === 409;
    assert.strictEqual(money.totalOf([{ minor: 1 }, { minor: 2, currency: 'AUD' }], 'AUD', (one) => one.minor), 3);
    assert.throws(() => money.totalOf([{ minor: 1, currency: 'AUD' }, { minor: 2, currency: 'NZD' }], 'AUD', (one) => one.minor), second);
    assert.throws(() => money.figuresOf([{ employee_id: 'k', kind: 'paid', amount_minor: 5, currency: 'NZD' }], 'k', 'AUD'), second);
  });
  console.log('\n  ' + pass + ' checks');
})();
