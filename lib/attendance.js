'use strict';
/**
 * lib/attendance.js — hours worked, judged and counted in whole minutes: a shift from a body, the Monday of a week, a clash of two shifts, the approver's typed overtime (people; Fair Work Regulations 2009 reg 3.33(2) hours of a casual or irregular part-time employee, reg 3.34 overtime). Pure: no database, no clock.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      shiftOf(body) → { value } or { refuse } · minutesOfHours(text) the ONE reader of typed hours · weekStartOf(day) · clashOf(live, shift) → a code or null · approvalOf(body) → { value } or { refuse } · whoseOf(mine, sent, gate) · isMonday · CODES words
 * CALLED BY lib/attendance-store.js · routes/people-attendance.js · lib/pay-calc-run.js (weekStartOf, isMonday) · tests/attendance.test.cjs
 * FLOW      body ──▶ shiftOf (times or typed hours, whole minutes) ──▶ clashOf against the day's live shifts ──▶ store ──▶ approvalOf (the approver TYPES overtime) ──▶ one sealed week
 * CARD      17-people-employees-hr-and-payroll/attendance-shifts
 * ⭐ MINUTES ARE WHOLE INTEGERS: "7.5" is 450, "7.25" is 435, "7.333" and "7.33" are refused (a third of a minute is not a record); no float is ever stored or summed.
 * ⭐ OVERTIME IS TYPED, NEVER DERIVED (D5, cb-critic 22 Dec): nothing here decides what counts as overtime; no award, loading or penalty rate exists in this file.
 * ⭐ attendance_day (days SEEN from sign-in) is another thing and stays evidence only: nothing here reads signin_events.
 */
const { UUID } = require('./namedentity');
const DAY_FORMAT = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(?:([01]\d|2[0-3]):([0-5]\d)|(24):(00))$/;
const HOURS = /^(\d{1,2})(?:\.(\d{1,2}))?$/;
const MINUTES_AN_HOUR = 60;
const MINUTES_A_DAY = 1440;
const MINUTES_A_WEEK = 10080;
const MAX_NOTE = 200;
const SHIFT_KEYS = ['person_id', 'work_date', 'start', 'finish', 'break_minutes', 'hours', 'note'];
const APPROVE_KEYS = ['person_id', 'week_start', 'overtime_minutes', 'overtime_note'];

const refuse = (detail, code) => ({ refuse: { status: 400, code: code || 'ATT_INPUT_INVALID', detail } });
const isDay = (text) => typeof text === 'string' && DAY_FORMAT.test(text) && !Number.isNaN(Date.parse(text + 'T00:00:00Z'));
const isWholeMinutes = (value, most) => Number.isSafeInteger(value) && value >= 0 && value <= most;
const noteOf = (text) => (text === undefined || text === null ? null : typeof text === 'string' && text.trim().length <= MAX_NOTE ? text.trim() || null : false);
const strange = (body, allowed) => Object.keys(body).find((key) => !allowed.includes(key));
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** typed hours as whole minutes: a decimal with at most two places that makes a whole number of minutes (7.5, 7.25, 0.1 do; 7.333 and 7.33 do not); null when it is not one */
function minutesOfHours(text) {
  const match = typeof text === 'string' ? HOURS.exec(text.trim()) : null;
  if (!match) return null;
  const part = Number((match[2] || '').padEnd(2, '0')); /* hundredths of an hour; an hour is 60 minutes, so a whole number of minutes needs part x 3 to divide by 5 */
  return (part * 3) % 5 === 0 ? Number(match[1]) * MINUTES_AN_HOUR + (part * 3) / 5 : null;
}

/** "HH:MM" (or "24:00") as minutes after midnight, or null */
function minutesOfTime(text) {
  const match = typeof text === 'string' ? TIME.exec(text) : null;
  return match ? (match[3] ? MINUTES_A_DAY : Number(match[1]) * 60 + Number(match[2])) : null;
}

