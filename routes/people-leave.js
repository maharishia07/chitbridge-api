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
const notYours = () => ({ status: 403, code: 'LEAVE_NOT_YOURS', detail: leave.WORDS.LEAVE_NOT_YOURS });
const badInput = (detail) => ({ status: 400, code: 'LEAVE_INPUT_INVALID', detail });
const noOne = () => ({ status: 404, code: 'NOT_FOUND', detail: 'We could not find that person.' });
/** the owner is the shop itself, not one of its people, so there is no leave of their own to show: said, not a bare "not found" */
const unknownOf = (req, id) => (leave.isSelf(id, actorOf(req)) ? { status: 404, code: 'NOT_FOUND', detail: 'You have no staff record here, so there is no leave of your own. Choose a person.' } : noOne());
const noRequest = () => ({ status: 404, code: 'NOT_FOUND', detail: 'We could not find that request.' });

const entityOf = (req) => auth.entityOf(req);
const actorOf = (req) => req.identity.identity_id;
const seesAll = (req) => details.payDetailsGate(req);
const idOf = (text) => (typeof text === 'string' && UUID.test(text.toLowerCase()) ? text.toLowerCase() : null);
/** one log line: who, whose, the names of what was sent; never the leave type or a note */
const logged = (req, personId, action, sent) => details.logAccess(req, personId, action, Object.keys(sent || {}), 'leave');

/** the order of every route: the switch, then the seat, then the body, then the tables → { problem } or what `work` answers */
async function guarded(req, { seat, check, work }) {
  if (!suiteOn(await policy.get(entityOf(req)))) return { problem: switchedOff() };
  const refusal = seat && seat(req);
  if (refusal) return { problem: refusal };
  const checked = check ? check(req) : {};
  if (checked.problem) return checked;
  if (!(await store.ready())) return { problem: notReady() };
  return work(checked);
}
const decides = (req) => (leave.mayDecideLeave(req) ? null : ownerOnly());
const reads = (req) => (seesAll(req) ? null : ownerOnly());

/** whose leave: the id sent (anyone's for the owner and in-house accountant) or the signed-in person's */
function whose(req, sent) {
  const found = whoseOf(actorOf(req), sent, seesAll(req));
  if (!found.refuse) return found;
  return { problem: found.refuse.status === 403 ? notYours() : noOne() };
}
const requestIdOf = (req) => { const id = idOf((req.body || {}).request_id); return id ? { id } : { problem: noRequest() }; };
/** the store's answer as the route's: an unknown one, its refusal in words, or the body */
const answered = (done, none, body, status) => (done.known === false ? { problem: none } : done.refused ? { problem: done.refused } : { status, body: body(done) });

const typesWork = (req) => guarded(req, { work: async () => ({ body: { types: await store.types(entityOf(req), actorOf(req)) } }) });

const saveTypeWork = (req) => guarded(req, {
  seat: decides,
  check: () => { const checked = leave.typeChangeOf(req.params.key, req.body); return checked.refuse ? { problem: checked.refuse } : checked; },
  work: async ({ value }) => answered(await store.saveType(entityOf(req), actorOf(req), req.params.key, value), noOne(), (done) => ({ type: done.type }))
});

const readWork = (req) => guarded(req, {
  check: () => whose(req, req.query.person_id),
  work: async ({ id }) => {
    const found = await store.leaveOf(entityOf(req), actorOf(req), id);
    if (!found.known) return { problem: unknownOf(req, id) };
    if (!leave.isSelf(id, actorOf(req))) logged(req, id, 'read');
    return { body: { person_id: id, as_of: found.as_of, balances: found.balances, ...pager.pageOut('requests', found.requests, pager.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX)) } };
  }
});

const waitingWork = (req) => guarded(req, {
  seat: reads,
  work: async () => ({ body: pager.pageOut('requests', await store.waiting(entityOf(req), actorOf(req)), pager.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX)) })
});

const askWork = (req) => guarded(req, {
  check: () => {
    const checked = leave.requestOf(req.body);
    if (checked.refuse) return { problem: checked.refuse };
    const found = whose(req, checked.value.person_id);
    return found.problem ? found : { value: { ...checked.value, person_id: found.id } };
  },
  work: async ({ value }) => {
    const done = await store.ask(entityOf(req), actorOf(req), value);
    if (done.request) logged(req, value.person_id, 'request', req.body);
    return answered(done, unknownOf(req, value.person_id), () => ({ request: done.request }), 201);
  }
});

