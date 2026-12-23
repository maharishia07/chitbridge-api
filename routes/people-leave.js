'use strict';
/**
 * routes/people-leave.js — leave: ask, take back, decide, cancel, adjust, and read a balance (people; b968, PAY-SUITE S13a). Personal data: nothing is stored by a browser or a shared cache.
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      GET /api/people/leave · GET and PUT /types · GET /requests · POST /request · /withdraw · /approve · /decline · /cancel · /adjust
 * FLOW      auth → schema check (lib/leave-contract.js) → the switch (suiteOn) → the seat → the body (lib/leave.js, pure) → the tables → lib/leave-store.js
 * CARD      17-people-employees-hr-and-payroll/leave
 * CALLED BY server.js (mounted at /api/people/leave, before /api/people)
 * ⭐ THE SWITCH FIRST: while policy_flags.payroll_suite is off every route answers 409 PAYROLL_SUITE_OFF and nothing about a person is read.
 * ⭐ THE SEAT BEFORE THE PERSON: a seat that may not is told so (403) before any id is looked up, so an answer never says whether a person or request exists.
 * ⭐ A PERSON SEES AND ASKS FOR THEIR OWN ONLY; the owner and in-house accountant read and ask for anyone; every decision is the owner's (lib/leave.js mayDecideLeave), never for themself.
 */
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const noStore = require('../middleware/no-store-signed-in');
const { problem } = require('../lib/problem');
const { UUID } = require('../lib/namedentity');
const pager = require('../lib/page-limit');
const policy = require('../lib/policy');
const { suiteOn } = require('../lib/policy-payroll');
const details = require('../lib/pay-details');
const { whoseOf } = require('../lib/attendance');
const leave = require('../lib/leave');
const store = require('../lib/leave-store');
const { failed, contract } = require('../lib/leave-contract');

const PAGE_DEFAULT = 50,
  PAGE_MAX = 200;
/* a refusal in words: the status is written here (not passed in) so the register reads which statuses a door can answer */
const switchedOff = () => ({ status: 409, code: 'PAYROLL_SUITE_OFF', detail: leave.WORDS.PAYROLL_SUITE_OFF });
const notReady = () => ({ status: 409, code: 'LEAVE_UNAVAILABLE', detail: leave.WORDS.LEAVE_UNAVAILABLE });
const ownerOnly = () => ({ status: 403, code: 'LEAVE_SEAT', detail: leave.WORDS.LEAVE_SEAT });
const readersOnly = () => ({ status: 403, code: 'LEAVE_SEAT', detail: 'Only the owner and your own bookkeeper can see that.' });
const badInput = (detail) => ({ status: 400, code: 'LEAVE_INPUT_INVALID', detail });
const noRequest = () => ({ status: 404, code: 'NOT_FOUND', detail: 'We could not find that request.' });
const noType = () => ({ status: 404, code: 'LEAVE_TYPE_UNKNOWN', detail: leave.WORDS.LEAVE_TYPE_UNKNOWN });
/** the person is not one of the shop's people; the owner is the shop itself, so asking about themself is told why */
const noOne = (req, id) => ({ status: 404, code: 'NOT_FOUND', detail: leave.isSelf(id, actorOf(req)) ? 'You have no staff record here, so there is no leave of your own. Choose a person.' : 'We could not find that person.' });

const entityOf = (req) => auth.entityOf(req);
const actorOf = (req) => req.identity.identity_id;
const seesAll = (req) => details.payDetailsGate(req);
const isOff = async (req) => !suiteOn(await policy.get(entityOf(req)));
const idOf = (text) => (typeof text === 'string' && UUID.test(text.toLowerCase()) ? text.toLowerCase() : null);
const pageOf = (req) => pager.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX);
/** one log line: who, whose, the names of what was sent; never the leave type or a note */
const logged = (req, personId, action, sent) => details.logAccess(req, personId, action, Object.keys(sent || {}), 'leave');
/** a store answer → the problem to send (an unknown person or request, or its refusal in words), else null */
const trouble = (done, none) => (done.known === false ? none : done.refused || null);
/** a finished piece of work → the success answer (a refusal never comes here: it is sent through problem()) */
const sendDone = (res, done) => res.status(done.status || 200).json(done.body);

