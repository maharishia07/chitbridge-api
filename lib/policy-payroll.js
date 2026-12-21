/**
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * policy-payroll.js — the shop's payroll setting rows (PPL-59, 21 Dec 2026), split out of lib/policy.js the way policy-books.js is.
 * OWNER     cb-people
 * RISK      money
 * OWNS      the FLAGS row pay_run_owner_approves and its CARD row: 'on' = the shop's own Bookkeeper seat may PREPARE a pay run but the owner presses post (held 202, the books' one queue). Default off = today's behaviour exactly.
 * CALLED BY lib/policy.js (flagsFor(owner) spread into FLAGS, CARD spread into CARD) · lib/books-approval.js approvalOn (reads it server-side, only for a pay_run event)
 * FLOW      lib/policy.js FLAGS/CARD ──▶ the one PATCH /api/entities/policy ──▶ lib/books-approval.approvalOn(entity, 'pay_run') reads it
 * ⚠️ A SEPARATE flag from books_owner_approves on purpose (coordinator per critic 21 Dec; Athi to confirm): payroll is personal data, so the owner may want to approve pay without approving every Day book entry. The pay calendar (frequency, next date) is NOT here: it waits for its own slice, derived from the last posted run, never stored.
 */
/** the FLAGS row; `owner` = policy.js's who-may-change data (the shop's money settings are the owner's) */
const flagsFor = (owner) => ({ pay_run_owner_approves: { type: 'enum', options: ['off', 'on'], def: 'off', ...owner } });

const CARD = {
  pay_run_owner_approves: {
    label: 'Owner approves pay runs',
    level: 'entity',
    gov: 'entity',
    labels: { off: 'Your bookkeeper posts pay runs', on: 'You approve every pay run' },
    help: 'On: when your bookkeeper enters a pay run it waits for you to accept it; nothing is posted until you do. Off: your bookkeeper posts pay runs directly. Other entries follow the setting for entries.'
  }
};

module.exports = { flagsFor, CARD };
