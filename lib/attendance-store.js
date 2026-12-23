'use strict';
/**
 * lib/attendance-store.js — the database side of hours worked: record and cancel a shift, read a person's week, approve and reopen it, and the approved weeks the pay preview reads (people; b961). Every statement runs in the shop's own binding (RLS).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      ready() · weekOf(entity, identity, personId, weekStart) · record(entity, identity, personId, shift, selfOnly) · cancel(entity, identity, shiftId, note, selfId) · approve(entity, identity, value) · reopen(entity, identity, personId, weekStart, note) · approvedFor(entity, identity, pairs)
 * CALLED BY routes/people-attendance.js · lib/pay-calc-run.js (approvedFor)
 * FLOW      route ──▶ ready (schema.hasTables: before b961 a sentence, never a 500) ──▶ one transaction: the person proved to be the shop's, the week's state, the day's live shifts ──▶ one insert or one update of the void columns
 * CARD      17-people-employees-hr-and-payroll/attendance-shifts
 * ⭐ NOTHING IS DELETED OR EDITED: a shift is cancelled and a week reopened (a note each), a correction is a new row (reg 3.44). The grants and a trigger (b961) say the same.
 * ⭐ A WEEK IS SEALED WHILE APPROVED: record and cancel in an approved week answer ATT_WEEK_APPROVED. The week's total is the sum of the live shifts, whole minutes, added once, at approval.
 */
const { withEntity, readBatch } = require('../db');
const schema = require('./schema');
const payStore = require('./pay-details-store');
const attendance = require('./attendance');

const SHIFT = 'id, person_id, work_date::text AS work_date, start_min, finish_min, break_min, minutes, note, recorded_by, recorded_at';
const WEEK = 'id, person_id, week_start::text AS week_start, worked_minutes, overtime_minutes, overtime_note, engagement, ordinary_week_minutes, self_approved, approved_by, approved_at';
const WEEK_END = "($3::date + 6)";
const LIVE_WEEK = 'SELECT ' + WEEK + ' FROM attendance_week WHERE entity_id = $1 AND person_id = $2 AND week_start = $3 AND reversed_at IS NULL';

const fault = (code, status) => ({ refused: { status: status || 409, code, detail: attendance.WORDS[code] } });

/** are the tables there? (b961) */
async function ready() {
  return !!(await schema.hasTables(['attendance_shift', 'attendance_week'])).attendance_shift;
}

/** the person's week: the live shifts and the live approval (or null) */
async function weekOf(entity, identity, personId, weekStart) {
  const [person, shifts, week] = await readBatch(entity, identity, [
    { text: payStore.PERSON, params: [entity, [personId]] },
    { text: 'SELECT ' + SHIFT + ' FROM attendance_shift WHERE entity_id = $1 AND person_id = $2 AND work_date BETWEEN $3 AND ' + WEEK_END + ' AND voided_at IS NULL ORDER BY work_date, start_min NULLS LAST, recorded_at', params: [entity, personId, weekStart] },
    { text: LIVE_WEEK, params: [entity, personId, weekStart] }
  ]);
  return person.rows[0] ? { known: true, shifts: shifts.rows, approved: week.rows[0] || null } : { known: false };
}

/** the same person's live shifts on one day, and whether that day's week is sealed (inside the caller's transaction) */
async function dayState(client, entity, personId, day) {
  const monday = attendance.weekStartOf(day);
  const week = await client.query(LIVE_WEEK, [entity, personId, monday]);
  const live = await client.query('SELECT start_min, finish_min, minutes FROM attendance_shift WHERE entity_id = $1 AND person_id = $2 AND work_date = $3 AND voided_at IS NULL', [entity, personId, day]);
  return { sealed: !!week.rows[0], live: live.rows };
}

/** record one shift → { known: false }, { refused }, or { shift }; the week must not be approved, the day must not overlap or pass 24 hours */
async function record(entity, identity, personId, shift) {
  return withEntity(entity, async (client) => {
    if (!(await client.query(payStore.PERSON, [entity, [personId]])).rows[0]) return { known: false };
    const state = await dayState(client, entity, personId, shift.work_date);
    if (state.sealed) return fault('ATT_WEEK_APPROVED');
    const clash = attendance.clashOf(state.live, shift);
    if (clash) return fault(clash);
    const saved = await client.query(
      'INSERT INTO attendance_shift (entity_id, person_id, work_date, start_min, finish_min, break_min, minutes, note, recorded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ' + SHIFT,
      [entity, personId, shift.work_date, shift.start_min, shift.finish_min, shift.break_min, shift.minutes, shift.note, identity]
    );
    return { shift: saved.rows[0] };
  });
}

