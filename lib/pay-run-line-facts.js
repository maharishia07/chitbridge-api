'use strict';
/**
 * lib/pay-run-line-facts.js — what a calculated pay run keeps beside each person's figures: the pay day, the rate, the hours and the named earnings (people; payroll build S06a, 23 Dec 2026; b965).
 * OWNER     cb-people
 * RISK      money, privacy
 * OWNS      factsOf(body) → the run's pay_facts checked, or a refusal in words · arraysFor(event, lines) → the nine column arrays aligned to the engine's lines (null where a person has none) or null when the run names no facts · useWide(entity, event) → are the widened columns written for this run · WIDE_SQL the one widened insert
 * CALLED BY lib/pay-run-staff.js (staffRun forwards factsOf; store picks the widened insert) · lib/pay-run-post.js (builds pay_facts from the worked lines)
 * FLOW      worked line (rate, hours, minutes, earnings) ──▶ pay_facts on the event ──▶ staffRun factsOf ──▶ store: suite on AND b965 run AND the event names facts ──▶ WIDE_SQL, else the circle's own insert (cb-critic C2: flag off = exactly today's statements)
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NOTHING IS WORKED OUT HERE: every figure was worked out by lib/pay-calc.js and is only carried. An imported or totals-only run names no facts and its nine columns stay NULL.
 * ⭐ ONE INSERT, BECAUSE THE TABLE IS INSERT-ONLY: pay_run_line cannot be updated by the api, so the facts ride in the same statement as the row; the widened statement is chosen only when the switch is on and the columns are there (schema-gated, never a 500 before b965 runs).
 */
const schema = require('./schema');
const payroll = require('./policy-payroll');
const { refuse } = require('./books-period');

const WHOLE = /^\d{1,15}$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const NUMBERS = ['rate_minor', 'hours_hundredths', 'ordinary_minutes', 'overtime_minutes', 'earned_minor', 'overtime_minor', 'sacrifice_minor'];
const KEYS = ['employee_id', 'pay_date', 'rate_currency'].concat(NUMBERS);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFacts = () => refuse('The pay facts of a run are a list of a person and their rate, hours and earnings. Nothing was posted.');

/** one fact row → the row as kept (whole numbers or null, the day, the currency), or a refusal */
function rowOf(fact) {
  const ok = fact && typeof fact === 'object' && Object.keys(fact).every((key) => KEYS.includes(key)) && UUID.test(String(fact.employee_id)) && ISO_DAY.test(String(fact.pay_date)) && (fact.rate_currency == null || /^[A-Z]{3}$/.test(fact.rate_currency)) && NUMBERS.every((key) => fact[key] == null || (Number.isSafeInteger(fact[key]) && WHOLE.test(String(fact[key]))));
  if (!ok) throw notFacts();
  return Object.assign({ employee_id: String(fact.employee_id).toLowerCase(), pay_date: fact.pay_date, rate_currency: fact.rate_currency || null }, ...NUMBERS.map((key) => ({ [key]: fact[key] == null ? null : fact[key] })));
}

/** the run's pay_facts checked → { pay_facts: [...] }, or {} when the body names none */
function factsOf(body) {
  if (body.pay_facts === undefined) return {};
  if (!Array.isArray(body.pay_facts)) throw notFacts();
  return { pay_facts: body.pay_facts.map(rowOf) };
}

const COLUMNS = ['pay_date', 'rate_minor', 'rate_currency', 'hours_hundredths', 'ordinary_minutes', 'overtime_minutes', 'earned_minor', 'overtime_minor', 'sacrifice_minor'];

/** the nine arrays, one entry per engine line (matched by the person's employee id), null where a person has no facts; null when the event names none */
function arraysFor(event, lines) {
  if (!Array.isArray(event.pay_facts)) return null;
  const byPerson = new Map(event.pay_facts.map((fact) => [fact.employee_id, fact]));
  return COLUMNS.map((column) => lines.map((line) => { const fact = byPerson.get(String(line.id)); return fact && fact[column] != null ? fact[column] : null; }));
}

/** are the widened columns written for this run: the shop's payroll_suite on, b965 run, and the event names facts (a read on the shop's flags and the schema, never a statement on the run's handle) */
async function useWide(entity, event) {
  if (!Array.isArray(event.pay_facts)) return false;
  if (!payroll.suiteOn(await require('./policy').get(entity))) return false;
  return schema.hasColumn('pay_run_line', 'pay_date');
}

const WIDE_SQL = `INSERT INTO pay_run_line (entity_id, entry_id, currency, person_key, person_name, employee_id, class, period_from, period_to, retain_until, gross_minor, withheld_minor, super_minor, net_minor, deductions_minor, deduction_items, ${COLUMNS.join(', ')})
     SELECT $1, $2, $13, u.k, u.n, u.i, $3, $4::date, $5::date, ($5::date + interval '7 years')::date, u.g, u.w, u.s, u.t, u.d, u.x::jsonb, u.f1, u.f2, u.f3, u.f4, u.f5, u.f6, u.f7, u.f8, u.f9
       FROM unnest($6::text[], $7::text[], $8::bigint[], $9::bigint[], $10::bigint[], $11::bigint[], $12::uuid[], $14::bigint[], $15::text[], $16::date[], $17::bigint[], $18::text[], $19::int[], $20::int[], $21::int[], $22::bigint[], $23::bigint[], $24::bigint[])
         AS u(k, n, g, w, s, t, i, d, x, f1, f2, f3, f4, f5, f6, f7, f8, f9)`;

module.exports = { factsOf, arraysFor, useWide, WIDE_SQL, COLUMNS };
