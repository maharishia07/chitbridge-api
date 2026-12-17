// @guard
'use strict';
/**
 * tests/bas-w1w2-ledger-1217.test.cjs — BAS W1 / W2 read from the LEDGER ROLES, not only from pay-run entries (17 Dec 2026, P1 seen in all five real books: W1 and W2 came out 0).
 * HAND FIGURES (made-up shop "Test Bakery Pty Ltd"): wages 10,000.00 a month, PAYG withheld 2,000.00 a month, Oct, Nov, Dec 2026 (BAS period 2026-Q2 = Oct-Dec).
 *   a quarterly reporter:  W1 = 30,000.00, W2 = 6,000.00        a MONTHLY PAYG reporter on the same quarterly statement: the LAST month, W1 = 10,000.00, W2 = 2,000.00
 *   W2 counts the withholding ledger only in an entry that ALSO has a wages line (payroll-shaped): a remittance (Dr withholding, Cr bank), its reversal and the tax office's settlement
 *   journals never move W2 · a reversal of November's journal carries wages, so it takes back W1 10,000.00 and W2 2,000.00 (20,000.00 / 4,000.00) · a payroll correction (Cr wages 1,064.00
 *   beside Dr withholding 184.00, the real Xero shape) nets both.
 * Offline: a fake handle returns the lines the SQL would select (the three modes are classified by the SQL; the Postgres proof is the box run); the figure comes from the real AU pack.
 */
