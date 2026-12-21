'use strict';
/**
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * policy-payroll.js — the shop's "owner approves the pay run" switch (PPL-59, 21 Dec 2026), split out of lib/policy.js so that file does not grow (the books and stock rows did the same).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      the FLAGS row pay_run_owner_approves and its CARD row · payRunApproves(flags), the ONE reader of the flag. 'on' = the shop's own Bookkeeper seat PREPARES a pay run and the OWNER accepts it; default off = the Bookkeeper posts it.
 * CALLED BY lib/policy.js (flagsFor(owner) spread into FLAGS, CARD spread into CARD) · lib/books-approval.js heldGate (the one predicate) · routes/people.js GET /pay-settings
 * FLOW      lib/policy.js FLAGS/CARD ──▶ the one PATCH /api/entities/policy (owner only) ──▶ lib/books-approval.heldHere reads it server-side
 * DECISION  coordinator, per critic, 21 Dec 2026 (Athi to confirm): a flag of its own, NOT a scope on books_owner_approves; payroll is personal data and the owner may approve pay without approving every Day book entry.
 * ⚠️ It holds ONLY a pay run (body.kind pay_run). Ordinary events and a payment are decided by books_owner_approves, unchanged. Law is not a switch: the flag changes who presses post, never what the run posts.
 */
const flagsFor = (owner) => ({ pay_run_owner_approves: { type: 'enum', options: ['off', 'on'], def: 'off', ...owner } });

/** the ONE reader: true only for an explicit 'on' in the shop's flags (a missing row = off) */
const payRunApproves = (flags) => !!flags && flags.pay_run_owner_approves === 'on';

const CARD = {
  pay_run_owner_approves: {
    label: 'Pay runs need your OK',
    level: 'entity',
    gov: 'entity',
    labels: { off: 'Bookkeeper posts', on: 'You OK first' },
    help: 'Off — your Bookkeeper posts a pay run. On — a pay run your Bookkeeper saves waits for your OK, and only you can see the names and pay in it. Other entries are not held by this setting.'
  }
};
module.exports = { flagsFor, CARD, payRunApproves };