/** the Monday on or before a day, as text (the week is a record bucket, not the shop's pay period) */
function weekStartOf(day) {
  const sinceMonday = (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7; /* 0 on a Monday */
  return require('./books-engines').addDays(day, -sinceMonday); /* the ONE day arithmetic (T2-NATDEF) */
}
const isMonday = (day) => isDay(day) && weekStartOf(day) === day;

/** the worked span from times: { start_min, finish_min, break_min, minutes } or a sentence */
function spanOf(body) {
  const start = minutesOfTime(body.start), finish = minutesOfTime(body.finish);
  const rest = body.break_minutes === undefined ? 0 : body.break_minutes;
  if (start === null || finish === null || finish <= start) return 'Say the start and the finish like 09:00 and 17:30, the finish after the start, on the same day (a night shift is two entries).';
  if (!isWholeMinutes(rest, MINUTES_A_DAY) || rest >= finish - start) return 'The break is whole minutes, less than the shift.';
  return { start_min: start, finish_min: finish, break_min: rest, minutes: finish - start - rest };
}

/** the worked span from typed hours: { start_min: null, finish_min: null, break_min: 0, minutes } or a sentence */
function hoursSpanOf(body) {
  const minutes = minutesOfHours(body.hours);
  if (body.break_minutes !== undefined) return 'A break goes with start and finish times, not with typed hours.';
  if (minutes === null || minutes < 1 || minutes > MINUTES_A_DAY) return 'Hours are written like 7.5 or 7.25: more than nothing, at most 24, in whole minutes.';
  return { start_min: null, finish_min: null, break_min: 0, minutes };
}

/** a body → { value: { person_id?, work_date, start_min, finish_min, break_min, minutes, note } } or { refuse }; times OR typed hours, never both, never neither */
function shiftOf(body) {
  if (!isObject(body)) return refuse('Send the shift as a list of named values.');
  if (strange(body, SHIFT_KEYS)) return refuse('Something sent is not a thing a shift is recorded from.');
  const note = noteOf(body.note);
  if (!isDay(body.work_date)) return refuse('Say the day, written like 2026-03-15.');
  if (note === false) return refuse('A note is short plain words.');
  const timed = body.start !== undefined || body.finish !== undefined;
  if (timed === (body.hours !== undefined)) return refuse('Give the start and finish times, or the hours worked, not both and not neither.');
  const span = timed ? spanOf(body) : hoursSpanOf(body);
  if (typeof span === 'string') return refuse(span);
  return { value: { person_id: body.person_id, work_date: body.work_date, ...span, note } };
}

/** whole minutes added up (numbers or numeric text): the ONE adder of minutes, so no caller sums them again */
function minutesTotal(list) {
  let count = 0;
  for (const each of list) count += Number(each);
  return count;
}

/** do two timed spans share a minute? */
const overlaps = (one, two) => one.start_min < two.finish_min && two.start_min < one.finish_min;

/** the day's live shifts and a new one → the refusal code ('ATT_SHIFT_OVERLAP', 'ATT_DAY_TOO_LONG') or null; the day's minutes are summed as whole numbers */
function clashOf(live, shift) {
  const timed = shift.start_min !== null;
  if (timed && live.some((other) => other.start_min !== null && overlaps(other, shift))) return 'ATT_SHIFT_OVERLAP';
  const total = minutesTotal(live.map((other) => other.minutes).concat(shift.minutes));
  return total > MINUTES_A_DAY ? 'ATT_DAY_TOO_LONG' : null;
}

/** an approval body → { value: { person_id, week_start, overtime_minutes, overtime_note } } or { refuse }; overtime is typed by the approver, 0 when not sent */
function approvalOf(body) {
  if (!isObject(body)) return refuse('Send the approval as a list of named values.');
  if (strange(body, APPROVE_KEYS)) return refuse('Something sent is not a thing a week is approved from.');
  const overtime = body.overtime_minutes === undefined ? 0 : body.overtime_minutes;
  const note = noteOf(body.overtime_note);
  if (typeof body.person_id !== 'string') return refuse('Say whose week it is.');
  if (!isMonday(body.week_start)) return refuse('A week starts on a Monday, written like 2026-03-16.');
  if (!isWholeMinutes(overtime, MINUTES_A_WEEK)) return refuse('Overtime is whole minutes, nil or more.');
  if (note === false || (overtime > 0 && !note)) return refuse('Overtime needs a short note saying why.');
  return { value: { person_id: body.person_id, week_start: body.week_start, overtime_minutes: overtime, overtime_note: note } };
}

/** whose hours a call is about: `mine` is the signed-in person, `sent` the id the call named (or nothing), `gate` whether the seat is the owner or in-house accountant → { id } or { refuse }; a plain seat may name only itself (ATT_SEAT), a bad id is "not found" */
function whoseOf(mine, sent, gate) {
  const self = String(mine).toLowerCase();
  const id = sent === undefined || sent === null || sent === '' ? self : String(sent).toLowerCase();
  if (!UUID.test(id)) return { refuse: { status: 404, code: 'NOT_FOUND', detail: 'We could not find that person.' } };
  return id === self || gate ? { id } : { refuse: { status: 403, code: 'ATT_SEAT', detail: WORDS.ATT_SEAT } };
}

/** the words of the refusals the attendance routes answer, by code (each code is in docs/error-codes.json) */
const WORDS = {
  ATT_SEAT: 'Only the owner and your own bookkeeper can do that. A person records their own hours.',
  ATT_UNAVAILABLE: 'Hours cannot be recorded yet. They will be available shortly.',
  ATT_SHIFT_OVERLAP: 'That overlaps another shift of the same person on that day.',
  ATT_DAY_TOO_LONG: 'That makes more than 24 hours on one day.',
  ATT_WEEK_APPROVED: 'That week is approved. Ask the owner to reopen it, with a note, before changing it.',
  ATT_WEEK_EMPTY: 'There are no hours in that week to approve.',
  ATT_WEEK_ALREADY: 'That week is already approved.',
  ATT_WEEK_NOT_APPROVED: 'That week is not approved, so there is nothing to reopen.',
  ATT_OVERTIME_OVER: 'Overtime is more than the hours worked in the week.',
  ATT_NOTE_NEEDED: 'Say why, in a few words.',
};

module.exports = { minutesTotal, whoseOf, shiftOf, minutesOfHours, minutesOfTime, weekStartOf, isMonday, isDay, clashOf, approvalOf, WORDS, MINUTES_A_WEEK };
