'use strict';
/**
 * lib/pay-calc-hours.js — the approved hours a pay-run line names (attendance_weeks) turned into the minutes the calculation reads (people; b961). A read only.
 * OWNER     cb-people
 * RISK      money
 * OWNS      resolve(entity, identity, lines) → { problem } or { lines } (each line with attendance_weeks gets .attendance = { ordinary_minutes, overtime_minutes } summed over its weeks, or .attendance_refusal = { code, reason })
 * CALLED BY lib/pay-calc-run.js (after the door is open and the people are proved the shop's)
 * FLOW      lines ──▶ the (person, Monday) pairs ──▶ ONE read of the live approvals (lib/attendance-store.approvedFor) ──▶ per line: every week approved? hours also typed? → the summed whole minutes or a refusal that stays inside the 200 answer
 * CARD      17-people-employees-hr-and-payroll/attendance-shifts
 * ⭐ NO MONEY HERE: this file adds whole minutes and nothing else; the one rounder is lib/books-money-ops ratioMinor, called once per line by lib/pay-calc.js.
 * ⭐ OVERTIME IS WHAT THE APPROVER TYPED (D5): ordinary minutes = worked minus that typed overtime, no rule decides it.
 * ⭐ KNOWN GAP, NOT SOLVED HERE: nothing stops an approved week being named in two pay runs: the posted-run table (pay_run_line) is another lane's. This stays a read-only preview behind the OFF door; the pay-door register row names it as a blocker, and a paid_in_run link on attendance_week must land with the pay-run work, before the door opens.
 */
const store = require('./attendance-store');
const attendance = require('./attendance');

const NOT_READY = { status: 409, code: 'ATT_UNAVAILABLE', detail: attendance.WORDS.ATT_UNAVAILABLE };
const refusal = (code, reason) => ({ code, reason });

/** one line and the approvals read → the line with its minutes (all weeks approved, whole minutes added) or its refusal */
function withMinutes(line, approved) {
  if (line.hours !== undefined) return { ...line, attendance_refusal: refusal('PAY_CALC_HOURS_CONFLICT', 'Hours were typed and approved weeks were named; send one.') };
  const found = line.attendance_weeks.map((week) => approved.get(line.person_id + '|' + week));
  if (found.some((week) => !week)) return { ...line, attendance_refusal: refusal('PAY_CALC_HOURS_NOT_APPROVED', 'A week named for this person is not approved, so their pay was not worked out.') };
  const worked = attendance.minutesTotal(found.map((week) => week.worked_minutes));
  const overtime = attendance.minutesTotal(found.map((week) => week.overtime_minutes));
  return { ...line, attendance: { ordinary_minutes: worked - overtime, overtime_minutes: overtime } };
}

/** the lines of a run with the approved minutes laid on those that name weeks → { problem } while the tables are not there, else { lines } in the order sent */
async function resolve(entity, identity, lines) {
  const named = lines.filter((line) => line.attendance_weeks);
  if (!named.length) return { lines };
  if (!(await store.ready())) return { problem: NOT_READY };
  const approved = await store.approvedFor(entity, identity, named.flatMap((line) => line.attendance_weeks.map((week) => [line.person_id, week])));
  return { lines: lines.map((line) => (line.attendance_weeks ? withMinutes(line, approved) : line)) };
}

module.exports = { resolve };
