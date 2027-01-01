// OWNER     cb-people
// RISK      money
// OWNS      superDueOf(handle, entity, ctx) → the dates the super still owed must reach the fund by: what was owed, split over the pay runs behind it, each with the engine's due date
'use strict';
/**
 * lib/super-due.js — PPL-54 B36 "show the super due date" (people, MONEY, books rules not tax rules). Shown beside GET /bs `wages_owed`.
 *
 * NO SECOND CALCULATION. The AMOUNT still owed is the one wages-owed selector's figure (wagesOwedOf, passed in as `owedMinor`); the DATE of each part is the engine's
 * own superDue (lib/reg-au-payg.js:199, the 7th business day after the pay day, SGAA s.6(1)): nothing here counts a business day or a holiday.
 * This file only DATES the balance: it reads the live pay runs that credited Super payable, newest first, and lays the balance over them.
 * ASSUMPTION, said in the answer (`assumes`): payments settle the OLDEST run first, so what is still owed belongs to the NEWEST runs (FIFO). The pay day is the run's journal date.
 * Any part of the balance no pay run explains (a moved-in opening balance, an adjustment) is `undated_minor`, never given a date; a run before the payday-super start (1 Jul 2026,
 * the pack's own `payday_super.from`) gets no date either (the quarterly dates before it have no source text in the pack: `not_built`).
 * The holiday lists are PROVISIONAL (VIC, TAS, ACT, NT unverified): each run carries the engine's `provisional` and `earliest_safe_date` (pay by it and never be late).
 * FLOW      owedMinor + pack.payroll + live pay-run credits to super_payable (ONE query) → newest first → superDue per dated part → { assumes, runs, undated_minor }
 * CALLED BY lib/books-bs-read.js readBalanceSheet
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 */
const { diffMinor, signMinor, addMinor } = require('./books-money-ops');
const payg = require('./reg-au-payg');

const ASSUMES = 'oldest_run_paid_first';
/** the live pay runs (not reversed, not a reversal) with what each credited to Super payable, up to the day shown, newest first */
const RUNS = `SELECT h.entry_id, to_char(h.posting_date, 'YYYY-MM-DD') AS day, l.cr_minor, l.dr_minor
    FROM journal_entry h JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id
    JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = h.entity_id
   WHERE h.entity_id = $1 AND h.event_type = 'pay_run' AND h.reverses_entry_id IS NULL AND h.is_opening IS NOT TRUE AND a.role = 'super_payable' AND h.posting_date <= $2::date
     AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = h.entity_id AND r.reverses_entry_id = h.entry_id)
   ORDER BY h.posting_date DESC, h.entry_id DESC`;

/** the line rows of each pay run added up by the money helper (never a SQL sum): [{ day, super_minor }], newest first */
function runsOf(rows, currency) {
  const byEntry = new Map();
  rows.forEach((row) => {
    const net = diffMinor(row.cr_minor, row.dr_minor, currency), seen = byEntry.get(row.entry_id);
    byEntry.set(row.entry_id, { day: row.day, super_minor: seen ? addMinor(seen.super_minor, net, currency) : net });
  });
  return [...byEntry.values()].filter((run) => signMinor(run.super_minor) === 1);
}

/** the engine's due dates for one pay day, or null before the payday-super start (the quarterly dates before it have no source text in the pack) */
function dueFor(payroll, day) {
  return !payroll.payday_super || day < payroll.payday_super.from ? null : payg.superDue(payroll, { qeDate: day });
}

/** one dated part of the balance: the run's day, the part of the balance that is its, and the engine's dates for that pay day */
function partOf(payroll, run, minor) {
  const due = dueFor(payroll, run.day);
  if (!due) return { pay_day: run.day, amount_minor: minor, due_date: null, not_built: true };
  return { pay_day: run.day, amount_minor: minor, due_date: due.due_date, earliest_safe_date: due.earliest_safe_date, provisional: due.provisional };
}

/** a part of a balance that has no due date (wages): the run's day, its entry and the part that is its */
const plainPart = (run, minor) => ({ pay_day: run.day, entry_id: run.entry_id, amount_minor: minor });

/** lay `owedMinor` over the runs, newest first: [{ part… }] and what no run explains. A run holds what is open on it (`open_minor`: wages, after money naming it) or its super; with no `payroll` the parts carry no due date */
function layBalanceOverRuns(payroll, runs, owedMinor, currency) {
  const parts = [];
  let left = owedMinor;
  for (const run of runs) {
    if (signMinor(left) <= 0) break;
    const holds = run.open_minor === undefined ? run.super_minor : run.open_minor;
    const take = signMinor(diffMinor(holds, left, currency)) < 0 ? holds : left; /* what the run holds, or what is left of the balance if that is smaller */
    if (signMinor(take) <= 0) continue;
    parts.push(payroll ? partOf(payroll, run, take) : plainPart(run, take));
    left = diffMinor(left, take, currency);
  }
  return { parts, undated: left };
}

/** { assumes, runs, undated_minor } for the super still owed; {} (no key) when nothing is owed, the shop's pack holds no pay rows, or the pack has no due-date function */
async function superDueOf(handle, entity, ctx) {
  const payroll = ctx.payroll;
  if (!payroll || !payroll.payday_super || !payroll.payday_super.due_date_function || signMinor(ctx.owedMinor) <= 0) return {};
  const read = await handle.query(RUNS, [entity, ctx.asOf]);
  const runs = runsOf(read.rows, ctx.currency);
  const { parts, undated } = layBalanceOverRuns(payroll, runs, ctx.owedMinor, ctx.currency);
  return { super_due: { assumes: ASSUMES, runs: parts, undated_minor: undated } };
}

module.exports = { superDueOf, layBalanceOverRuns, dueFor, ASSUMES };
