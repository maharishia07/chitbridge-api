'use strict';
/**
 * lib/pay-calc-run.js — POST /api/people/pay-calc, the whole preview in one place (PPL-61 part 2): the door, the people, the figures. A read only: nothing is written, no counter is taken.
 * OWNER     cb-people
 * RISK      money
 * OWNS      preview(req, entity, identity, refusals) →  (refusals = the route's own { notReady, noPerson } specs, so each code stays raised by the route file)  { problem } to answer with, or { answer: { pay_date, lines, totals } } · work(req, entity, identity, refusals) the same without the answer shape: { problem } or { worked } (S05 Post builds on it, so Post and Preview share every line of the door and the figures)
 * CALLED BY routes/people.js POST /pay-calc · tests/pay-calc-route.test.cjs
 * FLOW      body checked (pure) ──▶ pay tables there? ──▶ the shop's flag ──▶ the pack on the pay date and its register row ──▶ people proved to be this shop's + their pay rows (ONE trip) ──▶ lib/pay-calc calcRun ──▶ one log line a person
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ THE ORDER IS THE PRIVACY: while the door is off (the shop's flag, or the pack's register row still draft) NO person and NO pay row is read; the seat gate ran before this file. A door that is shut answers 409 with its own code, the same for every body that passed the pure check.
 * ⭐ NO SECOND CALCULATION: every figure, every refusal of a line and the totals (per currency) come from lib/pay-calc.js; this file only fetches and passes on. A line the reader refuses stays INSIDE the 200 answer with its code and words; one refused line leaves totals null.
 * ⭐ LOGGED: one line per person worked (lib/pay-details logAccess): the NAMES of the fields sent and, when refused, the refusal code. Never a value, never the pay.
 */
const policy = require('./policy');
const payroll = require('./policy-payroll');
const details = require('./pay-details');
const payStore = require('./pay-details-store');
const calc = require('./pay-calc');
const body = require('./pay-calc-body');
const store = require('./pay-calc-store');
const packPin = require('./books-pack-pin');
const hours = require('./pay-calc-hours');
const { basisOf } = require('./pay-run-basis');
const lastRun = require('./pay-last-run');

const NO_BOOKS = { code: 'PAY_CALC_NO_RULES', reason: 'This shop has not set up its books yet, so the rules for its pay are not known.' };

/** a refusal { code, reason } as the problem spec the route answers: the door is shut, a conflict with how things stand */
const closed = (refusal) => ({ status: 409, code: refusal.code, detail: refusal.reason });

/** the pack of the shop's books on the pay date, or a refusal when the shop has none or this build does not hold the version it reads */
async function packOn(entity, payDate) {
  const setting = await store.settingOf(entity);
  if (!setting) return { refusal: NO_BOOKS };
  try {
    return { pack: packPin.packAt(setting, payDate) };
  } catch (error) {
    if (error && error.code === 'BOOKS_PACK_VERSION_UNKNOWN') return { refusal: { code: 'PAY_CALC_NO_RULES', reason: error.message } };
    throw error;
  }
}

/** may a pay be worked out here, for this pay date? → { problem } while shut, else { pack, flags }. The flag is read FIRST and decides before the pack is looked at. */
async function openFor(entity, payDate) {
  const flags = await policy.get(entity);
  if (!payroll.payCalcOn(flags)) return { problem: closed(calc.doorRefusal(flags, null)) };
  const found = await packOn(entity, payDate);
  const refusal = found.refusal || calc.doorRefusal(flags, found.pack);
  return refusal ? { problem: closed(refusal) } : { pack: found.pack, flags };
}

/** one log line for each person worked: the field names sent and the refusal code of a refused line, never a value */
function logRun(req, sent, lines) {
  lines.forEach((line, at) => details.logAccess(req, line.person_id, 'calc', Object.keys(sent[at]).concat(line.refused ? ['refused:' + line.refused.code] : [])));
}

/** the people of a run worked out, door and all: the body, the tables, the door, the people, the figures → { problem } or { worked: { payDate, extraPayPeriod, lines (as sent), worked ({ lines, totals }), names, payRows } } (nothing written) */
async function work(req, entity, identity, refusals) {
  const checked = body.check(req.body);
  if (checked.refuse) return { problem: checked.refuse };
  if (checked.notFound) return { problem: refusals.noPerson };
  if (!(await payStore.ready()).pay) return { problem: refusals.notReady };
  const { payDate, extraPayPeriod, lines, ids } = checked.value;
  const door = await openFor(entity, payDate);
  if (door.problem) return { problem: door.problem };
  const found = await store.read(entity, identity, ids);
  if (!found.known) return { problem: refusals.noPerson };
  const rules = { payroll: door.pack.payroll, payDate, extra_pay_period: extraPayPeriod, whmRegistered: payroll.whmRegistered(door.flags) };
  const timed = await hours.resolve(entity, identity, lines);
  if (timed.problem) return { problem: timed.problem };
  const worked = calc.calcRun(rules, found.payRows, timed.lines);
  logRun(req, lines, worked.lines);
  return { worked: { payDate, extraPayPeriod, lines, worked, names: found.names, payRows: found.payRows } };
}

/** the whole preview (refusals: the route's not-ready and no-person specs) → { problem } or { answer: { pay_date, lines, totals, basis } }; basis is what Post compares (lib/pay-run-basis.js); a line carries `last` and `change` when the person has an earlier posted line (lib/pay-last-run.js) */
async function preview(req, entity, identity, refusals) {
  const done = await work(req, entity, identity, refusals);
  if (done.problem) return done;
  const { payDate, extraPayPeriod, worked } = done.worked;
  const previous = await lastRun.read(entity, identity, worked.lines.map((line) => line.person_id), payDate); /* the screen's variance: read AFTER the figures, never part of the basis */
  return { answer: { pay_date: payDate, lines: lastRun.decorate(worked.lines, previous, () => calc.CURRENCY), totals: worked.totals, basis: basisOf(payDate, extraPayPeriod, worked.lines) } };
}

module.exports = { preview, work };
