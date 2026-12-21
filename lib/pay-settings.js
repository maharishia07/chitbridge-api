'use strict';
/**
 * lib/pay-settings.js — the owner's pay facts (PPL-59): the read-only facts behind the pay-run flag. Nothing here is written; the flag is changed through the one PATCH /api/entities/policy.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      read(entity, identity) → { accounts: [{ role, code, name }], pack_version } · the three roles a pay run posts to
 * CALLED BY routes/entities.js GET /policy (the `pay` key, owner only)
 * FLOW      GET /policy (owner) ──▶ ONE readBatch trip (the ledger accounts of those roles, the books setting) ──▶ shaped here
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const { readBatch } = require('../db');

/** the roles a pay run posts to (lib/posting-pay-run.js linesOf): the wages class it books to by default, the tax withheld and the net still to pay */
const ROLES = ['wages', 'payg_withholding_payable', 'wages_payable'];

/** the owner's pay facts: { accounts: [{ role, code, name }], pack_version }; a shop whose books are not on yet answers no accounts and no pack version, never a refusal. The flag itself is in the policy read's `flags`, read there by payRunApproves. */
async function read(entity, identity) {
  const [accountsRead, settingRead] = await readBatch(entity, identity, [
    { text: 'SELECT role, code, name FROM ledger_account WHERE entity_id = $1 AND role = ANY($2) AND active IS NOT FALSE ORDER BY code', params: [entity, ROLES] },
    { text: 'SELECT pack_version FROM books_setting WHERE entity_id = $1', params: [entity] }
  ]);
  return {
    accounts: accountsRead.rows.map((row) => ({ role: row.role, code: row.code, name: row.name })),
    pack_version: (settingRead.rows[0] && settingRead.rows[0].pack_version) || null
  };
}
/** the policy answer with the owner's `pay` facts added (additive, optional, ONLY when asked with ?with=pay so every other owner read keeps its one trip); a staff seat's answer, or a read that did not ask, is returned as it is and nothing is read */
async function addTo(req, answer) {
  if (!require('./owner').isOwner(req) || (req.query || {}).with !== 'pay') return answer;
  return Object.assign(answer, { pay: await read(require('../middleware/auth').entityOf(req), req.identity.identity_id) });
}
module.exports = { read, addTo, ROLES };
