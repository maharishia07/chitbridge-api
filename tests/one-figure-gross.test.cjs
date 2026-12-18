/**
 * one-figure-gross.test.cjs - ONE-FIGURE RC8 (28 Nov 2026, drift exit): gross profit / gross margin has ONE definition (lib/books-report-period.js: grossOf for the P&L and the Overview, marginPctOf for the practice statement; the role-to-class table is lib/books-pl-class, guarded by its own one-owner test).
 *  - golden margins by hand (rounding half away from zero, as the practice SQL did): 1000.00 sales / 600.00 cost = 40.0; 16.00 / 15.99 = 0.1; a 6.25 percent margin reads 6.3, a -6.25 one -6.3; no sale = no margin.
 *  - the P&L route (grossOf) and the practice margin tie: purchase returns on the income side or on the expense side give the same cost, the same percent.
 *  - the practice statement is built from the ONE class table and the ONE margin rule.
 * Offline. Run: node tests/one-figure-gross.test.cjs
 */
// @guard
'use strict';
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const R = require(path.join(API, 'lib', 'books-report-period'));
ok('golden: 1000.00 sales, 600.00 cost = 40 percent', R.marginPctOf(100000, 60000, 'AUD') === 40);
ok('golden: 16.00 sales, 15.99 cost = 0.1 (0.0625 rounds up)', R.marginPctOf(1600, 1599, 'AUD') === 0.1);
ok('golden: a 6.25 percent margin reads 6.3, a -6.25 percent one reads -6.3 (half away from zero)', R.marginPctOf(1600, 1500, 'AUD') === 6.3 && R.marginPctOf(1600, 1700, 'AUD') === -6.3, [R.marginPctOf(1600, 1500, 'AUD'), R.marginPctOf(1600, 1700, 'AUD')].join());
ok('money-std 1218b4: the profit goes through the money door, so a margin asked with no currency refuses (MONEY_*), never guessed', (() => { try { R.marginPctOf(1600, 1500); return false; } catch (e) { return !!e.code; } })());
ok('money-std 1218b4: the practice statement hands the shop currency to the one margin rule', fs.readFileSync(path.join(API, 'lib', 'books-practice.js'), 'utf8').includes('marginPctOf(row.gross_sales_minor, row.gross_cost_minor, require(\'./books\').packOf(setting).currency)'));
ok('no sale (zero, negative, none) is no margin, never 0', R.marginPctOf(0, 500, 'AUD') === null && R.marginPctOf(-5, 1, 'AUD') === null && R.marginPctOf(null, 1, 'AUD') === null);
const sales = (n) => ({ role: 'sales', amount_minor: n }), purchases = (n) => ({ role: 'purchases', amount_minor: n }), returns = (n) => ({ role: 'purchase_returns', amount_minor: n });
const incomeSide = R.grossOf([sales(100000), returns(5000)], [purchases(60000)], 'INR');
const expenseSide = R.grossOf([sales(100000)], [purchases(60000), returns(-5000)], 'INR');
ok('golden: sales 1000.00, purchases 600.00, returns 50.00 = gross profit 450.00 either side the returns sit', incomeSide.gross_profit_minor === 45000 && expenseSide.gross_profit_minor === 45000, JSON.stringify([incomeSide, expenseSide]));
ok('the P&L figures and the practice percent tie: 45 either way', R.marginPctOf(incomeSide.sales_minor, incomeSide.cost_of_sales_minor, 'AUD') === 45 && R.marginPctOf(expenseSide.sales_minor, expenseSide.cost_of_sales_minor, 'AUD') === 45);
// the practice statement reads the ONE class table (the role->class rule and its scan belong to pl-class-one-owner) and the ONE margin rule
const practice = fs.readFileSync(path.join(API, 'lib', 'books-practice.js'), 'utf8');
ok('the practice statement is built from the one class table and has no own percent', practice.includes('salesLedgerSql(') && practice.includes('costOfSalesLedgerSql(') && !practice.includes("LIKE 'sales") && !practice.includes('round((100.0 * (s - c)') && practice.includes('ReportRoles.marginPctOf('));


console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
if (fail) process.exitCode = 1;