/** whose leave: the id sent (anyone's for the owner and in-house accountant) or the signed-in person's → { id } or { problem } */
function whose(req, sent) {
  const found = whoseOf(actorOf(req), sent, seesAll(req));
  if (!found.refuse) return found;
  return { problem: found.refuse.status === 403 ? { status: 403, code: 'LEAVE_NOT_YOURS', detail: leave.WORDS.LEAVE_NOT_YOURS } : noOne(req, sent) };
}
/** the request named in the body → { id } or { problem } */
function requestIn(req) {
  const sent = (req.body || {}).request_id;
  if (sent === undefined || sent === null || sent === '') return { problem: badInput('Say which request.') };
  const id = idOf(sent);
  return id ? { id } : { problem: noRequest() };
}

/** the leave types → { problem } or { types } */
async function typesWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  if (!(await store.ready())) return { problem: notReady() };
  return { body: { types: await store.types(entityOf(req), actorOf(req)) } };
}

/** the owner renames, switches or adds a type → { problem } or { type } */
async function saveTypeWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  if (!leave.mayDecideLeave(req)) return { problem: ownerOnly() };
  if (!leave.isTypeKey(req.params.key)) return { problem: noType() };
  const checked = leave.typeChangeOf(req.body);
  if (checked.refuse) return { problem: badInput(checked.refuse.detail) };
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.saveType(entityOf(req), actorOf(req), req.params.key, checked.value);
  return done.refused ? { problem: done.refused } : { body: { type: done.type } };
}

/** a person's balances and requests → { problem } or the page */
async function readWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  const found = whose(req, req.query.person_id);
  if (found.problem) return found;
  if (!(await store.ready())) return { problem: notReady() };
  const seen = await store.leaveOf(entityOf(req), actorOf(req), found.id);
  if (!seen.known) return { problem: noOne(req, found.id) };
  if (!leave.isSelf(found.id, actorOf(req))) logged(req, found.id, 'read');
  return { body: { person_id: found.id, as_of: seen.as_of, may: leave.mayOf(req, found.id), balances: seen.balances, ...pager.pageOut('requests', seen.requests, pageOf(req)) } };
}

/** the requests waiting for a decision (owner and in-house accountant) → { problem } or the page */
async function waitingWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  if (!seesAll(req)) return { problem: readersOnly() };
  if (!(await store.ready())) return { problem: notReady() };
  const page = pager.pageOut('requests', await store.waiting(entityOf(req), actorOf(req)), pageOf(req));
  logged(req, [...new Set(page.requests.map((item) => item.person_id))], 'read-waiting');
  return { body: { may: leave.mayOf(req), ...page } };
}

/** ask for leave → { problem } or 201 { request } */
async function askWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  const checked = leave.requestOf(req.body);
  if (checked.refuse) return { problem: badInput(checked.refuse.detail) };
  const found = whose(req, checked.value.person_id);
  if (found.problem) return found;
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.askLeave(entityOf(req), actorOf(req), { ...checked.value, person_id: found.id });
  const refusal = trouble(done, noOne(req, found.id));
  if (refusal) return { problem: refusal };
  logged(req, found.id, 'request', req.body);
  return { status: 201, body: { request: done.request } };
}

/** take back your own waiting request → { problem } or { request } */
async function withdrawWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  const named = requestIn(req);
  if (named.problem) return named;
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.withdraw(entityOf(req), actorOf(req), named.id);
  const refusal = trouble(done, noRequest());
  if (refusal) return { problem: refusal };
  logged(req, done.request.person_id, 'withdraw', req.body);
  return { body: { request: done.request } };
}

/** the owner's yes → { problem } or { request, balance_minutes, open_jobs } */
async function approveWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  if (!leave.mayDecideLeave(req)) return { problem: ownerOnly() };
  const named = requestIn(req);
  if (named.problem) return named;
  const acceptShort = req.body.accept_short;
  if (acceptShort !== undefined && typeof acceptShort !== 'boolean') return { problem: badInput('Say yes or no to a balance below zero.') };
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.decide(entityOf(req), actorOf(req), named.id, { approve: true, acceptShort });
  const refusal = trouble(done, noRequest());
  if (refusal) return { problem: refusal };
  logged(req, done.request.person_id, 'approve', req.body);
  return { body: { request: done.request, balance_minutes: done.balance_minutes, open_jobs: done.open_jobs } };
}

