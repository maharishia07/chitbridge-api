// @guard
'use strict';
/**
 * CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER cb-people · RISK money
 * tests/pay-door-register-covers-latest.test.cjs — 23 Dec 2026 (S03 proof finding): a shop with no pack stamp reads the LATEST pack of its country (lib/books-pack-pin), but data/pay-door-register.json named only 1.0.17 while AU was at 1.0.18, so turning 1.0.17 live would have left those shops on PAY_CALC_PACK_DRAFT.
 *  · THE RULE: for every country the register lists, the latest registered pack's version has a row (draft, test or live: only the owner turns one live). A new pack release with no register row fails here.
 *  · MUTANT: with the latest row removed from a copy of the register, the check reports it.
 * The state of a row is never read for its value; only that it exists and is one of draft | test | live.
 */
const assert = require('assert');
const regulation = require('../lib/regulation');
const REGISTER = require('../data/pay-door-register.json');

const STATES = ['draft', 'test', 'live'];

/** the countries whose latest pack version has no register row → ['AU 1.0.18', ...] (empty when covered) */
function uncovered(register) {
  return Object.keys(register.packs).flatMap((country) => {
    const latest = regulation.packFor(country);
    const version = latest && latest.version;
    return STATES.includes(register.packs[country][version]) ? [] : [country + ' ' + version];
  });
}

assert.deepStrictEqual(uncovered(REGISTER), [], 'the pay-door register has no row for the latest pack version a shop reads');
console.log('ok  the register has a row for the latest pack of every country it lists');

const without = JSON.parse(JSON.stringify(REGISTER));
const latestAU = regulation.packFor('AU').version;
delete without.packs.AU[latestAU];
assert.deepStrictEqual(uncovered(without), ['AU ' + latestAU], 'mutant: a register missing the latest AU row must be reported');
console.log('ok  mutant: a missing latest row is reported');

assert.ok(Object.keys(REGISTER.packs).includes('AU'), 'AU is listed');
console.log('ok  AU is listed');
