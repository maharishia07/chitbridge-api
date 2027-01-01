'use strict';
/**
 * OWNS      GET /api/people: the shop's people for the Employees app, with what this login may do to each.
 * routes/people.js — P1: GET /api/people, the shop's people for the Employees app. ONE read, ONE trip.
 *
 * The five actions (add · what they can do · reset code · switch off/on · cover) are NOT wrapped: routes/actors.js already
 * has them — POST /, PATCH /:id, DELETE /:id/pin, PUT /:id/status, PUT /:id/delegate — and the screen calls those. This route
 * only answers "who, and what may THIS login do to each" (lib/people.js), so a refused action is greyed WITH its sentence.
 * A person can read the list (colleagues); every action is then refused with the owner-only sentence. The actions still
 * refuse on their own — this is never the check, only the early word.
 * R112: each person also carries code_given (who gave their last first code, and when), one join on the code_issued trail row.
 * FLOW   auth → schema check (lib/people-contract.js) → readBatch (one trip, the shop's scope) → lib/people.view → JSON
 * CARD 17-people-employees-hr-and-payroll/people-list-with-may-why
 * CALLED BY server.js (mounted at /api/people)
 */
const express = require('express');
const pager = require('../lib/page-limit'); /* LIM2: the ONE pager — asked = a page (server max), not asked = every row, as before */
const PAGE_DEFAULT = 50,
  PAGE_MAX = 200; /* one page of this file's lists */
const router = express.Router();
const auth = require('../middleware/auth');
const { readBatch } = require('../db'); /* R112: access_events is under RLS, so the list is read in the shop's own scope — still ONE trip */
const { isOwner } = require('../lib/owner');
const people = require('../lib/people');
const { problem } = require('../lib/problem'); // API-STANDARD S1: the one error writer; its old body is frozen in docs/contracts/api-legacy.json
const { failed, contract } = require('../lib/people-contract'); // the contract (the route's operation) and the words of a fault

/** W6: one small read says whether this shop is a practice, so the Add-a-person picker speaks its words (Bookkeeper · Reviewer); no list is read */
const isPractice = async (entity_id, identity_id) => (await people.practiceOf(entity_id, identity_id)) === true;

/** the shop's human people (one statement, one trip) and the owner's handle, in the shop's own binding */
async function readPeople(entity_id, identity_id) {
  const [peopleRead] = await readBatch(entity_id, identity_id, [
    {
      text: `SELECT i.identity_id, i.display_name, i.actor_key, i.user_id, i.actor_role, i.phone, i.hat, i.break_status,
            i.can_see_costs, i.current_task_count, i.last_active_at, i.delegate_actor_id,
            i.parent_entity_id::text AS parent_entity_id, (i.access_level::text) AS access_level, ((i.whole_entity::text)::boolean) AS whole_entity, NOT ${require('../lib/owner').BRANCH_UNDER_SQL('e.bridge_id')} AS no_branch,
            i.email, (i.email IS NOT NULL AND i.email <> '') AS has_email,
            e.user_id AS entity_handle, e.country AS entity_country, ${people.firmSql('e')} AS entity_firm,
            ci.at AS code_at, ci.by_name AS code_by, ci.channel AS code_channel
       FROM identities e
       LEFT JOIN identities i ON i.parent_entity_id = e.identity_id AND ${people.peopleSql('i')}
       LEFT JOIN LATERAL (
            SELECT ev.at, ev.after_value->>'channel' AS channel, g.display_name AS by_name
              FROM access_events ev LEFT JOIN identities g ON g.identity_id = ev.changed_by
             WHERE ev.subject_identity_id = i.identity_id AND ev.action = 'code_issued'
             ORDER BY ev.at DESC LIMIT 1) ci ON true
      WHERE e.identity_id = $1
      ORDER BY (i.break_status = 'deactivated'), i.display_name`,
      params: [entity_id]
    }
  ]);
  return peopleRead;
}

