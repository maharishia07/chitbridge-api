'use strict';
/**
 * lib/pay-facts-store.js — the employment facts of a person's pay details and the history of every change (people; b962): full/part-time, permanent/temporary/casual, the agreed weekly minutes, the date the fund was chosen. Every statement runs in the shop's binding (inside the caller's transaction or readBatch).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      ready() · readOf(entity, identity, personId) → the facts or {} · plan(client, entity, personId, value) → { unavailable } | { conflict } | { old, next } before the write · apply(client, ctx, plan, before, after, bankChanged) after the write
 * CALLED BY lib/pay-details-store.js (read and save)
 * FLOW      save ──▶ plan (facts sent while b962 is not run → unavailable; casual + full-time → conflict) ──▶ the pay row upsert ──▶ apply (the facts updated, one history row per changed field, insert-only)
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * ⭐ BEFORE b962 RUNS everything else still works: a body without a fact saves as before and writes no history; a body WITH a fact is refused in words (never a 500).
 */
const { readBatch } = require('../db');
const schema = require('./schema');
const details = require('./pay-details');
const change = require('./pay-change');

const COLUMNS = 'hours_basis, engagement, ordinary_week_minutes, fund_chosen_on::text AS fund_chosen_on';
const SQL_COLUMN = { fund_chosen_on: 'fund_chosen_on' };
const NONE = { hours_basis: null, engagement: null, ordinary_week_minutes: null, fund_chosen_on: null };

/** are the four columns and the history table there? (b962) */
async function ready() {
  const [columns, tables] = await Promise.all([schema.hasColumns('employee_pay', details.FACT_KEYS), schema.hasTables(['employee_pay_change'])]);
  return !!tables.employee_pay_change && details.FACT_KEYS.every((key) => columns[key]);
}

/** the person's facts for the read view: all four keys (null when unset), or {} before b962 */
async function readOf(entity, identity, personId) {
  if (!(await ready())) return {};
  const [found] = await readBatch(entity, identity, [{ text: 'SELECT ' + COLUMNS + ' FROM employee_pay WHERE entity_id = $1 AND person_id = $2', params: [entity, personId] }]);
  return found.rows[0] || { ...NONE };
}

const sentOf = (value) => details.FACT_KEYS.filter((key) => value[key] !== undefined);

/** before the write: what the facts are now and what they would be → { unavailable: true }, { conflict: the refusal }, or { old, next, sent } */
async function plan(client, entity, personId, value) {
  const sent = sentOf(value);
  const isReady = await ready();
  if (sent.length && !isReady) return { unavailable: true };
  if (!isReady) return { old: {}, next: {}, sent, off: true };
  const row = (await client.query('SELECT ' + COLUMNS + ' FROM employee_pay WHERE entity_id = $1 AND person_id = $2', [entity, personId])).rows[0];
  const old = row || { ...NONE };
  const next = { ...old, ...Object.fromEntries(sent.map((key) => [key, value[key]])) };
  const clash = details.factsConflict(next);
  return clash ? { conflict: clash.refuse } : { old, next, sent };
}

/** after the pay row is written: the facts updated, and one history row for every field that changed (note = the optional correction note) → the facts as they now stand ({} before b962) */
async function apply(client, ctx, made, before, after, bankChanged) {
  if (made.off) return {};
  if (made.sent.length) {
    const sets = made.sent.map((key, at) => (SQL_COLUMN[key] || key) + ' = $' + (at + 3));
    await client.query('UPDATE employee_pay SET ' + sets.join(', ') + ' WHERE entity_id = $1 AND person_id = $2', [ctx.entity, ctx.personId].concat(made.sent.map((key) => made.next[key])));
  }
  const rows = change.changesOf({ ...before, ...made.old }, { ...after, ...made.next }, bankChanged);
  if (rows.length) {
    await client.query(
      'INSERT INTO employee_pay_change (entity_id, person_id, field, old_value, new_value, note, changed_by) SELECT $1, $2, t.f, t.o, t.n, $3, $4 FROM unnest($5::text[], $6::text[], $7::text[]) AS t(f, o, n)',
      [ctx.entity, ctx.personId, ctx.note || null, ctx.identity, rows.map((row) => row.field), rows.map((row) => row.old_value), rows.map((row) => row.new_value)]
    );
  }
  return made.next;
}

module.exports = { ready, readOf, plan, apply };
