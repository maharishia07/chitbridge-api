'use strict';
/**
 * lib/pay-settings.js — the owner's pay facts (PPL-59): the read-only facts behind the pay-run flag. Nothing here is written; the flag is changed through the one PATCH /api/entities/policy.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      read(entity, identity, frequency) → { accounts: [{ role, code, name }], pack_version, next_pay_date? } · the three roles a pay run posts to
 * CALLED BY routes/entities.js GET /policy (the `pay` key, owner only)
 * FLOW      GET /policy (owner) ──▶ ONE readBatch trip (the ledger accounts of those roles, the books setting) ──▶ shaped here
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const { readBatch } = require('../db');

/** the roles a pay run posts to (lib/posting-pay-run.js linesOf): the wages class it books to by default, the tax withheld and the net still to pay */
const ROLES = ['wages', 'payg_withholding_payable', 'wages_payable'];

/** the day of the last posted pay run: an entry of that event type which no reversal has taken back (a held run is not an entry, so it never counts) */
const LAST_RUN = "SELECT to_char(MAX(x.posting_date), 'YYYY-MM-DD') AS last_day FROM journal_entry x WHERE x.entity_id = $1 AND x.event_type = 'pay_run' AND x.reverses_entry_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = x.entity_id AND r.reverses_entry_id = x.entry_id)";

/** the owner's pay facts: { accounts: [{ role, code, name }], pack_version, next_pay_date? }; a shop whose books are not on yet answers no accounts and no pack version, never a refusal. next_pay_date is DERIVED (policy-payroll nextPayDate: the last pay run plus the pay_frequency flag) and left out when the frequency is unset or no run exists. The flags themselves are in the policy read's `flags`. */
async function read(entity, identity, frequency) {
  const [accountsRead, settingRead, lastRunRead] = await readBatch(entity, identity, [
    { text: 'SELECT role, code, name FROM ledger_account WHERE entity_id = $1 AND role = ANY($2) AND active IS NOT FALSE ORDER BY code', params: [entity, ROLES] },
    { text: 'SELECT pack_version FROM books_setting WHERE entity_id = $1', params: [entity] },
    { text: LAST_RUN, params: [entity] }
  ]);
  const next = require('./policy-payroll').nextPayDate(frequency, lastRunRead.rows[0] && lastRunRead.rows[0].last_day);
  return {
    accounts: accountsRead.rows.map((row) => ({ role: row.role, code: row.code, name: row.name })),
    pack_version: (settingRead.rows[0] && settingRead.rows[0].pack_version) || null,
    ...(next ? { next_pay_date: next } : {})
  };
}
/** the policy answer with the owner's `pay` facts added (additive, optional, ONLY when asked with ?with=pay so every other owner read keeps its one trip); a staff seat's answer, or a read that did not ask, is returned as it is and nothing is read */
async function addTo(req, answer) {
  if (!require('./owner').isOwner(req) || (req.query || {}).with !== 'pay') return answer;
  return Object.assign(answer, { pay: await read(require('../middleware/auth').entityOf(req), req.identity.identity_id, answer.flags && answer.flags.pay_frequency) });
}
module.exports = { read, addTo, ROLES };