/** cancel one shift (a note is kept): selfId is the signed-in person when they may only touch their own, null for the gate seats → { known: false }, { refused } or { cancelled: the shift } */
async function cancel(entity, identity, shiftId, note, selfId) {
  return withEntity(entity, async (client) => {
    const found = await client.query('SELECT ' + SHIFT + ' FROM attendance_shift WHERE entity_id = $1 AND id = $2 AND voided_at IS NULL FOR UPDATE', [entity, shiftId]);
    const row = found.rows[0];
    if (!row || (selfId && row.person_id !== selfId)) return { known: false };
    if ((await dayState(client, entity, row.person_id, row.work_date)).sealed) return fault('ATT_WEEK_APPROVED');
    await client.query('UPDATE attendance_shift SET voided_at = now(), voided_by = $3, void_note = $4 WHERE entity_id = $1 AND id = $2', [entity, shiftId, identity, note]);
    return { cancelled: row };
  });
}

/** the person's engagement and agreed weekly minutes, kept beside the approval (null before b962, or when not set) */
async function factsOf(client, entity, personId) {
  const has = await schema.hasColumns('employee_pay', ['engagement', 'ordinary_week_minutes']);
  if (!has || !has.engagement || !has.ordinary_week_minutes) return { engagement: null, ordinary_week_minutes: null };
  const row = (await client.query('SELECT engagement, ordinary_week_minutes FROM employee_pay WHERE entity_id = $1 AND person_id = $2', [entity, personId])).rows[0];
  return row || { engagement: null, ordinary_week_minutes: null };
}

/** approve a week: the live shifts are summed once (whole minutes), the typed overtime is checked against the total → { known: false }, { refused } or { week } */
async function approve(entity, identity, value) {
  return withEntity(entity, async (client) => {
    if (!(await client.query(payStore.PERSON, [entity, [value.person_id]])).rows[0]) return { known: false };
    if ((await client.query(LIVE_WEEK, [entity, value.person_id, value.week_start])).rows[0]) return fault('ATT_WEEK_ALREADY');
    const total = await client.query('SELECT COALESCE(SUM(minutes), 0)::int AS worked FROM attendance_shift WHERE entity_id = $1 AND person_id = $2 AND work_date BETWEEN $3 AND ' + WEEK_END + ' AND voided_at IS NULL', [entity, value.person_id, value.week_start]);
    const worked = total.rows[0].worked;
    if (!worked) return fault('ATT_WEEK_EMPTY');
    if (value.overtime_minutes > worked) return fault('ATT_OVERTIME_OVER');
    const facts = await factsOf(client, entity, value.person_id);
    const saved = await client.query(
      'INSERT INTO attendance_week (entity_id, person_id, week_start, worked_minutes, overtime_minutes, overtime_note, engagement, ordinary_week_minutes, self_approved, approved_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ' + WEEK,
      [entity, value.person_id, value.week_start, worked, value.overtime_minutes, value.overtime_note, facts.engagement, facts.ordinary_week_minutes, identity === value.person_id, identity]
    );
    return { week: saved.rows[0] };
  });
}

/** reopen an approved week (the note is the reason, kept) → { known: false }, { refused } or { reopened: true } */
async function reopen(entity, identity, personId, weekStart, note) {
  return withEntity(entity, async (client) => {
    if (!(await client.query(payStore.PERSON, [entity, [personId]])).rows[0]) return { known: false };
    const done = await client.query('UPDATE attendance_week SET reversed_at = now(), reversed_by = $4, reverse_note = $5 WHERE entity_id = $1 AND person_id = $2 AND week_start = $3 AND reversed_at IS NULL', [entity, personId, weekStart, identity, note]);
    return done.rowCount ? { reopened: true } : fault('ATT_WEEK_NOT_APPROVED');
  });
}

/** the live approvals of the (person, Monday) pairs of a pay run, in ONE trip → Map('person|monday' → { worked_minutes, overtime_minutes }); a pair with no live approval is simply absent */
async function approvedFor(entity, identity, pairs) {
  if (!pairs.length) return new Map();
  const [found] = await readBatch(entity, identity, [
    { text: 'SELECT person_id, week_start::text AS week_start, worked_minutes, overtime_minutes FROM attendance_week WHERE entity_id = $1 AND reversed_at IS NULL AND (person_id::text || \'|\' || week_start::text) = ANY($2::text[])', params: [entity, pairs.map(([person, week]) => person + '|' + week)] }
  ]);
  return new Map(found.rows.map((row) => [row.person_id + '|' + row.week_start, { worked_minutes: row.worked_minutes, overtime_minutes: row.overtime_minutes }]));
}

module.exports = { ready, weekOf, record, cancel, approve, reopen, approvedFor };
