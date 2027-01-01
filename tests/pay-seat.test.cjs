// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK privacy
 * tests/pay-seat.test.cjs — one table of seats, the expected answer written out by hand for pay and for hours. No DB, no network
 * (the same seats through the real routes: tests/pay-seat.realstack.cjs on a booked box).
 *  · PAY follows the whole-business seat: the owner, and a manager who can edit and holds the whole business (the flag, or a business with no branch)
 *  · HOURS: the owner, and a manager who can edit
 * Run: node tests/pay-seat.test.cjs
 */
const assert = require('./support/counted-assert.cjs');
const fs = require('fs');
const path = require('path');
const { payDetailsGate, hoursGate } = require('../lib/pay-details');

const person = (extra) => ({ identity: Object.assign({ identity_id: 'p', identity_type: 'actor', parent_entity_id: 'shop', hat: 'manager', access_level: 'editor', whole_entity: false }, extra) });
/* [who, the request, pay, hours] */
const SEATS = [
  ['owner', { identity: { identity_id: 'o', identity_type: 'entity' } }, true, true],
  ['own bookkeeper, whole-business flag', person({ whole_entity: true }), true, true],
  ['manager who can edit, business with no branch', person({ no_branch: true }), true, true],
  ['manager of one branch who can edit', person({ no_branch: false }), false, true],
  ['manager who can edit, reach not known', person({}), false, true],
  ['manager who can only view, whole business', person({ whole_entity: true, access_level: 'viewer' }), false, false],
  ['counter', person({ hat: 'act', no_branch: true }), false, false],
  ['outside firm through a grant', person({ whole_entity: true, acting_for_grant: 'g1' }), false, false],
  ['key', Object.assign({ api_key: 'k' }, person({ whole_entity: true })), false, false]
];
for (const [who, req, pay, hours] of SEATS) {
  assert.strictEqual(!!payDetailsGate(req), pay, 'pay: ' + who);
  assert.strictEqual(!!hoursGate(req), hours, 'hours: ' + who);
  console.log('  ok  ' + who + ' · pay ' + pay + ' · hours ' + hours);
}

/* each door asks its own seat */
const source = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
assert.ok(/details\.payDetailsGate\(req\)/.test(source('routes/people.js')) && !/hoursGate/.test(source('routes/people.js')), 'the pay routes ask the pay seat');
assert.ok(/details\.hoursGate\(req\)/.test(source('routes/people-attendance.js')) && !/payDetailsGate/.test(source('routes/people-attendance.js')), 'the hours routes ask the hours seat');
const asked = source('routes/people.js').split('\n').filter((line) => /^router\.(get|put|post)\(/.test(line) && /(\/pay\b|\/pay'|pay-items|pay-calc|pay-run|payroll\/)/.test(line));
assert.strictEqual(asked.length, 8, 'the pay routes counted: ' + asked.length);
assert.ok(asked.every((line) => /, auth, seatGate,/.test(line)), 'every pay route has the seat gate right after sign-in');
console.log('  ok  each door asks its own seat');
