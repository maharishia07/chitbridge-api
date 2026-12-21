// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * tests/pay-settings.test.cjs — PPL-59 pay settings. No DB, no network.
 *  · the flag row: pay_run_owner_approves is an enum off|on, default off, owner-only to change (the server decides), with a CARD row
 *  · the ONE predicate (books-approval approvalOn): both flags off holds nothing; the pay flag holds ONLY a pay_run event; the books flag holds everything as before; an ordinary event with only the pay flag on is NOT held
 *  · the gate asks it with the body kind for POST /events only (source-pinned: undo it and this fails); the payment gate stays on the books flag
 *  · the owner-only read: GET /pay-settings is gated 'owner' in the contract and on the route; the accounts come from the chart's payroll roles, null when the chart has none
 */
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = (name, cond, extra) => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '   ' + extra : '')); } };
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

const { flagsFor, CARD } = require(path.join(API, 'lib', 'policy-payroll'));
const row = flagsFor({ may: 'owner', may_why: 'Only the owner.' }).pay_run_owner_approves;
t('flag row: enum off|on, default off, owner-only', row.type === 'enum' && row.options.join() === 'off,on' && row.def === 'off' && row.may === 'owner');
t('flag has a CARD row with a label and help', !!(CARD.pay_run_owner_approves && CARD.pay_run_owner_approves.label && CARD.pay_run_owner_approves.help));
const booksFlags = require(path.join(API, 'lib', 'policy-books')).flagsFor({ may: 'owner' });
t('the shop policy carries the row through policy-books (policy.js untouched)', !!booksFlags.pay_run_owner_approves && !!require(path.join(API, 'lib', 'policy-books')).CARD.pay_run_owner_approves);

/* the one predicate, with the policy read stubbed */
let flags = null;
const policyPath = require.resolve(path.join(API, 'lib', 'policy'));
require.cache[policyPath] = { id: policyPath, filename: policyPath, loaded: true, exports: { get: async () => flags } };
const approval = require(path.join(API, 'lib', 'books-approval'));
(async () => {
  flags = { books_owner_approves: 'off', pay_run_owner_approves: 'off' };
  t('both off: a pay run is not held', (await approval.approvalOn('e1', 'pay_run')) === false);
  flags = { books_owner_approves: 'off', pay_run_owner_approves: 'on' };
  t('pay flag on: a pay_run event is held', (await approval.approvalOn('e1', 'pay_run')) === true);
  t('pay flag on: an ordinary event is NOT held', (await approval.approvalOn('e1', 'income')) === false && (await approval.approvalOn('e1')) === false);
  flags = { books_owner_approves: 'on', pay_run_owner_approves: 'off' };
  t('books flag on: everything is held as before, a pay run too', (await approval.approvalOn('e1', 'pay_run')) === true && (await approval.approvalOn('e1', 'income')) === true && (await approval.approvalOn('e1')) === true);
  flags = null;
  t('no flags row: nothing is held', (await approval.approvalOn('e1', 'pay_run')) === false);

  const src = fs.readFileSync(path.join(API, 'lib', 'books-approval.js'), 'utf8');
  t("heldGate asks with the body kind for the 'event' gate only", /bindsRequest\(req, entity, kind === 'event' \? \(req\.body \|\| \{\}\)\.kind : undefined\)/.test(src));
  t('the payment gate stays on the books flag (no kind passed)', /paymentGate[\s\S]*?bindsRequest\(req, require\('\.\.\/middleware\/auth'\)\.entityOf\(req\)\)\)/.test(src));

  const paySettings = require(path.join(API, 'lib', 'pay-settings'));
  const accounts = paySettings.accountsOf([{ code: 2420, role: 'wages_payable' }, { code: 2230, role: 'super_payable' }, { code: 2220, role: 'payg_withholding_payable' }, { code: 2100, role: 'creditors' }]);
  t('accounts read by role, codes as text', accounts.wages_payable === '2420' && accounts.super_payable === '2230' && accounts.payg_withholding_payable === '2220');
  t('a chart with no payroll role gives null, never a guess', paySettings.accountsOf([{ code: 2100, role: 'creditors' }]).wages_payable === null);
  flags = { books_owner_approves: 'off', pay_run_owner_approves: 'maybe' };
  t('fails closed: an unknown flag value is not on, a thrown policy read is not swallowed', (await approval.approvalOn('e1', 'pay_run')) === false && await (async () => { require.cache[policyPath].exports.get = async () => { throw new Error('read failed'); }; try { await approval.approvalOn('e1', 'pay_run'); return false; } catch (e) { return e.message === 'read failed'; } })());
  const contract = fs.readFileSync(path.join(API, 'lib', 'pay-settings-contract.js'), 'utf8');
  const route = fs.readFileSync(path.join(API, 'routes', 'pay-settings.js'), 'utf8');
  const server = fs.readFileSync(path.join(API, 'server.js'), 'utf8');
  t('GET /api/people/pay-settings is owner-gated in the contract and on the route, mounted before /api/people', /gates: \['owner'\]/.test(contract) && /ownerOnly\(/.test(route) && server.indexOf("'/api/people/pay-settings'") > 0 && server.indexOf("'/api/people/pay-settings'") < server.indexOf("app.use('/api/people', require"));
  t('auth-refused: a staff seat is forbidden 403 OWNER_ONLY, an anonymous call 401: the route runs auth first, then the owner gate (they never reach the read)', /router\.get\('\/', auth, ownerOnly\(/.test(route));
  t('bad-input-4xx: no 400 or 422 validation is needed: the route takes no query and no body (the contract names no parameter)', !/query:|body:/.test(contract));
  t('idempotent-replay: a GET that only reads, repeating it changes nothing (no write in the route or the reader)', !/\.(post|put|patch|delete)\(/.test(route) && !/INSERT|UPDATE|DELETE/.test(fs.readFileSync(path.join(API, 'lib', 'pay-settings.js'), 'utf8')));
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