const assert = require('assert');
const { payRunRows, windowOf } = require('../lib/books-pay-run');
const AU = require('../lib/reg-au');
let pass = 0;
const it = async (what, fn) => { try { await fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };
const W = 'wages', P = 'payg_withholding_payable';
let seq = 0;
const entry = (...lines) => { seq += 1; return lines.map((item) => Object.assign({ entry_id: 'e' + seq }, item)); };
const line = (role, dr, cr, run) => ({ role, dr_minor: String(dr), cr_minor: String(cr), pay_run: !!run });
const month = () => entry(line(W, 1000000, 0), line(P, 0, 200000)); /* Dr Wages 10,000.00 · Cr PAYG 2,000.00 (the bank credit has no role in this list) */
/** a handle that answers like the SQL for ONE window: the lines of the months inside it */
const handleFor = (byMonth) => ({ query: async (sql, args) => ({ rows: [].concat(...Object.keys(byMonth).filter((m) => m >= args[1].slice(0, 7) && m <= args[2].slice(0, 7)).map((m) => byMonth[m])) }) });
const bas = async (byMonth, frequency) => {
  const rows = [];
  await payRunRows(handleFor(byMonth), 'e1', { pack: AU }, '2026-10-01', '2026-12-31', rows, frequency);
  const out = AU.returns.bas({ period: '2026-Q2', simpler: true }, rows);
  return { W1: out.labels.W1.minor, W2: out.labels.W2.minor };
};
(async () => {
  const quarter = () => ({ '2026-10': month(), '2026-11': month(), '2026-12': month() });
  await it('the pack carries returns.payg (the test is meaningless without it)', () => assert.ok(AU.returns.payg && AU.returns.payg.w1_roles.includes(W)));
  await it('quarterly reporter: three months of plain wages journals give W1 30,000.00 and W2 6,000.00 (was 0 and 0)', async () => assert.deepStrictEqual(await bas(quarter(), 'quarterly'), { W1: 3000000, W2: 600000 }));
  await it('no PAYG frequency held reads the whole period like a quarterly reporter', async () => assert.deepStrictEqual(await bas(quarter(), undefined), { W1: 3000000, W2: 600000 }));
  await it('monthly PAYG reporter on the quarterly statement: the last month only, W1 10,000.00 and W2 2,000.00', async () => assert.deepStrictEqual(await bas(quarter(), 'monthly'), { W1: 1000000, W2: 200000 }));
  await it('a remittance (Dr withholding, plain entry) never moves W2', async () => {
    const withRemit = quarter(); withRemit['2026-12'] = withRemit['2026-12'].concat(entry(line(P, 200000, 0)));
    assert.deepStrictEqual(await bas(withRemit, 'quarterly'), { W1: 3000000, W2: 600000 });
  });
  await it('a reversal of November (it carries the wages line) takes back W1 10,000.00 and W2 2,000.00', async () => {
    const reversed = quarter(); reversed['2026-12'] = reversed['2026-12'].concat(entry(line(W, 0, 1000000), line(P, 200000, 0)));
    assert.deepStrictEqual(await bas(reversed, 'quarterly'), { W1: 2000000, W2: 400000 });
  });
  await it('a reversal of a remittance (Cr withholding) never ADDS to W2', async () => {
    const undone = quarter(); undone['2026-12'] = undone['2026-12'].concat(entry(line(P, 0, 200000)));
    assert.deepStrictEqual(await bas(undone, 'quarterly'), { W1: 3000000, W2: 600000 });
  });
  await it('a payroll correction (Cr wages 1,064.00 beside Dr withholding 184.00) nets both; the tax office settlement journal (Cr withholding, no wages) never counts', async () => {
    const fix = quarter(); fix['2026-12'] = fix['2026-12'].concat(entry(line(W, 0, 106400), line(P, 18400, 0)), entry(line(P, 0, 13557100)));
    assert.deepStrictEqual(await bas(fix, 'quarterly'), { W1: 3000000 - 106400, W2: 600000 - 18400 });
  });
  await it('a pay-run entry keeps both sides as before (its reversal nets W2 as the ledger does)', async () => {
    const run = { '2026-10': entry(line(W, 970000, 0, true), line(P, 0, 171000, true)), '2026-11': entry(line(W, 0, 970000, true), line(P, 171000, 0, true)) };
    assert.deepStrictEqual(await bas(run, 'quarterly'), { W1: 0, W2: 0 });
  });
  await it('windowOf: monthly on a quarter = the last calendar month; a one-month period or a quarterly reporter reads whole', () => {
    assert.deepStrictEqual(windowOf('2026-10-01', '2026-12-31', 'monthly'), { start: '2026-12-01', end: '2026-12-31' });
    assert.deepStrictEqual(windowOf('2026-12-01', '2026-12-31', 'monthly'), { start: '2026-12-01', end: '2026-12-31' });
    assert.deepStrictEqual(windowOf('2026-10-01', '2026-12-31', 'quarterly'), { start: '2026-10-01', end: '2026-12-31' });
  });
  await it('PAYG frequency is ONE setup answer, asked only where the pack reads W1 / W2, and carried into the return query', () => {
    const asks = require('../lib/country-asks');
    assert.ok(asks.asksOf(AU).some((ask) => ask.key === 'payg_period' && !ask.required));
    assert.ok(!asks.asksOf({ returns: { id: 'GSTR3B' } }).some((ask) => ask.key === 'payg_period'));
    assert.strictEqual(asks.returnQueryOf({ payg_period: 'monthly' }, {}, AU).payg_period, 'monthly');
    assert.strictEqual(asks.mergeAsked({}, { payg_period: 'monthly' }, AU).asked.payg_period, 'monthly');
    assert.throws(() => asks.mergeAsked({}, { payg_period: 'weekly' }, AU), /one of/);
  });
  await it('move-in: Xero / QuickBooks wage and PAYG account names land on the pack roles', () => {
    const { roleOfName } = require('../lib/move-in-names');
    assert.strictEqual(roleOfName('Wages and Salaries'), W);
    assert.strictEqual(roleOfName('Wages & Salaries'), W);
    assert.strictEqual(roleOfName('PAYG Withholdings Payable'), P);
    assert.strictEqual(roleOfName('PAYG Withholding'), P);
  });
  console.log('\n' + pass + ' passed');
})();
