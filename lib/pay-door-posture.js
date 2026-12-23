'use strict';
/**
 * lib/pay-door-posture.js — may the pay door run on a `test` register row? Only on a SIT box or a local stack (people; payroll build S03, 23 Dec 2026).
 * OWNER     cb-people
 * RISK      money, security
 * OWNS      stateOpen(state, flags) — is a register row's state open for this shop and this install: 'live' always, 'test' only in a test posture · bootErrors() — a `test` row anywhere else refuses the boot
 * CALLED BY lib/pay-calc.js doorRefusal · lib/dev-otp.js bootPreflightErrors
 * FLOW      register row ──▶ 'live' open · 'test' ──▶ the shop's payroll_suite flag + CB_PAY_TEST_DOOR=1 + fault-switch postureIsTest (open env word, test database host, not managed, no Railway variable) ──▶ open, else the row reads as a draft
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ ONE POSTURE, NOT TWO: the test-box reading is lib/fault-switch.js postureIsTest, the same one the fault switch uses. NODE_ENV alone is never enough (production once carried NODE_ENV=" development", fault-switch.js:51).
 * ⭐ ONLY ATHI TURNS A ROW LIVE (his own PR). `test` exists so the 12 hand cases can be proved on a booked box without that: it is refused at boot anywhere else.
 */
const REGISTER = require('../data/pay-door-register.json');
const { suiteOn } = require('./policy-payroll');

const TEST = 'test';
const envSwitch = () => String(process.env.CB_PAY_TEST_DOOR || '').trim() === '1';
const postureIsTest = () => require('./fault-switch').postureIsTest();

/** is this register state open for this shop on this install? 'live' always; 'test' only with the shop's suite flag, the explicit env switch and a test posture; anything else (draft, unknown) is shut */
const stateOpen = (state, flags) => state === 'live' || (state === TEST && suiteOn(flags) && envSwitch() && postureIsTest());

/** boot: a `test` row in the register outside a test posture refuses the start (empty when no row says test, or the place is a SIT box or a local stack) */
function bootErrors() {
  const rows = Object.keys(REGISTER.packs).flatMap((country) => Object.keys(REGISTER.packs[country]).filter((version) => REGISTER.packs[country][version] === TEST).map((version) => country + ' ' + version));
  return rows.length && !postureIsTest() ? ['data/pay-door-register.json has a test row (' + rows.join(', ') + ') but this is not a SIT box or a local stack: set it back to draft. Only a draft or a live row may ship.'] : [];
}

module.exports = { stateOpen, bootErrors, TEST };