/** the people list of the shop, one page of it, with what this login may do to each */
async function listView(req, entity_id) {
  const peopleRead = await readPeople(entity_id, req.identity.identity_id);
  const first = peopleRead.rows[0] || {};
  const view = people.view(
    peopleRead.rows.filter((row) => row.identity_id),
    { owner: isOwner(req), country: first.entity_country, firm: !!first.entity_firm }
  );
  return Object.assign(view, pager.pageOut('people', view.people, pager.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX)));
}

// @does Optionally for=add in -> we read the shop's people, not removed, with their access levels, or the add-a-person view -> the list.
router.get('/', auth, ...contract.checked('GET /'), async (req, res) => {
  try {
    /* ?for=add — the Add-a-person form only needs may/why + the picker: no list is read (no query past auth) */
    const entity_id = auth.entityOf(req);
    if (req.query.for === 'add') return res.json(people.addView({ owner: isOwner(req), firm: await isPractice(entity_id, req.identity.identity_id) }));
    /* one statement: the shop's human people (not removed) and the owner's handle for the user-id fallback.
       access_level / whole_entity are b173 columns — the row is read with `to_jsonb` so a shop that has not had it yet
       still answers (the level then comes from the old hat, lib/access.js). */
    /* CX6 (E1): the shop row is the left side, so its country comes back even with no people yet (one row, identity_id null) */
    res.json(await listView(req, entity_id));
  } catch (err) {
    problem(req, res, failed(err, req)); /* the real error is logged with the request id (safeErr, inside failed) */
  }
});

/* ===== PPL-51: pay details and pay items. The owner and the in-house accountant only (lib/pay-details payDetailsGate); every read and write is logged by field name. ===== */
const details = require('../lib/pay-details');
const payStore = require('../lib/pay-details-store');
const payItems = require('../lib/pay-items');
const payCalc = require('../lib/pay-calc-run'); const { declaresStatuses } = require('../lib/contract-kit'); /* the 404 and 409 the pay-calc library answers (its door, its people), named for the register */
const noStore = require('../middleware/no-store-signed-in'); /* the pay of a person is never kept by a browser or a shared cache (the one header setter, GOR-09) */
const { uuidParam } = require('../lib/problem');
const SEAT = { status: 403, code: 'PAY_DETAILS_SEAT', detail: details.WORDS.seat };
const NOT_READY = { status: 409, code: 'PAY_DETAILS_UNAVAILABLE', detail: details.WORDS.none };
const NO_PERSON = { status: 404, code: 'NOT_FOUND', detail: 'We could not find that person.' };
const seatGate = (req, res, next) => (details.payDetailsGate(req) ? next() : problem(req, res, SEAT));
router.param('id', uuidParam(() => NO_PERSON));
/** how each person is paid, for the pay run sheet: one log line for each person read, as for their pay details */
async function basisRead(req) {
  const basis = await payStore.bases(auth.entityOf(req), req.identity.identity_id);
  Object.keys(basis).forEach((id) => details.logAccess(req, id, 'read', ['pay_basis']));
  return basis;
}

// @does GET pay-items in -> the pack's pay items with what the shop changed (?with=basis: also how each person is paid, each one logged) -> { items, basis? }.
router.get('/pay-items', auth, seatGate, ...contract.checked('GET /pay-items'), async (req, res) => {
  try {
    const ready = await payStore.ready();
    const answer = { items: await payStore.items(auth.entityOf(req), req.identity.identity_id, ready.items) };
    if (req.query.with === 'basis' && ready.pay) answer.basis = await basisRead(req);
    res.json(answer);
  } catch (err) {
    problem(req, res, failed(err, req));
  }
});

