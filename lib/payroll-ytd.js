'use strict';
/**
 * lib/payroll-ytd.js — per-person pay for the pack's income year to a day, from the people lines of posted pay runs (people; payroll build S06b, 23 Dec 2026).
 * OWNER     cb-people
 * RISK      money, privacy
 * OWNS      incomeYearOf(asAt, pack) → { label, start, end } on the PACK's income year · read(req, entity, identity, asAt) → { problem } or { answer: { available, year, people, totals } } · SQL the one statement (linesSql: the same, by pay day, for the calendar) · personOf · totalsOf
 * CALLED BY routes/people.js GET /payroll/ytd · lib/payroll-calendar.js
 * FLOW      as_at + the shop's pack on that day ──▶ the pack's income year (AU: 1 July to 30 June, never the shop's own financial year) ──▶ ONE statement over pay_run_line joined to its journal entry (posting date from the year start to the day asked, run not reversed) ──▶ per person ──▶ per-currency totals by the books' one adder
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ NOT W1/W2 (cb-critic C1, cb-accounting): shop and period W1/W2 stay with the books reader (lib/books-pay-run.js through the pack's bas()). This file holds only what nobody else reads: the people lines. A totals-only Pay run and a moved-in payroll journal have NO people lines, so they are not here, by design; the screen says "pay runs worked out or imported here with a line for each person", never "W1".
 * ⭐ NOTHING IS WORKED OUT: every figure is a sum of minor-unit figures the lines already hold, added in SQL (bigint) and by lib/books-money-ops totalsByCurrency; no rate, no rounding.
 * ⭐ POSTING DATE CUTS THE YEAR (cb-accounting): the pay day is the posting date of a calculated run; an imported run is cut by its own posting date. A reversed run is left out (the same not-reversed join the overlap check uses), and the reversal carries no lines.
 * ⭐ KEYED BY THE EMPLOYEE ID, else the line's own person key: two people with one name stay apart. Reads are logged by field names (lib/pay-details logAccess), the seat is payDetailsGate (the route).
 */
const { readBatch } = require('../db');
const schema = require('./schema');
const details = require('./pay-details');
const MoneyOps = require('./books-money-ops');
const packPin = require('./books-pack-pin');
const store = require('./pay-calc-store');
const engines = require('./books-engines');

const NO_RULES = { status: 409, code: 'PAY_CALC_NO_RULES', detail: 'This shop has not set up its books yet, so its income year is not known.' };

/** the pack's own income year around a day → { label, start, end }: the pack's fiscalYear only, never the shop's override (a January-December shop still gets 1 July for AU) */
function incomeYearOf(asAt, pack) {
  const packs = engines.packs();
  const yearPack = { fiscalYear: pack.fiscalYear };
  const label = packs.fiscalYearOf(asAt, yearPack);
  return Object.assign({ label }, packs.fyRange(label, yearPack));
}

/** the one statement over the people lines; byDay also answers each pay day (the posting date) and period apart (lib/payroll-calendar.js reads it so), with the same lines, joins and sums */
const linesSql = (byDay) => `SELECT ${byDay ? "to_char(h.posting_date, 'YYYY-MM-DD') AS day, to_char(l.period_from, 'YYYY-MM-DD') AS period_from, to_char(l.period_to, 'YYYY-MM-DD') AS period_to, " : ''}COALESCE(l.employee_id::text, l.person_key) AS person, max(l.employee_id::text) AS employee_id, max(l.person_name) AS name, l.currency,
       sum(l.gross_minor)::text AS gross_minor, sum(l.withheld_minor)::text AS withheld_minor, sum(l.super_minor)::text AS super_minor, sum(l.net_minor)::text AS net_minor, count(*)::int AS lines
  FROM pay_run_line l JOIN journal_entry h ON h.entity_id = l.entity_id AND h.entry_id = l.entry_id
 WHERE l.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date
   AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = l.entity_id AND r.reverses_entry_id = l.entry_id)
 GROUP BY ${byDay ? 'h.posting_date, l.period_from, l.period_to, ' : ''}COALESCE(l.employee_id::text, l.person_key), l.currency
 ORDER BY ${byDay ? 'h.posting_date, l.period_from, ' : ''}max(l.person_name), l.currency`;
const SQL = linesSql(false);

const FIGURES = ['gross_minor', 'withheld_minor', 'super_minor', 'net_minor'];
const personOf = (row) => Object.assign({ employee_id: row.employee_id, name: row.name, currency: row.currency, lines: row.lines }, ...FIGURES.map((key) => ({ [key]: Number(row[key]) })));

/** the per-currency totals of the listed people, by the books' one adder → { by_currency: [{ currency, n, gross_minor, ... }] } */
function totalsOf(people) {
  const sums = FIGURES.map((key) => MoneyOps.totalsByCurrency(people, (person) => person[key], (person) => person.currency).by_currency);
  return { by_currency: sums[0].map((bucket, at) => Object.assign({ currency: bucket.currency, n: bucket.n }, ...FIGURES.map((key, i) => ({ [key]: sums[i][at].minor })))) };
}

/** the whole read (the route has checked the seat and the switch): before b935 → available false; no books → 409; else the people of the year */
async function read(req, entity, identity, asAt) {
  if (!(await schema.hasTable('pay_run_line'))) return { answer: { available: false, year: null, people: [], totals: { by_currency: [] } } };
  const setting = await store.settingOf(entity);
  if (!setting) return { problem: NO_RULES };
  const year = incomeYearOf(asAt, packPin.packAt(setting, asAt));
  const [found] = await readBatch(entity, identity, [{ text: SQL, params: [entity, year.start, asAt] }]);
  const people = found.rows.map(personOf);
  people.forEach((person) => details.logAccess(req, person.employee_id, 'ytd', FIGURES));
  return { answer: { available: true, year, people, totals: totalsOf(people) } };
}

module.exports = { read, incomeYearOf, SQL, linesSql, personOf, totalsOf, FIGURES, NO_RULES };
