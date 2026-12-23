'use strict';
/**
 * lib/pay-calc-store.js — the database side of the pay calculation preview (PPL-61 part 2): the shop's books setting (for the pack on the pay date) and the pay rows of the people on a run. Reads only; every statement runs in the shop's own binding (RLS).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      settingOf(entity) the books setting row or null · read(entity, identity, ids) → { known: false } or { known: true, payRows: Map(person_id → pay row), names: Map(person_id → display name; S05 names the run's people) }
 * CALLED BY lib/pay-calc-run.js
 * FLOW      run ──▶ settingOf (ONE trip, after the door's flag said on) ──▶ read (ONE trip, TWO statements: the people proved to be this shop's, their pay rows; no per-person query)
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ The bank column is never selected: a preview has no use for it. The people are proved to this shop in the same trip that reads their pay, and one that is not proved empties the answer (read says { known: false }; no pay row leaves this file).
 * settingOf reads the row lib/books.js ledgerOnBatch reads (books-store SETTING_SQL): same row, kept here only because that file answers a yes or no (the same read, widened there, is cb-accounting's to take).
 */
const { readBatch } = require('../db');
const booksStore = require('./books-store');
const payStore = require('./pay-details-store');
const details = require('./pay-details');

const PAY_ROWS = 'SELECT p.person_id, p.pay_basis, p.rate_minor, p.rate_currency, p.frequency, p.start_date::text AS start_date, p.pack_json FROM employee_pay p WHERE p.entity_id = $1 AND p.person_id = ANY($2::uuid[])';

/** the shop's books setting row (country, pack version and its dated history), or null when there is none or the books table is not there yet */
async function settingOf(entity) {
  try {
    const [found] = await readBatch(entity, null, [{ text: booksStore.SETTING_SQL, params: [entity] }]);
    return (found && found.rows[0]) || null;
  } catch (error) {
    if (error && error.code === '42P01') return null; /* b272 not run: the shop has no books setting, said in words by the caller */
    throw error;
  }
}

/** the people of a run (uuids, none twice) → { known: false } when any is not this shop's person; else their pay rows by person id, the rate as a whole number (a person with no row is simply absent from the map) */
async function read(entity, identity, ids) {
  const [proved, pay] = await readBatch(entity, identity, [
    { text: payStore.PERSON, params: [entity, ids] },
    { text: PAY_ROWS, params: [entity, ids] }
  ]);
  if (proved.rows.length !== ids.length) return { known: false };
  return { known: true, payRows: new Map(pay.rows.map((row) => [row.person_id, { ...row, rate_minor: details.rateOf(row.rate_minor) }])), names: new Map(proved.rows.map((row) => [row.identity_id, row.display_name])) };
}

module.exports = { settingOf, read };