// @does PUT pay-items/:key in -> one item switched on or off or renamed -> { item }.
router.put('/pay-items/:key', auth, seatGate, ...contract.checked('PUT /pay-items/:key'), async (req, res) => {
  try {
    if (!payItems.defaultOf(req.params.key)) return problem(req, res, { ...NO_PERSON, detail: 'We could not find that pay item.' });
    const change = payItems.overrideOf(req.body);
    if (change.refuse) return problem(req, res, { status: 400, code: 'PAY_DETAILS_INVALID', detail: change.refuse });
    if (!(await payStore.ready()).items) return problem(req, res, NOT_READY);
    res.json({ item: await payStore.saveItem(auth.entityOf(req), req.identity.identity_id, req.params.key, change) });
  } catch (err) {
    problem(req, res, failed(err, req));
  }
});

// @does GET :id/pay in -> a person's pay details, bank as its last four, the read logged -> { available, pay }.
router.get('/:id/pay', auth, seatGate, ...contract.checked('GET /:id/pay'), async (req, res) => {
  try {
    if (!(await payStore.ready()).pay) return res.json({ available: false, said: details.WORDS.none });
    const found = await payStore.read(auth.entityOf(req), req.identity.identity_id, req.params.id);
    if (!found.known) return problem(req, res, NO_PERSON);
    details.logAccess(req, req.params.id, 'read', []);
    res.json({ available: true, pay: found.row ? details.shape(found.row) : null });
  } catch (err) {
    problem(req, res, failed(err, req));
  }
});

/** one pay-details write → { problem } to answer with, or { pay } on success (the person proved, the body checked, the row sealed and saved, the write logged) */
async function writePay(req) {
  if (!(await payStore.ready()).pay) return { problem: NOT_READY };
  const entity = auth.entityOf(req);
  const found = await payStore.read(entity, req.identity.identity_id, req.params.id);
  if (!found.known) return { problem: NO_PERSON };
  const checked = details.check(req.body, found.country);
  if (checked.refuse) return { problem: { status: 400, ...checked.refuse } };
  const out = await payStore.save(entity, req.identity.identity_id, req.params.id, checked.value);
  if (!out.known) return { problem: NO_PERSON };
  if (out.currencyChange) return { problem: { status: 409, code: 'PAY_DETAILS_INVALID', detail: 'This rate is in ' + out.currencyChange + '. A rate is never converted to another currency; ask for support to restate it.' } };
  if (out.unavailable) return { problem: NOT_READY };
  if (out.conflict) return { problem: { status: 400, ...out.conflict } };
  if (out.incomplete) return { problem: { status: 400, code: 'PAY_DETAILS_INVALID', detail: 'A first save needs the pay basis, the rate, the frequency and the start date.' } };
  details.logAccess(req, req.params.id, 'write', Object.keys(req.body || {}));
  return { pay: out.saved };
}

// @does PUT :id/pay in -> a person's pay details checked (no tax file number), the bank sealed, saved, the write logged -> { pay }.
router.put('/:id/pay', auth, seatGate, ...contract.checked('PUT /:id/pay'), async (req, res) => {
  try {
    const done = await writePay(req);
    return done.problem ? problem(req, res, done.problem) : res.json({ pay: done.pay });
  } catch (err) {
    problem(req, res, err && err.code === 'VAULT_ENC_UNCONFIGURED' ? NOT_READY : failed(err, req));
  }
});

// @does POST pay-calc in -> a pay run's people, what they worked and the pay date -> each person's gross, tax withheld, super and net worked out (nothing saved, each person logged by field names) -> { pay_date, lines, totals }.
router.post('/pay-calc', auth, seatGate, noStore, declaresStatuses([404, 409]), ...contract.checked('POST /pay-calc'), async (req, res) => {
  try {
    const done = await payCalc.preview(req, auth.entityOf(req), req.identity.identity_id, { notReady: NOT_READY, noPerson: NO_PERSON });
    return done.problem ? problem(req, res, done.problem) : res.json({ pay_date: done.answer.pay_date, lines: done.answer.lines, totals: done.answer.totals, basis: done.answer.basis });
  } catch (err) {
    problem(req, res, failed(err, req));
  }
});

