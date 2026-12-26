// @guard
/**
 * tests/movein-cash-roles-1216.test.cjs — walk 16 Dec 2026 rows 1, 22 and the control-name misses (real Xero + QuickBooks books moved in).
 *  · the cash position counts a shop's own / moved-in bank and cash ledgers (role null, in the pack's bank / cash GROUP) through cash-roles.channelOf, both directions:
 *    in the bank group → counted; a card ledger in the bank group stays transit; a loan ledger outside → not counted; no kinds → roles only
 *  · the move-in names a control or fee ledger by ONE reader (move-in.roleOfName): plural / "&" tolerant; Trade Payables stays apart (a control needs its contacts: held for cb-connect + cb-finance)
 *  · a depreciation name is never suggested onto an expense ledger, nor an expense onto Depreciation
 * Pure; no database. Run: node tests/movein-cash-roles-1216.test.cjs
 */
'use strict';
const assert = require('assert');
const { channelOf } = require('../lib/cash-roles');
const { channelRows } = require('../lib/cash-channels');
const MI = require('../lib/move-in');
const Names = require('../lib/move-in-names');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  PASS  ' + name); } catch (e) { fail++; console.log('  FAIL  ' + name + '\n        ' + e.message); } };
const kinds = { cash: 'cash_on_hand', bank: 'bank_accounts' }; /* the AU pack's chart.kinds (lib/reg-au.js CHART) */
const row = (code, role, group, net) => ({ code, role, name: 'L' + code, group, net_minor: net });

