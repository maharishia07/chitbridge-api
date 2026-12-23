'use strict';
/**
 * lib/pay-run-post.js — POST /api/people/pay-run: the calculated pay run, worked out AGAIN on the server and handed to the ONE pay_run event door (people; payroll build S05, 23 Dec 2026).
 * OWNER     cb-people
 * RISK      money
 * OWNS      build(req, entity, identity, refusals) → { problem } to answer with, or { body } (the pay_run event body, built here from the server's own figures) · eventOf(worked, period, entity) the body itself
 * CALLED BY routes/people.js POST /pay-run (the route then runs heldGate and the one event writer, lib/books-manual.post)
 * FLOW      request (people, hours, pay date, period, basis) ──▶ closed keys ──▶ lib/pay-calc-run.work (the SAME door and figures as the preview) ──▶ basis the person saw = basis now? ──▶ staffRow per person ──▶ the event body with a ref made of the figures
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NO AMOUNT IS EVER TAKEN FROM THE REQUEST: the body is closed (a gross, a line of figures, a tax amount is a refused key, nothing posted); the figures are lib/pay-calc.js calcRun's, converted by staffRow, the posted journal is the engine's pay_run (cb-critic C4, 23 Dec).
 * ⭐ WHAT THE PERSON SAW: Preview answers a basis; Post works the run out again and answers 409 PAY_RUN_CHANGED when it differs (a rate or an approved week changed between the two). Never a figure the person did not see.
 * ⭐ POSTING DATE = PAY DATE (cb-accounting): the event is dated the pay day; no back-dating, a locked month is the writer's own refusal. The entry holds no wage payment, no remittance, no bank line.
 */
const payCalc = require('./pay-calc-run');
const calc = require('./pay-calc');
const details = require('./pay-details');
const { basisOf, refOf } = require('./pay-run-basis');

const CALC_KEYS = ['pay_date', 'extra_pay_period', 'lines'];
const BASIS = /^[0-9a-f]{32}$/;

const invalid = (detail) => ({ problem: { status: 400, code: 'PAY_CALC_INPUT_INVALID', detail } });
const pick = (object, keys) => Object.fromEntries(keys.filter((key) => object[key] !== undefined).map((key) => [key, object[key]]));

/** the three things only Post needs: the pay period (two real days in order) and the basis the person saw → a refusal in words, or null */
function postFault(sent) {
  if (!details.isDay(sent.period_from) || !details.isDay(sent.period_to)) return invalid('Say which pay period this run is for: period_from and period_to, written like 2026-03-15.');
  if (sent.period_from > sent.period_to) return invalid('The pay period ends before it starts.');
  if (typeof sent.basis !== 'string' || !BASIS.test(sent.basis)) return invalid('Work the pay run out first, then post what you were shown (the basis that came with it).');
  return null;
}

/** the (person, Monday) pairs the lines name: the approved weeks the run uses (lib/attendance-paid links each once) */
const weeksOf = (lines) => lines.flatMap((line) => (line.attendance_weeks || []).map((week) => ({ person_id: line.person_id, week_start: week })));

/** the pay_run event body the books' one door reads: the people from staffRow, the pay day as the date, the period, a ref made of the figures */
function eventOf(done, period, entity) {
  const { payDate, lines, worked, names } = done;
  return {
    kind: 'pay_run',
    class: 'wages',
    date: payDate,
    period_from: period.period_from,
    period_to: period.period_to,
    client_ref: refOf(entity, payDate, period, worked.lines),
    narration: 'Pay run, worked out in ChitBridge',
    employees: worked.lines.map((line) => calc.staffRow(line, names.get(line.person_id) || line.person_id)),
    attendance_weeks: weeksOf(lines)
  };
}

/** the whole build step: refusals in words, else the body to post (see the header) */
async function build(req, entity, identity, refusals) {
  const sent = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const fault = postFault(sent);
  if (fault) return fault;
  const inner = Object.create(req);
  inner.body = pick(sent, CALC_KEYS);
  const found = await payCalc.work(inner, entity, identity, refusals);
  if (found.problem) return found;
  const done = found.worked;
  if (!done.worked.totals) return { problem: { status: 409, code: 'PAY_RUN_NOT_WORKED', detail: 'One or more people could not have their pay worked out, so nothing was posted. Work the run out again and fix the lines that say why.' } };
  if (sent.basis !== basisOf(done.payDate, done.extraPayPeriod, done.worked.lines)) return { problem: { status: 409, code: 'PAY_RUN_CHANGED', detail: 'The pay changed since you worked this run out (a rate, an hours week or the people). Nothing was posted. Work the run out again and check the new figures.' } };
  return { body: eventOf(done, { period_from: sent.period_from, period_to: sent.period_to }, entity) };
}

module.exports = { build, eventOf };
