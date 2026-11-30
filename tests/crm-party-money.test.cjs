'use strict';
// @guard
/**
 * crm-party-money.test.cjs — lib/crm-party-money.js: the CRM's money is the books' reader renamed, never added.
 * Pure node: crmDues renames a reader row (unit per rule), refuses a missing/unknown read with null money (fail closed, never 0), headsOf says nothing when the ledger is off.
 * Run: node tests/crm-party-money.test.cjs
 */
const PM = require('../lib/crm-party-money');
let pass = 0, bad = 0;
const ok = (name, cond) => { if (cond) pass++; else { bad++; console.log('   FAIL ' + name); } };

const row = { owes_us_minor: 500, we_owe_minor: 200, net_minor: 300, net_label: 'they owe you', customer_oldest_due: '2026-10-01', customer_no_terms: false };
const money = { rows: new Map([['p1', row]]), day: '2026-11-30', currency: 'INR' };
const dues = PM.crmDues(money, 'p1', { customer: true, supplier: true });
ok('a both-sides party carries the reader figures renamed, side both', dues.owes_us_minor === 500 && dues.we_owe_minor === 200 && dues.net_minor === 300 && dues.balance_minor === 300 && dues.side === 'both');
ok('open_side is true when either half is owed', dues.open_side === true);
ok('a party the reader has no row for reads settled (0), not unknown', PM.crmDues(money, 'p2', { customer: true }).net_minor === 0);
ok('ledger off: no dues at all (null)', PM.crmDues({ off: true }, 'p1', { customer: true }) === null);
const unknown = PM.crmDues({ unknown: true }, 'p1', { supplier: true });
ok('fail closed: a failed read is unknown, every figure null, never 0', unknown.unknown === true && unknown.net_minor === null && unknown.owes_us_minor === null && unknown.we_owe_minor === null);
ok('headsOf says nothing when the ledger is off or unread', PM.headsOf([], {}, { off: true }, false) === null && PM.headsOf([], {}, { unknown: true }, false) === null);
const noMoneyHead = PM.headsOf([{ dues }], { no_money: true }, money, false);
ok('refusal path: a seat the books refuse gets null money keys and cost_hidden', noMoneyHead.owes_us_minor === null && noMoneyHead.we_owe_minor === null && noMoneyHead.cost_hidden === true);
console.log('  ' + pass + ' passed, ' + bad + ' failed');
process.exitCode = bad ? 1 : 0;
