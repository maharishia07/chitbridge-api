'use strict';
/**
 * routes/people-attendance.js — hours worked: record and cancel a shift, read a week, approve and reopen it (people; b961). Personal data: nothing is stored by a browser or a shared cache.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      POST /api/people/attendance/record · /cancel · /approve · /reopen and GET /week
 * FLOW      auth → schema check (lib/attendance-contract.js) → body checked (lib/attendance.js, pure) → whose: a person acts for themself, the owner and in-house accountant for anyone (lib/pay-details.payDetailsGate, the ONE seat check) → lib/attendance-store.js
 * CARD      17-people-employees-hr-and-payroll/attendance-shifts
 * CALLED BY server.js (mounted at /api/people/attendance, before /api/people)
 * ⭐ A PERSON SEES AND TOUCHES ONLY THEIR OWN: another person's id answers ATT_SEAT 403 for a plain seat; a shift that is not theirs answers like an unknown one (404).
 * ⭐ NOTHING HERE WORKS OUT PAY: approved minutes are read by POST /api/people/pay-calc (attendance_weeks), behind its own door.
 */
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const noStore = require('../middleware/no-store-signed-in');
const { problem } = require('../lib/problem');
const { UUID } = require('../lib/namedentity');
const details = require('../lib/pay-details');
const attendance = require('../lib/attendance');
const store = require('../lib/attendance-store');
const { failed, contract } = require('../lib/attendance-contract');

/* a refusal in words: the status is written here (not passed in) so the register reads which statuses a door can answer */
const badInput = (code, detail) => ({ status: 400, code, detail: detail || attendance.WORDS[code] });
const noSeat = () => ({ status: 403, code: 'ATT_SEAT', detail: attendance.WORDS.ATT_SEAT });
const notReady = () => ({ status: 409, code: 'ATT_UNAVAILABLE', detail: attendance.WORDS.ATT_UNAVAILABLE });
const noOne = () => ({ status: 404, code: 'NOT_FOUND', detail: 'We could not find that person.' });
const noShift = () => ({ status: 404, code: 'NOT_FOUND', detail: 'We could not find that shift.' });
const selfOf = (req) => String(req.identity.identity_id).toLowerCase();
const mayAct = (req) => details.payDetailsGate(req);
const seatFault = (req) => (mayAct(req) ? null : noSeat());
const entityOf = (req) => auth.entityOf(req);
const actorOf = (req) => req.identity.identity_id;
const isShortNote = (note) => typeof note === 'string' && note.trim().length > 0 && note.trim().length <= 200;
const isUuidText = (text) => typeof text === 'string' && UUID.test(text.toLowerCase());

/** whose hours: the id sent (any shop person, for the gate seats only) or the signed-in person → { id } or { problem } */
const whoseOf = (req, sent) => {
  const whose = attendance.whoseOf(selfOf(req), sent, mayAct(req));
  return whose.refuse ? { problem: whose.refuse } : whose;
};

/** a store answer → the problem to send (an unknown person or shift, or its refusal in words), else null */
const trouble = (done, none) => (done.known === false ? none : done.refused || null);

/** a finished piece of work → the success answer (a refusal never comes here: it is sent through problem()) */
const sendDone = (res, done) => res.status(done.status || 200).json(done.body);

/** the checked shift and whose it is, or the refusal → { value, personId } or { problem } */
function shiftFor(req) {
  const checked = attendance.shiftOf(req.body);
  if (checked.refuse) return { problem: checked.refuse };
  const whose = whoseOf(req, checked.value.person_id);
  return whose.problem ? { problem: whose.problem } : { value: checked.value, personId: whose.id };
}

/** record one shift: the body checked, whose it is proved, the tables there → { problem } or 201 { shift } */
async function recordWork(req) {
  const shift = shiftFor(req);
  if (shift.problem) return shift;
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.record(entityOf(req), actorOf(req), shift.personId, shift.value);
  const refusal = trouble(done, noOne());
  return refusal ? { problem: refusal } : { status: 201, body: { shift: done.shift } };
}

/** cancel one shift with a note: a person their own, the gate seats anyone's → { problem } or { cancelled } */
async function cancelWork(req) {
  const sent = req.body || {};
  if (!isUuidText(sent.shift_id)) return { problem: noShift() };
  if (!isShortNote(sent.note)) return { problem: badInput('ATT_NOTE_NEEDED') };
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.cancel(entityOf(req), actorOf(req), sent.shift_id.toLowerCase(), sent.note.trim(), mayAct(req) ? null : selfOf(req));
  const refusal = trouble(done, noShift());
  return refusal ? { problem: refusal } : { body: { cancelled: done.cancelled } };
}

