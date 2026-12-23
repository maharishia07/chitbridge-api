'use strict';
/**
 * lib/pay-calc-body.js — the request body of POST /api/people/pay-calc, checked before anything is read (PPL-61 part 2). Pure: no database, no clock.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      check(body) → { value: { payDate, extraPayPeriod, lines, ids } } or { refuse: { status, code, detail } } or { notFound: true }
 * CALLED BY lib/pay-calc-run.js · tests/pay-calc-route.test.cjs
 * FLOW      body ──▶ closed keys (a TFN-shaped key by its own code) ──▶ pay date ──▶ 1 to 200 lines, each a person and what they worked ──▶ no person twice ──▶ every id a uuid (else the whole request is "not found")
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NEVER ECHOED: a refusal says what kind of thing is wrong, never the key or the value sent (the body holds pay facts and may hold a tax file number).
 * ⭐ ONE 404 FOR THE WHOLE REQUEST: an id that is no uuid answers the same as an id that is not this shop's (the store proves the shop's); no line is answered on its own.
 * attendance_weeks (1 to 6 Mondays) and overtime_rate_minor are the two keys added for approved hours (lib/pay-calc-hours.js reads them); the minutes the calculation uses are never a key a client can send.
 * This file works out nothing: the amounts, the hours text and the facts are judged by lib/pay-calc.js, a line it refuses stays inside a 200 answer.
 */
const { UUID } = require('./namedentity');
const details = require('./pay-details');
const attendance = require('./attendance');

const MAX_LINES = 200; /* one run of people; more is a mistake, not a pay run */
const TOP_KEYS = ['pay_date', 'extra_pay_period', 'lines'];
const LINE_KEYS = ['person_id', 'hours', 'overtime_minor', 'sacrifice_minor', 'paid_before_minor', 'attendance_weeks', 'overtime_rate_minor'];
const MAX_WEEKS = 6; /* a pay period of at most a month: more is a mistake */

const invalid = (detail) => ({ refuse: { status: 400, code: 'PAY_CALC_INPUT_INVALID', detail } });
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** the first key of an object that is not on the list → a refusal (a TFN-shaped key by its own code, any other without its name), or null */
function keyFault(object, allowed) {
  const strange = Object.keys(object).find((key) => !allowed.includes(key));
  if (strange === undefined) return null;
  return details.isTfnKey(strange) ? { refuse: { status: 400, code: 'PAY_TFN_REFUSED', detail: details.WORDS.tfn } } : invalid('Something sent is not a thing pay is worked out from.');
}

/** the approved weeks a line names: a short list of Mondays, none twice → a refusal, or null when not sent or well formed */
function weeksFault(weeks) {
  if (weeks === undefined) return null;
  const ok = Array.isArray(weeks) && weeks.length >= 1 && weeks.length <= MAX_WEEKS && weeks.every(attendance.isMonday) && new Set(weeks).size === weeks.length;
  return ok ? null : invalid('The approved weeks are a short list of Mondays, written like 2026-03-16, none twice.');
}

/** one line → a refusal, or null when it is an object of known keys that names a person as text */
function lineFault(line) {
  if (!isObject(line)) return invalid('Each line is one person and what they worked.');
  return keyFault(line, LINE_KEYS) || (typeof line.person_id === 'string' ? weeksFault(line.attendance_weeks) : invalid('Each line names a person.'));
}

/** the run-level fields → a refusal, or null (the pay date is required; the 27th-fortnight answer is a yes or no when given) */
function runFault(body) {
  if (!details.isDay(body.pay_date)) return invalid('Say the pay date, written like 2026-03-15.');
  if (body.extra_pay_period !== undefined && typeof body.extra_pay_period !== 'boolean') return invalid('Say yes or no to whether this is an extra pay period.');
  if (!Array.isArray(body.lines) || !body.lines.length) return invalid('Send at least one person to work out.');
  return body.lines.length > MAX_LINES ? invalid('Work out at most ' + MAX_LINES + ' people at a time.') : null;
}

/** a body → { value } (lines with their ids lower-cased, ids in the order sent), { refuse }, or { notFound } for an id that is no uuid */
function check(body) {
  if (!isObject(body)) return invalid('Send the pay run as a list of named values.');
  const fault = keyFault(body, TOP_KEYS) || runFault(body) || body.lines.map(lineFault).find(Boolean);
  if (fault) return fault;
  const ids = body.lines.map((line) => line.person_id.toLowerCase());
  if (new Set(ids).size !== ids.length) return invalid('A person is on the run twice.');
  if (!ids.every((id) => UUID.test(id))) return { notFound: true };
  return { value: { payDate: body.pay_date, extraPayPeriod: body.extra_pay_period, lines: body.lines.map((line, at) => ({ ...line, person_id: ids[at] })), ids } };
}

module.exports = { check, MAX_LINES };
