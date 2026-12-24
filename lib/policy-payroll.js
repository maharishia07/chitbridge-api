'use strict';
/**
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * policy-payroll.js — the shop's "owner approves the pay run" switch (PPL-59, 21 Dec 2026), split out of lib/policy.js so that file does not grow (the books and stock rows did the same).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      the FLAGS rows payroll_suite (S01: suiteOn/suiteRefusal/suiteGate, the dark build's one switch), pay_run_owner_approves and pay_frequency (and their CARD rows) · payRunApproves(flags), the ONE reader of the first · nextPayDate(frequency, lastDay), the ONE place a next pay day is worked out. 'on' = the shop's own Bookkeeper seat PREPARES a pay run and the OWNER accepts it; default off = the Bookkeeper posts it.
 * CALLED BY lib/policy.js (flagsFor(owner) spread into FLAGS, CARD spread into CARD) · lib/books-approval.js heldGate (the one predicate) · lib/pay-settings.js
 * FLOW      lib/policy.js FLAGS/CARD ──▶ the one PATCH /api/entities/policy (owner only) ──▶ lib/books-approval.heldHere reads it server-side
 * DECISION  coordinator, per critic, 21 Dec 2026 (owner to confirm): a flag of its own, NOT a scope on books_owner_approves; payroll is personal data and the owner may approve pay without approving every Day book entry.
 * ⚠️ It holds ONLY a pay run (an event whose kind is pay_run, by every spelling the events door takes and on the batch door: lib/books-action-personal.isPersonal). Ordinary events and a payment are decided by books_owner_approves, unchanged. Law is not a switch: the flag changes who presses post, never what the run posts.
 */
const FREQUENCIES = ['unset', 'weekly', 'fortnightly', 'monthly']; /* 'unset' is the default: no pay frequency is assumed for any country, the owner says it */
const flagsFor = (owner) => ({ pay_run_owner_approves: { type: 'enum', options: ['off', 'on'], def: 'off', ...owner }, pay_frequency: { type: 'enum', options: FREQUENCIES, def: 'unset', ...owner },
  whm_employer_registered: { type: 'enum', options: ['off', 'on'], def: 'off', ...owner }, pay_calc_door: { type: 'enum', options: ['off', 'on'], def: 'off', ...owner },
  payroll_suite: { type: 'enum', options: ['off', 'on'], def: 'off', ...owner } });

/**
 * the NEXT pay day, DERIVED and never stored: the last posted pay run's day plus the shop's pay frequency; null when the frequency is unset or there is no run.
 * weekly +7 days · fortnightly +14 days · monthly +1 month, a month-end staying month-end (lib/books-months addMonths).
 * ⚠️ EXPECTED, not promised: only the last run's date is known, so a 28th paid in February reads as month-end; the date typed on the next run always wins.
 */
function nextPayDate(frequency, lastDay) {
  const engines = require('./books-engines');
  if (!lastDay) return null;
  if (frequency === 'weekly') return engines.addDays(lastDay, 7);
  if (frequency === 'fortnightly') return engines.addDays(lastDay, 14);
  return frequency === 'monthly' ? require('./books-months').addMonths(lastDay, 1) : null;
}

/** the ONE reader: true only for an explicit 'on' in the shop's flags (a missing row = off) */
const payRunApproves = (flags) => !!flags && flags.pay_run_owner_approves === 'on';

/** PPL-61: the ONE reader of the pay calculation switch, true only for an explicit 'on'. One of TWO switches: the pack's register row (data/pay-door-register.json) is the other. No CARD row until that row is live: a Settings switch that does nothing would change a screen. */
const payCalcOn = (flags) => !!flags && flags.pay_calc_door === 'on';

/** PPL-61: the ONE reader of the working holiday maker employer answer (whm_employer_registered), true only for an explicit 'on'; unset = not registered, so a WHM line is refused by the reader */
const whmRegistered = (flags) => !!flags && flags.whm_employer_registered === 'on';

/** S01 (23 Dec 2026): the ONE reader of the payroll suite switch (the dark build of payslips, year to date, leave), true only for an explicit 'on'; a missing row = off. No CARD row until a slice is ready to show. */
const suiteOn = (flags) => !!flags && flags.payroll_suite === 'on';

/** the suite's one refusal while it is off → { code, reason }, or null when on */
const suiteRefusal = (flags) => (suiteOn(flags) ? null : { code: 'PAYROLL_SUITE_OFF', reason: 'Payroll is switched off for this shop. Nothing was read.' });

/**
 * the ONE gate every payroll-suite route carries (mark the route line with the word suiteGate): reads the shop's flags FIRST, before any person or pay row, and answers 409 PAYROLL_SUITE_OFF while off.
 * @param {(req) => string} entityOf  the route file's own entity reader (auth.entityOf)
 */
const suiteGate = (entityOf) => async (req, res, next) => {
  try {
    const refusal = suiteRefusal(await require('./policy').get(entityOf(req)));
    if (!refusal) return next();
    return require('./problem').problem(req, res, { status: 409, code: refusal.code, detail: refusal.reason });
  } catch (err) {
    return next(err);
  }
};

const CARD = {
  pay_run_owner_approves: {
    label: 'Pay runs need your OK',
    level: 'entity',
    gov: 'entity',
    labels: { off: 'Bookkeeper posts', on: 'You OK first' },
    help: 'Off — your Bookkeeper posts a pay run. On — a pay run your Bookkeeper saves waits for your OK, and only you can see the names and pay in it. Other entries are not held by this setting.'
  },
  pay_frequency: {
    label: 'How often you pay',
    level: 'entity',
    gov: 'entity',
    labels: { unset: 'Not set', weekly: 'Weekly', fortnightly: 'Every two weeks', monthly: 'Monthly' },
    help: 'How often you run pay. When this is set, the next pay day is worked out from your last pay run. It is a guide: the date you type on a pay run always wins.'
  },
  whm_employer_registered: {
    label: 'Registered to employ working holiday makers',
    level: 'entity',
    gov: 'entity',
    labels: { off: 'No', on: 'Yes' },
    help: 'Say Yes only if you are registered with the tax office as an employer of working holiday makers. If not, pay for a working holiday maker cannot be worked out here, because the ordinary foreign resident rates would apply.'
  }
};
module.exports = { flagsFor, CARD, payRunApproves, payCalcOn, suiteOn, suiteRefusal, suiteGate, whmRegistered, nextPayDate, FREQUENCIES };