/** a person's week: the live shifts, their whole minutes added, and the approval if there is one → { problem } or the week */
async function weekWork(req) {
  const whose = whoseOf(req, req.query.person_id);
  if (whose.problem) return whose;
  if (!attendance.isDay(req.query.week_start)) return { problem: badInput('ATT_INPUT_INVALID', 'Say the week, written like 2026-03-16.') };
  if (!(await store.ready())) return { body: { available: false, said: attendance.WORDS.ATT_UNAVAILABLE } };
  const monday = attendance.weekStartOf(req.query.week_start);
  const found = await store.weekOf(entityOf(req), actorOf(req), whose.id, monday);
  if (!found.known) return { problem: noOne() };
  const worked = attendance.minutesTotal(found.shifts.map((shift) => shift.minutes));
  return { body: { available: true, person_id: whose.id, week_start: monday, shifts: found.shifts, worked_minutes: worked, approved: found.approved } };
}

/** approve a week (owner and in-house accountant only): the typed overtime is kept → { problem } or 201 { week } */
async function approveWork(req) {
  const seat = seatFault(req);
  if (seat) return { problem: seat };
  const checked = attendance.approvalOf(req.body);
  if (checked.refuse) return { problem: checked.refuse };
  if (!isUuidText(checked.value.person_id)) return { problem: noOne() };
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.approve(entityOf(req), actorOf(req), { ...checked.value, person_id: checked.value.person_id.toLowerCase() });
  const refusal = trouble(done, noOne());
  if (refusal) return { problem: refusal };
  details.logAccess(req, checked.value.person_id, 'attendance-approve', Object.keys(req.body));
  return { status: 201, body: { week: done.week } };
}

/** reopen an approved week with a note (owner and in-house accountant only) → { problem } or { reopened } */
async function reopenWork(req) {
  const seat = seatFault(req);
  if (seat) return { problem: seat };
  const sent = req.body || {};
  if (!isUuidText(sent.person_id)) return { problem: noOne() };
  if (!attendance.isMonday(sent.week_start)) return { problem: badInput('ATT_INPUT_INVALID', 'A week starts on a Monday, written like 2026-03-16.') };
  if (!isShortNote(sent.note)) return { problem: badInput('ATT_NOTE_NEEDED') };
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.reopen(entityOf(req), actorOf(req), sent.person_id.toLowerCase(), sent.week_start, sent.note.trim());
  const refusal = trouble(done, noOne());
  if (refusal) return { problem: refusal };
  details.logAccess(req, sent.person_id, 'attendance-reopen', Object.keys(sent));
  return { body: { reopened: true } };
}

// one handler per door: the work answers { problem } or { status?, body }; a refusal is sent in words, a fault of ours is logged with its request id and answered in words
const record = async (req, res) => { try { const done = await recordWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const cancel = async (req, res) => { try { const done = await cancelWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const week = async (req, res) => { try { const done = await weekWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const approve = async (req, res) => { try { const done = await approveWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const reopen = async (req, res) => { try { const done = await reopenWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };

// @does POST record in -> one day's hours (times or typed hours), checked, saved -> { shift }.
router.post('/record', auth, noStore, ...contract.checked('POST /record'), record);
// @does POST cancel in -> one shift cancelled with a note (kept, never deleted) -> { cancelled }.
router.post('/cancel', auth, noStore, ...contract.checked('POST /cancel'), cancel);
// @does GET week in -> a person's live shifts for the week and its approval -> { available, shifts, approved, worked_minutes }.
router.get('/week', auth, noStore, ...contract.checked('GET /week'), week);
// @does POST approve in -> a person's week sealed with the overtime the approver typed -> { week }.
router.post('/approve', auth, noStore, ...contract.checked('POST /approve'), approve);
// @does POST reopen in -> an approved week opened again, the reason kept -> { reopened }.
router.post('/reopen', auth, noStore, ...contract.checked('POST /reopen'), reopen);

router.openapi = { paths: contract.pathsOf(), schemas: {} }; // S9: the routes (lib/attendance-contract.js)
module.exports = router;
