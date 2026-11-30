#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/pl-class-one-owner.test.cjs — ONE role → P&L class rule (drift r6 follow-up, 29 Nov). The client P&L (books-report-period.grossOf), the practice page (books-practice) and
 * the sold-entries look (books-store) read lib/books-pl-class.js; a second prefix rule (startsWith('sales') / LIKE 'sales%') or a second cost-of-sales list in lib/ fails here.
 * Not matched on purpose: specific-role lookups (role === 'sales_export', 'sales_' + id) — those pick ONE account, they do not classify.
 * OWNS      the guard + its planted-copy self-test + the SQL-twin golden strings        CALLED BY npm guards        CARD  26-reporting-mis-and-bi
 */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const LIB = path.join(__dirname, '..', 'lib');
const OWNER = 'books-pl-class.js';
const PL = require('../lib/books-pl-class');
const RULES = [
  [/startsWith\(\s*['"]sales['"]\s*\)/, "a JS 'sales' prefix test"],
  [/LIKE\s+'sales%'/i, "a SQL LIKE 'sales%'"],
  [/COST_OF_SALES_ROLES\s*=\s*\[/, 'a cost-of-sales list literal'],
  [/\[\s*'purchases'\s*,\s*'changes_in_inventories'/, 'a copy of the cost-of-sales roles'],
  [/COST_OF_SALES_ROLES\.includes\(/, 'a cost-of-sales membership test (use isCostOfSalesRole)'],
];
const scan = (name, text) => RULES.filter(([re]) => re.test(text)).map(([, what]) => name + ': ' + what);
const found = fs.readdirSync(LIB).filter((f) => f.endsWith('.js') && f !== OWNER).flatMap((f) => scan(f, fs.readFileSync(path.join(LIB, f), 'utf8')));
assert.deepStrictEqual(found, [], 'a second role→class rule in lib/ (read books-pl-class instead): ' + found.join(' | '));
/* planted-copy self-test: each copy shape must be caught */
for (const planted of ["const isSales = (role) => role.startsWith('sales');", "WHERE ab.role LIKE 'sales%'", "const COST_OF_SALES_ROLES = ['x'];", "const l = ['purchases', 'changes_in_inventories'];", "COST_OF_SALES_ROLES.includes(role)"]) assert.ok(scan('planted.js', planted).length > 0, 'guard missed: ' + planted);
assert.deepStrictEqual(scan('ok.js', "row.role === 'sales_export' || row.role === 'sales_' + id"), [], 'specific-role lookups are not a classifier');
/* the SQL twin and the JS rule say the same thing: golden text + a role table */
assert.strictEqual(PL.salesRoleSql('ab.role'), "ab.role LIKE 'sales%'");
assert.strictEqual(PL.costOfSalesRolesSql('ab.role'), "ab.role IN ('purchases','changes_in_inventories','purchase_returns','freight_inward','packing')");
const like = (v) => v != null && /^sales.*$/s.test(v); /* the LIKE 'sales%' reading, case-sensitive, NULL is not a match */
for (const role of ['sales', 'sales_returns', 'sales_export', 'Sales', 'wages', 'purchases', 'freight_inward', 'packing', 'debtors', '', null, undefined]) {
  assert.strictEqual(PL.isSalesRole(role), like(role), 'sales: ' + role);
  assert.strictEqual(PL.isCostOfSalesRole(role), PL.COST_OF_SALES_ROLES.includes(role), 'cost: ' + role);
}
/* refusal path: a role the table does not name is refused as sales and as cost; unknown input fails closed to "not a P&L class", never throws, never guessed */
assert.doesNotThrow(() => PL.isSalesRole({}));
assert.ok(!PL.isSalesRole(null) && !PL.isCostOfSalesRole(undefined), 'a missing role is refused, never guessed');
assert.ok(!PL.isCostOfSalesRole('wages'), 'wages are an operating expense (batch 1126)');
console.log('   ok   pl-class-one-owner (' + fs.readdirSync(LIB).length + ' lib files scanned, ' + RULES.length + ' rules, 5 planted copies caught)');