t('channelOf: a role-less ledger in the bank group is bank, in the cash group is cash, elsewhere null', () => {
  assert.strictEqual(channelOf(row('1501', null, kinds.bank, 1), kinds), 'bank');
  assert.strictEqual(channelOf(row('1401', null, kinds.cash, 1), kinds), 'cash');
  assert.strictEqual(channelOf(row('2500', null, 'loans', 1), kinds), null);
  assert.strictEqual(channelOf(row('1501', null, kinds.bank, 1)), null);
});
t('channelOf: a role keeps its channel; a card ledger in the bank group is NOT bank', () => {
  assert.strictEqual(channelOf(row('1520', 'card', kinds.bank, 1), kinds), 'card');
  assert.strictEqual(channelOf(row('1300', 'debtors', kinds.bank, 1), kinds), null);
});
t('channelRows: moved-in banks add to the bank row (the role ledger names it); the card row stays its own; a loan is not cash', () => {
  const accounts = { a: row('1500', 'bank', kinds.bank, 100), b: row('1501', null, kinds.bank, 250), c: row('1502', null, kinds.bank, 3825), d: row('1520', 'card', kinds.bank, 7), e: row('2031', null, 'loans', 99) };
  const rows = channelRows(accounts, 'AUD', kinds);
  assert.deepStrictEqual(rows.map((r) => [r.role, r.code, r.balance_minor]), [['bank', '1500', 4175], ['card', '1520', 7]]);
});
t('channelRows: the shop with ONLY moved-in banks shows them, not 0', () => {
  const rows = channelRows({ b: row('1501', null, kinds.bank, 250) }, 'AUD', kinds);
  assert.deepStrictEqual(rows.map((r) => [r.role, r.balance_minor]), [['bank', 250]]);
});
t('channelRows: without kinds only roles count (old callers unchanged)', () => {
  assert.deepStrictEqual(channelRows({ b: row('1501', null, kinds.bank, 250) }, 'AUD'), []);
});
t('roleOfName: plural, "&" and brackets tolerant', () => {
  assert.strictEqual(MI.roleOfName('PAYG Withholdings Payable'), 'payg_withholding_payable');
  assert.strictEqual(MI.roleOfName('Bank charges and fees'), 'bank_charges');
  assert.strictEqual(MI.roleOfName('Bank Fees & Charges'), 'bank_charges');
  assert.strictEqual(MI.roleOfName('Bank Fees'), null); /* a bare Bank Fees stays the person's choice: the AU pack has two fee ledgers (acc-231) */
  assert.strictEqual(MI.roleOfName('Accounts Receivable (A/R)'), 'debtors');
  assert.strictEqual(MI.roleOfName('Trade Debtor'), 'debtors');
  assert.strictEqual(MI.roleOfName('Motor vehicle expenses'), null);
});
t('move-in-names: an unknown or blank name is refused (null, never a guess), so the shop stays closed to a wrong merge', () => {
  assert.strictEqual(Names.roleOfName(''), null);
  assert.strictEqual(Names.roleOfName(null), null);
  assert.strictEqual(Names.roleOfName('Petty cash'), null);
  assert.strictEqual(Names.ledgerOfAccount({ bySource: new Map(), byName: new Map(), byRole: new Map() }, 'X1', 'Nothing'), null);
});
t('ledgerOfAccount: their code first, then the name, then the role ledger the name says it is', () => {
  const ledger = (code) => ({ code });
  const chart = { bySource: new Map([['A1', ledger('1')]]), byName: new Map([['rent', ledger('2')]]), byRole: new Map([['bank_charges', ledger('3')]]) };
  assert.strictEqual(Names.ledgerOfAccount(chart, 'a1', 'Rent').code, '1');
  assert.strictEqual(Names.ledgerOfAccount(chart, '', 'Rent').code, '2');
  assert.strictEqual(Names.ledgerOfAccount(chart, '', 'Bank Fees & Charges').code, '3');
});
t('roleOfName: Trade Payables is NOT a control name here (a control needs contacts; held for cb-connect + cb-finance)', () => {
  assert.strictEqual(MI.roleOfName('Trade Payables'), null);
});
t('suggestFrom_: depreciation never lands on Motor vehicle expenses, an expense never on Depreciation', () => {
  const list = [{ name: 'Motor vehicle expenses' }, { name: 'Depreciation' }, { name: 'Fuel' }];
  assert.notStrictEqual((MI.suggestFrom_('Depreciation - Motor Vehicles', list) || {}).name, 'Motor vehicle expenses');
  assert.notStrictEqual((MI.suggestFrom_('Depreciation', [{ name: 'Motor vehicle expenses' }]) || {}).name, 'Motor vehicle expenses');
  assert.strictEqual((MI.suggestFrom_('Motor Vehicle Expenses', list) || {}).name, 'Motor vehicle expenses');
  assert.strictEqual(MI.suggestFrom_('Motor Vehicle Expenses', [{ name: 'Depreciation' }, { name: 'Fuel' }]), null);
});
t('practice cash SQL (walk row 32): all three reads count a role-less ledger of the cash / bank group, by the group parent, and never name a card or UPI role', () => {
  const Sql = require('../lib/books-store-sql');
  const text = Sql.roleNetSql('$1::uuid', ['cash', 'bank'], '$4::date');
  assert.strictEqual(text.split('.role IS NULL AND').length - 1, 3, 'the period sum, the lines after the day and the later years each read the group');
  assert.ok(/parent_id IN \(SELECT m\.parent_id FROM ledger_account m WHERE m\.entity_id = \$1::uuid/.test(text));
  assert.ok(!/card|upi/.test(text), 'a settlement ledger has a role, so role wins and it is never counted as bank');
  assert.ok(/la\.parent_id/.test(Sql.accountMonthRowsSql('$1::uuid')), 'the month rows carry the ledger parent');
});
/* made-up chart: control 2100 (role creditors) and the unnamed ledger 2412 "Trade Payables" in the same group g1; 2999 is an unrelated ledger of that group */
const control = { account_id: 'c', code: '2100', name: 'Suppliers', role: 'creditors', parent_id: 'g1', currency: 'AUD' };
const unnamed = { account_id: 'u', code: '2412', name: 'Trade Payables', role: null, parent_id: 'g1', currency: 'AUD' };
const other = { account_id: 'o', code: '2999', name: 'Accrued expenses', role: null, parent_id: 'g1', currency: 'AUD' };
const chartIx = { byRole: new Map([['creditors', control]]), groupRows: new Map([['trade_creditors', { account_id: 'g1' }]]) };
t('payables names: Trade Payables belongs under the control group, an unrelated name in that group is NOT the unnamed ledger (explicit marker: name AND group)', () => {
  assert.strictEqual(Names.tradeGroupKey(chartIx, 'Trade Payables'), 'trade_creditors');
  assert.strictEqual(Names.tradeGroupKey(chartIx, 'Rent'), null);
  assert.strictEqual(Names.isUnnamedOf(chartIx, unnamed, 'creditors'), true);
  assert.strictEqual(Names.isUnnamedOf(chartIx, other, 'creditors'), false);
  assert.strictEqual(Names.isUnnamedOf(chartIx, Object.assign({}, unnamed, { parent_id: 'g9' }), 'creditors'), false);
  const found = require('../lib/books-unnamed-owed').unnamedLedgersOf([control, unnamed, other]);
  assert.deepStrictEqual(found.creditors.map((row) => row.code), ['2412']);
  assert.deepStrictEqual(found.debtors, []);
});
t('journal routing: a line naming a known contact goes to the control (with that party), a line naming none or an unknown one stays on its own ledger and is never held', () => {
  const parties = { creditors: new Map([['contact 0012', { party_id: 'p1' }]]) };
  assert.strictEqual(Names.controlFor(chartIx, unnamed, 'Contact 0012', parties).code, '2100');
  assert.strictEqual(Names.controlFor(chartIx, unnamed, '', parties).code, '2412');
  assert.strictEqual(Names.controlFor(chartIx, unnamed, 'Contact 0099', parties).code, '2412');
  assert.strictEqual(Names.controlFor(chartIx, other, 'Contact 0012', parties).code, '2999');
});
t('walk 16 Dec round 4: moved-in ledgers carry no currency of their own (null): the not-named sum uses the shop currency, never refuses ("An amount needs its currency")', async () => {
  const Store = require('../lib/books-store'), real = { accounts: Store.accounts, accountNet: Store.accountNet };
  const rows = [Object.assign({}, control, { currency: null }), Object.assign({}, unnamed, { currency: null })];
  const groupRow = { account_id: 'g1', code: 'G2100', name: 'Trade Creditors', role: null, parent_id: null, currency: null, is_group: true, tally_group: 'Trade Creditors' };
  const Books = require('../lib/books'), sheet = Books.balanceSheet, readContext = Books.ledgerCtx;
  Books.ledgerCtx = async () => ({ chart: rows.concat(groupRow) }); /* the chart is read once, with the sheet's context */
  const on = (accounts) => [{ accounts }]; /* controlTotals reads the balance sheet's lines (ACC-577) */
  Books.balanceSheet = async () => ({ assets: [], liabilities: on([{ code: control.code, role: 'creditors', amount_minor: 25000 }, { code: unnamed.code, role: null, amount_minor: 100000 }]) });
  Store.accounts = async () => rows.concat(groupRow);
  Store.accountNet = async (h, e, id) => ({ c: -25000, u: -100000 })[id] || 0;
  try {
    const totals = await require('../lib/books-dues').controlTotals({}, 'e1', 'AUD');
    assert.strictEqual(totals.to_pay_minor, 125000);
    assert.strictEqual(totals.unnamed_to_pay_minor, 100000);
    /* ACC-577: a real 'customer deposits' ledger is not a party paid ahead (it was never taken off the customers), and a not-named ledger the sheet prints on the other side takes away */
    const deposits = { code: '2400', role: 'customer_advance', name: 'Customer deposits' };
    Books.balanceSheet = async () => ({
      assets: on([{ code: '1300', role: 'debtors', amount_minor: 100000 }]),
      liabilities: on([Object.assign({ amount_minor: 20000 }, deposits), Object.assign({ amount_minor: 900, parties: 1 }, deposits), { code: unnamed.code, role: null, amount_minor: 5000 }])
    });
    const split = await require('../lib/books-dues').controlTotals({}, 'e1', 'AUD', '2026-12-25');
    assert.strictEqual(split.customer_ahead_minor, 900);
    assert.strictEqual(split.to_collect_minor, 100000);
    assert.strictEqual(split.to_pay_minor, 5000);
  } finally { Object.assign(Store, real); Books.balanceSheet = sheet; Books.ledgerCtx = readContext; }
});
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