/** the owner's no, with a reason → { problem } or { request } */
async function declineWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  if (!leave.mayDecideLeave(req)) return { problem: ownerOnly() };
  const named = requestIn(req);
  if (named.problem) return named;
  if (!leave.isNote(req.body.note)) return { problem: badInput('Say why, in a few words.') };
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.decide(entityOf(req), actorOf(req), named.id, { approve: false, note: req.body.note.trim() });
  const refusal = trouble(done, noRequest());
  if (refusal) return { problem: refusal };
  logged(req, done.request.person_id, 'decline', req.body);
  return { body: { request: done.request } };
}

/** approved leave cancelled, the minutes given back → { problem } or { request, balance_minutes } */
async function cancelWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  if (!leave.mayDecideLeave(req)) return { problem: ownerOnly() };
  const named = requestIn(req);
  if (named.problem) return named;
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.cancel(entityOf(req), actorOf(req), named.id);
  const refusal = trouble(done, noRequest());
  if (refusal) return { problem: refusal };
  logged(req, done.request.person_id, 'cancel', req.body);
  return { body: { request: done.request, balance_minutes: done.balance_minutes } };
}

/** an opening balance or a correction, saved once → { problem } or 201 { entry } */
async function adjustWork(req) {
  if (await isOff(req)) return { problem: switchedOff() };
  if (!leave.mayDecideLeave(req)) return { problem: ownerOnly() };
  const checked = leave.adjustmentOf(req.body);
  if (checked.refuse) return { problem: badInput(checked.refuse.detail) };
  const id = idOf(checked.value.person_id);
  if (!id) return { problem: noOne(req, id) };
  if (!(await store.ready())) return { problem: notReady() };
  const done = await store.adjust(entityOf(req), actorOf(req), { ...checked.value, person_id: id });
  const refusal = trouble(done, noOne(req, id));
  if (refusal) return { problem: refusal };
  logged(req, id, 'adjust', req.body);
  return { status: 201, body: { entry: done.entry } };
}

// one handler per door (its own text, so the register reads each door and a sign-off can go stale): a refusal is sent in words, a fault of ours is logged with its request id and answered in words
const types = async (req, res) => { try { const done = await typesWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const saveType = async (req, res) => { try { const done = await saveTypeWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const read = async (req, res) => { try { const done = await readWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const waiting = async (req, res) => { try { const done = await waitingWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const askLeave = async (req, res) => { try { const done = await askWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const withdraw = async (req, res) => { try { const done = await withdrawWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const approve = async (req, res) => { try { const done = await approveWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const decline = async (req, res) => { try { const done = await declineWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const cancel = async (req, res) => { try { const done = await cancelWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };
const adjust = async (req, res) => { try { const done = await adjustWork(req); return done.problem ? problem(req, res, done.problem) : sendDone(res, done); } catch (err) { return problem(req, res, failed(err, req)); } };

// @does GET types in -> the leave types the shop uses -> { types }.
router.get('/types', auth, noStore, ...contract.checked('GET /types'), types);
// @does PUT types/:key in -> the owner renames, switches or adds a leave type -> { type }.
router.put('/types/:key', auth, noStore, ...contract.checked('PUT /types/:key'), saveType);
// @does GET in -> a person's balances in minutes and their requests -> { as_of, balances, requests }.
router.get('/', auth, noStore, ...contract.checked('GET /'), read);
// @does GET requests in -> the requests waiting for a decision -> { requests }.
router.get('/requests', auth, noStore, ...contract.checked('GET /requests'), waiting);
// @does POST request in -> leave asked for, checked, saved as waiting -> { request }.
router.post('/request', auth, noStore, ...contract.checked('POST /request'), askLeave);
// @does POST withdraw in -> your own waiting request taken back -> { request }.
router.post('/withdraw', auth, noStore, ...contract.checked('POST /withdraw'), withdraw);
// @does POST approve in -> the owner's yes; the minutes leave the balance -> { request, balance_minutes, open_jobs }.
router.post('/approve', auth, noStore, ...contract.checked('POST /approve'), approve);
// @does POST decline in -> the owner's no, with a reason -> { request }.
router.post('/decline', auth, noStore, ...contract.checked('POST /decline'), decline);
// @does POST cancel in -> approved leave cancelled, the minutes given back -> { request, balance_minutes }.
router.post('/cancel', auth, noStore, ...contract.checked('POST /cancel'), cancel);
// @does POST adjust in -> an opening balance or a correction saved once -> { entry }.
router.post('/adjust', auth, noStore, ...contract.checked('POST /adjust'), adjust);

router.openapi = { paths: contract.pathsOf(), schemas: {} }; // S9: the routes (lib/leave-contract.js)
module.exports = router;
