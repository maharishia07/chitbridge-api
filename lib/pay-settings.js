'use strict';
/**
 * lib/pay-settings.js — the owner's pay settings page (PPL-59): the one flag and the read-only facts behind it. Nothing here is written; the flag is changed through the one PATCH /api/entities/policy.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      read(entity, identity) → { pay_run_owner_approves, accounts: [{ role, code, name }], pack_version } · the three roles a pay run posts to
 * CALLED BY routes/people.js GET /pay-settings (owner only)
 * FLOW      policy.get (the one flag read) beside ONE readBatch trip (the ledger accounts of those roles, the books setting) → shaped here; the flag is read by lib/policy-payroll.payRunApproves, the same reader the gate uses
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const { readBatch } = require('../db');
const { payRunApproves } = require('./policy-payroll');

/** the roles a pay run posts to (lib/posting-pay-run.js linesOf): the wages class it books to by default, the tax withheld and the net still to pay */
const ROLES = ['wages', 'payg_withholding_payable', 'wages_payable'];

/** the shop's pay settings: a shop whose books are not on yet answers no accounts and no pack version, never a refusal */
async function read(entity, identity) {
  const [flags, [accountsRead, settingRead]] = await Promise.all([require('./policy').get(entity), readBatch(entity, identity, [
    { text: 'SELECT role, code, name FROM ledger_account WHERE entity_id = $1 AND role = ANY($2) AND active IS NOT FALSE ORDER BY code', params: [entity, ROLES] },
    { text: 'SELECT pack_version FROM books_setting WHERE entity_id = $1', params: [entity] }
  ])]);
  return {
    pay_run_owner_approves: payRunApproves(flags) ? 'on' : 'off',
    accounts: accountsRead.rows.map((row) => ({ role: row.role, code: row.code, name: row.name })),
    pack_version: (settingRead.rows[0] && settingRead.rows[0].pack_version) || null
  };
}
module.exports = { read, ROLES };
