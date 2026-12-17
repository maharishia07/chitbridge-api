// @guard
'use strict';
/**
 * tests/sales-group-roles.test.cjs — walk 16 Dec 2026 (real QuickBooks books moved in): a role-less ledger in the Sales group ("Gross Receipts") is Sales EVERYWHERE the value is read.
 * ONE predicate, books-store-sql.salesLedgerSql, built on the ONE group-member builder that inRolesSql (the cash rule of walk row 32) also uses. Its readers: the sold-entries look (practice
 * year on year) · the practice months · the Day book per day · the Day book per entry · the offer sales · the P&L gross profit (the flag books-mis puts on the engine's rows).
 * HAND (made-up, AUD minor): Sales (role) 100000 + Gross Receipts (no role, Sales group, income) 64950 = 164950; Insurance Recoveries (no role, other income) 1200 is NOT sales; cost 40000 → gross 124950.
 * It goes red when: a reader keeps its own role test · the group rule loses the income / not-a-group-head test · inRolesSql output moves · grossOf ignores the flag.
 * The SQL itself runs in tests/sales-group-roles.realstack.cjs (CI, real Postgres). Run: node tests/sales-group-roles.test.cjs
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const Sql = require('../lib/books-store-sql'), Period = require('../lib/books-report-period'), Daybook = require('../lib/books-daybook');
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n       ' + e.message); } };
const lib = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', name), 'utf8');

t('inRolesSql text is unchanged by the refactor onto the group-member builder (byte for byte)', () => {
  const was = "(r.role IN ('cash','bank') OR (r.role IS NULL AND r.parent_id IN (SELECT m.parent_id FROM ledger_account m WHERE m.entity_id = $1 AND m.parent_id IS NOT NULL AND m.role IN ('cash','bank'))))";
  assert.strictEqual(Sql.inRolesSql('r', '$1', ['cash', 'bank']), was);
});
t('salesLedgerSql: the Sales role, or a role-less INCOME ledger that is not a group head, in the same group as a Sales-role ledger', () => {
  const text = Sql.salesLedgerSql('la', '$1');
  assert.ok(text.startsWith("(la.role LIKE 'sales%' OR (la.role IS NULL AND la.is_group IS NOT TRUE AND "), text);
  assert.ok(text.includes("la.nature = 'income'"), 'the P&L own income test (plIncomeSql)');
  assert.ok(text.includes("la.parent_id IN (SELECT m.parent_id FROM ledger_account m WHERE m.entity_id = $1 AND m.parent_id IS NOT NULL AND m.role LIKE 'sales%')"), 'the group is read through the parent of a Sales-role ledger');
});
t('every SQL reader of Sales reads salesLedgerSql, none keeps its own role test', () => {
  for (const file of ['books-store.js', 'books-practice.js', 'books-day-sales.js', 'offer-books.js']) {
    const text = lib(file);
    assert.ok(text.includes('salesLedgerSql('), file + ' must read salesLedgerSql');
    assert.ok(!text.includes('salesRoleSql('), file + ' keeps its own salesRoleSql');
  }
  assert.ok(lib('books-store.js').includes("AS account_sales"), 'the Day book lines carry the flag');
  assert.ok(lib('books-mis.js').includes('ledgerClassCodes'), 'the P&L gross profit reads the same codes');
});
t('grossOf: a flagged role-less income row is Sales; an unflagged one (other income) is not; no flag = the role rule as before', () => {
  const income = [{ role: 'sales', amount_minor: 100000 }, { role: null, sales: true, amount_minor: 64950 }, { role: null, sales: false, amount_minor: 1200 }];
  const gross = Period.grossOf(income, [{ role: 'purchases', amount_minor: 40000 }], 'AUD');
  assert.deepStrictEqual([gross.sales_minor, gross.cost_of_sales_minor, gross.gross_profit_minor], [164950, 40000, 124950]);
  assert.strictEqual(Period.grossOf([{ role: null, amount_minor: 5 }], [], 'AUD'), null, 'no Sales account, no gross profit');
  /* accepted limit (critic 16 Dec): a role-less income ledger such as "Interest received" filed by the person in the SAME group as Sales counts as Sales: the group is the chart's own statement of what is sales */
});
t('grossOf cost of sales (BIZ-new-3): a flagged role-less expense is cost; an unflagged one (rent) is not. Hand: sales 100000, purchases 30000 + freight 5000 (no role, cost group) = 35000, rent 9000 left out', () => {
  const gross = Period.grossOf([{ role: 'sales', amount_minor: 100000 }], [{ role: 'purchases', amount_minor: 30000 }, { role: null, cost: true, amount_minor: 5000 }, { role: null, cost: false, amount_minor: 9000 }], 'AUD');
  assert.deepStrictEqual([gross.sales_minor, gross.cost_of_sales_minor, gross.gross_profit_minor], [100000, 35000, 65000]);
});
t('costOfSalesLedgerSql: a cost role, or a role-less EXPENSE ledger that is not a group head, in the group of one; the practice cogs and the P&L gross read it', () => {
  const text = Sql.costOfSalesLedgerSql('la', '$1');
  assert.ok(text.startsWith("(la.role IN ('purchases'") && text.includes('la.is_group IS NOT TRUE') && text.includes("la.nature <> 'income'"), text);
  assert.ok(text.includes("m.role IN ('purchases'"), 'the group is read through a cost-role ledger');
  assert.ok(lib('books-practice.js').includes('costOfSalesLedgerSql(') && !lib('books-practice.js').includes('costOfSalesRolesSql('), 'the practice cogs');
});
t('the Day book entry: a flagged line counts as Sales (Cr less Dr), an unflagged role-less line does not', () => {
  const line = (account_sales, cr) => ({ entry_id: 'e1', entry_no: 'J1', posting_date: '2026-11-01', event_type: 'manual', code: '4002', account_name: 'x', account_role: null, account_sales, party_id: null, dr_minor: 0, cr_minor: cr, counter_id: null, tax_rate: null, currency: 'AUD' });
  assert.strictEqual(Daybook.entriesOf([line(true, 64950), line(false, 1200)], new Map(), null)[0].sales_minor, 64950);
});
console.log('\n  ' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
