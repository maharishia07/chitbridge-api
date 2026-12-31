// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * tests/wages-owed.test.cjs — PPL-54 part 1: lib/wages-owed.js picks what is still owed by ROLE from the balance sheet's liabilities. No DB, no network.
 *  · HAND-FIGURES-PAYROLL-AU.md case 1 (one weekly run: PAYG 202.00, super 144.00, net 998.00) and case 10 (3 staff: PAYG 1,556.00, super 901.35, net 5,955.23), in minor units
 *  · the same roles are read whether the credit came from a pay run, a move-in opening balance or an accrual (all post to the role; the ledger line is what is read)
 *  · the net paid out clears wages payable to 0; an overpaid (debit) balance stays negative; no payroll ledger on the chart is null, never 0; a non-AU chart reads its own codes
 *  · the balance sheet answer carries it (books-bs-read.js calls wagesOwedOf): the test fails when that call is removed
 */
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '   ' + extra : '')); } };
const { wagesOwedOf, wagesOwedKey } = require(path.join(API, 'lib', 'wages-owed'));

const AU = [{ code: '2220', role: 'payg_withholding_payable' }, { code: '2230', role: 'super_payable' }, { code: '2420', role: 'wages_payable' }, { code: '2100', role: 'creditors' }];
const lines = (payg, sup, wages) => [{ code: '2220', amount_minor: payg }, { code: '2230', amount_minor: sup }, { code: '2420', amount_minor: wages }, { code: '2100', amount_minor: 555 }];

const one = wagesOwedOf(AU, lines(20200, 14400, 99800));
t('case 1: PAYG 202.00, super 144.00, wages (net) 998.00', one.payg_payable_minor === 20200 && one.super_payable_minor === 14400 && one.wages_payable_minor === 99800);
const ten = wagesOwedOf(AU, lines(155600, 90135, 595523));
t('case 10: PAYG 1,556.00, super 901.35, wages (net) 5,955.23', ten.payg_payable_minor === 155600 && ten.super_payable_minor === 90135 && ten.wages_payable_minor === 595523);
t('creditors are not wages owed (read by role, not by group)', JSON.stringify(ten).indexOf('555') < 0);
t('net paid out: wages payable 0, the other two stay owed', wagesOwedOf(AU, lines(155600, 90135, 0)).wages_payable_minor === 0 && wagesOwedOf(AU, lines(155600, 90135, 0)).super_payable_minor === 90135);
t('no balance line for a role that is on the chart reads 0', wagesOwedOf(AU, []).wages_payable_minor === 0);
t('overpaid stays negative, never clamped or flipped', wagesOwedOf(AU, lines(0, 0, -1250)).wages_payable_minor === -1250);
t('a chart with no payroll ledger is null, not 0', wagesOwedOf([{ code: '2100', role: 'creditors' }], [{ code: '2100', amount_minor: 5 }]) === null);
const AE = [{ code: '2420', role: 'wages_payable' }];
const ae = wagesOwedOf(AE, [{ code: '2420', amount_minor: 7000 }]);
t('a pack with only wages payable: its own balance, the other two null', ae.wages_payable_minor === 7000 && ae.super_payable_minor === null && ae.payg_payable_minor === null);
const bsRead = fs.readFileSync(path.join(API, 'lib', 'books-bs-read.js'), 'utf8');
t('fails closed: an unreadable sheet or chart is null, never 0 owed', wagesOwedOf(AU, undefined) === null && wagesOwedOf(null, []) === null);
t('the answer key is left out (not 0, not null) when the chart has no payroll ledger', JSON.stringify(wagesOwedKey([{ code: '2100', role: 'creditors' }], [])) === '{}' && wagesOwedKey(AU, lines(1, 2, 3)).wages_owed.wages_payable_minor === 3);
t('the balance sheet answer carries wages_owed through the one selector', /\.\.\.wagesOwedKey\(chart\.accounts, liabilities, BooksLib\.packOf\(scope\.req\.books\)\)/.test(bsRead) && /accounts: chart/.test(bsRead));
console.log(pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
