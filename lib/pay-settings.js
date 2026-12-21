// OWNS      the owner's read of the shop's payroll wiring: the approval flag, the accounts a pay run posts to, the pack version in force (read — no write, no calculation)
'use strict';
/**
 * lib/pay-settings.js — PPL-59: GET /api/people/pay-settings (owner only). Facts, not a second store: the flag is policy_flags.pay_run_owner_approves (lib/policy-payroll.js, changed only through PATCH /api/entities/policy),
 * the accounts are the shop's chart rows with the pack's payroll roles (null on a pack that has none: not applicable), the pack version is books_setting.pack_version (lib/books settingOf).
 * OWNER     cb-people
 * RISK      money
 * FLOW      withEntity → chart (books-store accounts) + settingOf + policy.get → { pay_run_owner_approves, accounts, pack_version }
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * CALLED BY routes/people.js GET /pay-settings
 */
const ROLES = ['wages_payable', 'super_payable', 'payg_withholding_payable'];

/** the account code of each payroll role on the chart, or null when the chart has none */
function accountsOf(chart) {
  const out = {};
  ROLES.forEach((role) => {
    const account = chart.find((item) => item.role === role);
    out[role] = account ? String(account.code) : null;
  });
  return out;
}

/** the owner's view of the payroll wiring: { pay_run_owner_approves: 'off'|'on', accounts, pack_version } */
async function read(entity) {
  const { withEntity } = require('../db');
  const policy = require('./policy');
  const flags = await policy.get(entity);
  const { chart, setting } = await withEntity(entity, async (handle) => ({
    chart: await require('./books-store').accounts(handle, entity),
    setting: await require('./books').settingOf(handle, entity)
  }));
  return { pay_run_owner_approves: (flags && flags.pay_run_owner_approves) || 'off', accounts: accountsOf(chart || []), pack_version: (setting && setting.pack_version) || null };
}

module.exports = { read, accountsOf, ROLES };
