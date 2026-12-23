'use strict';
/**
 * lib/attendance-paid.js — an approved attendance week is paid in ONE posted pay run (people; payroll build S02, b964). The writer of attendance_week_paid.
 * OWNER     cb-people
 * RISK      money, privacy
 * OWNS      link(handle, entity, entryId, event) — name each approved week of a posted run in the run's own transaction; a week already named by a run that was not reversed refuses the whole run (409 ATTENDANCE_WEEK_PAID)
 * CALLED BY lib/pay-run-staff.js store (inside the circle's posting transaction, after the run's lines)
 * FLOW      event.attendance_weeks ──▶ (none: return, no statement at all) ──▶ shop flag payroll_suite on? ──▶ b964 there? ──▶ advisory lock ──▶ the live weeks ──▶ not already paid by a run still standing ──▶ insert the links
 * CARD      17-people-employees-hr-and-payroll/attendance-shifts
 * ⭐ C2 (cb-critic, 23 Dec 2026): store() runs for EVERY Pay run, flag or no flag. This file adds NO statement to that transaction unless the event names weeks AND the suite is on AND the table is there; a run that names no week (every run the circle posts today) is untouched.
 * ⭐ A REVERSED RUN FREES ITS WEEKS: the check joins journal_entry.reverses_entry_id, the same not-reversed join pay-run-staff uses for its overlap check. No hook in the circle's reversal path.
 * ⭐ The weeks come from the server only (lib/pay-calc-run.js, S05): the circle's events door refuses the key attendance_weeks (books-contract EVENT_BODY), so a client cannot name a week by hand.
 */
const schema = require('./schema');
const payroll = require('./policy-payroll');

const MAX_WEEKS = 400; /* a run of 200 people for two weeks; more is a typing slip */
const refuse = (words, code) => Object.assign(new Error(words), { code: code || 'ATTENDANCE_WEEK_PAID', status: 409 });

/** the pairs the event names → [{ person_id, week_start }], or [] (the shape the pay preview already reads: lines[].attendance_weeks are Mondays per person) */
function pairsOf(event) {
  const named = Array.isArray(event.attendance_weeks) ? event.attendance_weeks : [];
  const seen = new Set();
  return named.filter((pair) => pair && pair.person_id && pair.week_start && !seen.has(pair.person_id + '|' + pair.week_start) && seen.add(pair.person_id + '|' + pair.week_start)).slice(0, MAX_WEEKS);
}

/** is the suite on for this shop and the table there? A read on the shop's flags (its own connection), never a statement on the run's handle. */
async function ready(entity) {
  if (!payroll.suiteOn(await require('./policy').get(entity))) return false;
  return !!(await schema.hasTable('attendance_week_paid'));
}

/** the week names of the pairs already paid by a run that still stands, then the live approvals (ONE trip each) */
async function alreadyPaid(handle, entity, entryId, pairs) {
  const found = await handle.query(
    `SELECT w.week_start::text AS week_start
       FROM attendance_week w JOIN attendance_week_paid p ON p.entity_id = w.entity_id AND p.week_id = w.id
      WHERE w.entity_id = $1 AND p.entry_id <> $2 AND w.reversed_at IS NULL
        AND (w.person_id::text || '|' || w.week_start::text) = ANY($3::text[])
        AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = p.entity_id AND r.reverses_entry_id = p.entry_id)
      ORDER BY w.week_start LIMIT 1`,
    [entity, entryId, pairs.map((pair) => pair.person_id + '|' + pair.week_start)]
  );
  return found.rows[0] ? found.rows[0].week_start : null;
}

/** write the links of a posted run; a week already in another standing run refuses the whole run (rolled back, nothing posted) */
async function link(handle, entity, entryId, event) {
  const pairs = pairsOf(event);
  if (!pairs.length || !(await ready(entity))) return;
  await handle.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['attendance_week_paid:' + entity]);
  const taken = await alreadyPaid(handle, entity, entryId, pairs);
  if (taken) throw refuse('The week of ' + taken + ' is already on another pay run. Reverse that run first, or leave the week out. Nothing was posted.');
  const wrote = await handle.query(
    `INSERT INTO attendance_week_paid (entity_id, week_id, entry_id, person_id, week_start)
     SELECT w.entity_id, w.id, $2, w.person_id, w.week_start FROM attendance_week w
      WHERE w.entity_id = $1 AND w.reversed_at IS NULL AND (w.person_id::text || '|' || w.week_start::text) = ANY($3::text[])
     ON CONFLICT DO NOTHING`,
    [entity, entryId, pairs.map((pair) => pair.person_id + '|' + pair.week_start)]
  );
  if (wrote.rowCount !== pairs.length) throw refuse('A week named on this pay run is not approved any more. Approve it again, or leave it out. Nothing was posted.', 'ATTENDANCE_WEEK_NOT_APPROVED');
}

module.exports = { link, pairsOf, MAX_WEEKS };