const withdrawWork = (req) => guarded(req, {
  check: requestIdOf,
  work: async ({ id }) => answered(await store.withdraw(entityOf(req), actorOf(req), id), noRequest(), (done) => ({ request: done.request }))
});

/** a decision of the owner on one request: `act` is the store's work, `body` the answer it gives */
const decisionWork = (req, action, check, act, body) => guarded(req, {
  seat: decides,
  check: () => { const found = requestIdOf(req); return found.problem ? found : (check && check(req.body)) || found; },
  work: async ({ id }) => {
    const done = await act(id);
    if (done.request) logged(req, done.request.person_id, action, req.body);
    return answered(done, noRequest(), body);
  }
});
const approveWork = (req) => decisionWork(req, 'approve',
  (sent) => (sent.accept_short === undefined || typeof sent.accept_short === 'boolean' ? null : { problem: badInput('accept_short is yes or no.') }),
  (id) => store.decide(entityOf(req), actorOf(req), id, { approve: true, acceptShort: req.body.accept_short }),
  (done) => ({ request: done.request, balance_minutes: done.balance_minutes, open_jobs: done.open_jobs }));
const declineWork = (req) => decisionWork(req, 'decline',
  (sent) => (leave.isNote(sent.note) ? null : { problem: badInput('Say why, in a few words.') }),
  (id) => store.decide(entityOf(req), actorOf(req), id, { approve: false, note: req.body.note.trim() }),
  (done) => ({ request: done.request }));
const cancelWork = (req) => decisionWork(req, 'cancel', null,
  (id) => store.cancel(entityOf(req), actorOf(req), id),
  (done) => ({ request: done.request, balance_minutes: done.balance_minutes }));

const adjustWork = (req) => guarded(req, {
  seat: decides,
  check: () => {
    const checked = leave.adjustmentOf(req.body);
    if (checked.refuse) return { problem: checked.refuse };
    const id = idOf(checked.value.person_id);
    return id ? { value: { ...checked.value, person_id: id } } : { problem: noOne() };
  },
  work: async ({ value }) => {
    const done = await store.adjust(entityOf(req), actorOf(req), value);
    if (done.entry) logged(req, value.person_id, 'adjust', req.body);
    return answered(done, noOne(), () => ({ entry: done.entry }), 201);
  }
});

// one handler per door: the work answers { problem } or { status?, body }; a refusal is sent in words, a fault of ours is logged with its request id and answered in words
const door = (work) => async (req, res) => { try { const done = await work(req); return done.problem ? problem(req, res, done.problem) : res.status(done.status || 200).json(done.body); } catch (err) { return problem(req, res, failed(err, req)); } };

// @does GET types in -> the leave types the shop uses -> { types }.
router.get('/types', auth, noStore, ...contract.checked('GET /types'), door(typesWork));
// @does PUT types/:key in -> the owner renames, switches or adds a leave type -> { type }.
router.put('/types/:key', auth, noStore, ...contract.checked('PUT /types/:key'), door(saveTypeWork));
// @does GET in -> a person's balances in minutes and their requests -> { as_of, balances, requests }.
router.get('/', auth, noStore, ...contract.checked('GET /'), door(readWork));
// @does GET requests in -> the requests waiting for a decision -> { requests }.
router.get('/requests', auth, noStore, ...contract.checked('GET /requests'), door(waitingWork));
// @does POST request in -> leave asked for, checked, saved as waiting -> { request }.
router.post('/request', auth, noStore, ...contract.checked('POST /request'), door(askWork));
// @does POST withdraw in -> your own waiting request taken back -> { request }.
router.post('/withdraw', auth, noStore, ...contract.checked('POST /withdraw'), door(withdrawWork));
// @does POST approve in -> the owner's yes; the minutes leave the balance -> { request, balance_minutes, open_jobs }.
router.post('/approve', auth, noStore, ...contract.checked('POST /approve'), door(approveWork));
// @does POST decline in -> the owner's no, with a reason -> { request }.
router.post('/decline', auth, noStore, ...contract.checked('POST /decline'), door(declineWork));
// @does POST cancel in -> approved leave cancelled, the minutes given back -> { request, balance_minutes }.
router.post('/cancel', auth, noStore, ...contract.checked('POST /cancel'), door(cancelWork));
// @does POST adjust in -> an opening balance or a correction saved once -> { entry }.
router.post('/adjust', auth, noStore, ...contract.checked('POST /adjust'), door(adjustWork));

router.openapi = { paths: contract.pathsOf(), schemas: {} }; // S9: the routes (lib/leave-contract.js)
module.exports = router;