/* S05: the calculated run posted. The books' own gates are borrowed lazily (routes/books.js gates), never copied: the ledger must be on, the seat is payDetailsGate (above), the approval hold is books-approval's heldGate. */
const booksGate = (name) => (req, res, next) => require('./books').gates[name](req, res, next);
const payRunPost = require('../lib/pay-run-post');
const { suiteGate } = require('../lib/policy-payroll');
const buildPayRun = async (req, res, next) => {
  try {
    const built = await payRunPost.build(req, auth.entityOf(req), req.identity.identity_id, { notReady: NOT_READY, noPerson: NO_PERSON });
    if (built.problem) return problem(req, res, built.problem);
    req.body = built.body; /* the server's own figures replace whatever came in (lib/pay-run-post.js) */
    return next();
  } catch (err) {
    return problem(req, res, failed(err, req));
  }
};
/** the payroll switch as a middleware whose own database failure is answered as a problem here (the gate hands next(err) on; a route's own try does not cover it) */
const suiteDoor = (req, res, next) => suiteGate(auth.entityOf)(req, res, (err) => (err ? problem(req, res, failed(err, req)) : next()));
// @does POST pay-run in -> the pay run's people, hours, pay date, pay period and the basis shown at Preview -> pay worked out again on the server, posted through the one Pay run door (held for the owner when the shop asks) -> the posted entry, or the held action (202).
router.post('/pay-run', auth, seatGate, noStore, suiteDoor, booksGate('noKey'), booksGate('ownerOrAccountant'), booksGate('on'), declaresStatuses([202, 404, 409, 503]), ...contract.checked('POST /pay-run'), buildPayRun, (req, res, next) => require('../lib/books-approval').heldGate('event', require('../lib/books-contract').refusalOf)(req, res, next), async (req, res) => {
  try {
    const out = await require('../lib/books-manual').post(auth.entityOf(req), req.books, req.body, req.identity.identity_id);
    res.json({ ok: out.ok, duplicate: !!out.duplicate, entry_id: out.entry_id, entry_no: out.entry_no, posting_date: out.posting_date, note: out.note });
  } catch (err) {
    problem(req, res, require('../lib/books-contract').refusalOf(err, req));
  }
});

// @does GET payroll/ytd in -> the day asked -> each person's pay for the pack's income year to that day from the people lines of posted pay runs (not reversed; logged by field names) -> { available, year, people, totals }.
router.get('/payroll/ytd', auth, seatGate, noStore, suiteDoor, ...contract.checked('GET /payroll/ytd'), async (req, res) => {
  try {
    if (!details.isDay(req.query.as_at)) return problem(req, res, { status: 400, code: 'PAY_CALC_INPUT_INVALID', detail: 'Say the day to read to, written like 2026-12-23 (as_at).' });
    const done = await require('../lib/payroll-ytd').read(req, auth.entityOf(req), req.identity.identity_id, req.query.as_at);
    return done.problem ? problem(req, res, done.problem) : res.json(done.answer);
  } catch (err) {
    problem(req, res, failed(err, req));
  }
});

// @does GET payroll/calendar in -> the first and last day (at most 13 months) -> each pay day with its period and each person's pay, the dates that follow and the missed or late days (logged by field names) -> { available, pay_days, due, flags }.
router.get('/payroll/calendar', auth, seatGate, noStore, suiteDoor, ...contract.checked('GET /payroll/calendar'), async (req, res) => {
  try {
    const calendar = require('../lib/payroll-calendar'), range = { from: req.query.from, to: req.query.to };
    const refusal = calendar.rangeProblem(range.from, range.to);
    if (refusal) return problem(req, res, refusal);
    const done = await calendar.read(req, auth.entityOf(req), req.identity.identity_id, range);
    return done.problem ? problem(req, res, done.problem) : res.json(done.answer);
  } catch (err) {
    problem(req, res, failed(err, req));
  }
});

router.openapi = { paths: contract.pathsOf(), schemas: {} }; // S9: the route (lib/people-contract.js)
module.exports = router;
