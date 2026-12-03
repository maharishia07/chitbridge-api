// @stage tested
// @stage-note The ONE door guard of a client job chit's reads: mounted in server.js in front of every by-id read door; asks assign-register mayReadJob.
'use strict';
/**
 * lib/job-read-guard.js — THE ONE DOOR GUARD OF A CLIENT JOB CHIT'S READS (H-h1-008, 3 Dec 2026).
 * OWNS      jobReadGuard (the application middleware) · closedUrl (the pure address rewrite) · DOORS (the router files that read a chit by the id in their address, and where server.js mounts them)
 * CALLED BY server.js (mounted once, before the first of the door routers)
 * FLOW      any verb but OPTIONS at /api/<door>/<uuid>… → sign-in → assign-register mayReadJob (the ONE rule: another person holds this client's job) → on, or the id in the address is pointed at NO chit and the route answers as it does for an unknown id
 * CARD      01-rail-core-the-chit/assign
 * OWNER     cb-rail (the rule: assign-register mayReadJob)
 * RISK      access: a seat reading a colleague's client job; a missed door fails the job-read-doors unit test
 *
 * WHY. Under the firm switch client_access = 'assigned' a seat reads only the clients it holds and the ones nobody holds. The thread read had the check; GET /api/chits/:id, GET /api/work/:id and every other by-id read of the same
 * chit did not (HUNT H-h1-008). The rule is assign-register mayReadJob; THIS is where every door asks it, ONCE, in front of the routers, so a new route under a door prefix is covered by default.
 *
 * HOW A REFUSAL ANSWERS. The guard writes no answer of its own. A chit the seat may not read is read by the route as a chit that does not exist: the id in the address becomes NO_CHIT, so the route gives exactly the answer (status, words, shape) it gives
 * for an unknown id: the same bytes, for every door, with no table of words to drift (S35: it tells a seat nothing about a client it may not read). READS AND WRITES alike (PR1c, 3 Dec): a PUT, POST or DELETE at a door on a chit the seat may not read is answered as an unknown chit too, so a seat acts on no client job another person holds. The HOLDER passes (mayReadJob refuses only when ANOTHER person holds the client), so the holder's own hand-over, return and notes are untouched; the assign doors (PUT /api/actors/assign/:chit_id, POST /api/chits/assign-bulk) sit outside the door prefixes and keep their own held-by-other rule (ASSIGN_HELD_BY_OTHER).
 */
const auth = require('../middleware/auth');
const { withEntity } = require('../db');
const owner = require('./owner');
const log = require('./logger');

/** an id that names no chit anywhere (the version-4 nil shape): what a refused id becomes in the address */
const NO_CHIT = '00000000-0000-4000-8000-000000000000';
const HEX_ID = /^[0-9a-f]{32}$/;

/** the doors: the router file, the address its chit id sits in (prefix before the id), and why a router of that file is a door. server.js mounts each file under its prefix. */
const DOORS = Object.freeze([
  { file: 'routes/chits.js', prefix: '/api/chits/' }, /* GET /:chit_id and its sub-reads; chits-trace (/:id/children, /:id/trace) and chit-proposals are mounted inside it */
  { file: 'routes/work.js', prefix: '/api/work/' },
  { file: 'routes/tax.js', prefix: '/api/tax/invoice/' },
  { file: 'routes/invoice.js', prefix: '/api/invoice/' },
  { file: 'routes/service.js', prefix: '/api/service/' },
  { file: 'routes/adopt.js', prefix: '/api/adopt/' }
]);
/** the address up to and including the id segment, the prefix in any letter case (Express routes `/API/Chits/…` too) */
const DOOR_ADDRESS = new RegExp('^(' + DOORS.map((door) => door.prefix.replace(/\//g, '\/')).join('|') + ')([^/?#]+)', 'i');

/**
 * chitIdOf(segment) → the canonical id (8-4-4-4-12, lower case) a path segment NAMES, or null when it names none. The database reads an id in the forms of its uuid type, so the guard reads them all: percent-encoded characters (%31),
 * 32 hex digits with no hyphens, hyphens anywhere between the groups, and braces {…}. A form that is no id is the route's own junk answer, not ours. Pure.
 */
function chitIdOf(segment) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(segment));
  } catch (failure) {
    log.debug('job-read-guard: a malformed escape names no chit (the route answers it itself)', { error: String(failure.message) }); /* Express answers such an address 400 before a route reads it */
    return null;
  }
  const digits = decoded.replace(/^\{(.*)\}$/, '$1').replace(/-/g, '').toLowerCase();
  if (!HEX_ID.test(digits)) return null;
  return [digits.slice(0, 8), digits.slice(8, 12), digits.slice(12, 16), digits.slice(16, 20), digits.slice(20)].join('-');
}

/** closedUrl(url) → { chit_id, url } for an address that names a chit at a door (the url with that id pointed at no chit), or null for any other address. Pure. */
function closedUrl(url) {
  const text = String(url);
  const found = DOOR_ADDRESS.exec(text);
  const chit_id = found && chitIdOf(found[2]);
  return chit_id ? { chit_id, url: found[1] + NO_CHIT + text.slice(found[0].length) } : null;
}

/** the answer to "may this seat read this chit": the owner and a manager always (no round trip); everyone else asks the one rule in the shop's own binding */
async function mayRead(req, chit_id) {
  if (owner.isOwner(req) || owner.isManager(req)) return true;
  const entity_id = auth.entityOf(req);
  return withEntity(entity_id, (db) => require('./assign-register').mayReadJob(db, { entity_id, chit_id, req }));
}

/**
 * the doors that name the chit in the BODY, not the address (every route that reads req.body.chit_id is listed here or in OUTSIDE_BODY, which tests/job-read-doors.test.cjs checks against the router files):
 * a refused id in the body becomes NO_CHIT, so the route answers as for an unknown chit, the same trick as the address.
 */
const BODY_DOORS = Object.freeze([
  { file: 'routes/attachments.js', method: 'POST', path: /^\/api\/attachments\/?(\?|$)/i }, /* a file filed under a chit */
  { file: 'routes/folders.js', method: 'POST', path: /^\/api\/folders\/move\/?(\?|$)/i } /* a chit filed into a folder */
]);
/** the files that read req.body.chit_id and stay outside the guard, each with its reason */
const OUTSIDE_BODY = Object.freeze({
  'routes/actors.js': 'POST /:id/tasks/route is the owner-or-manager door (a manager sees every client)',
  'routes/books-money.js': 'POST /money-check/resolve is the books posting door (cb-accounting owns it; editor level, a sale, never a client job chit)',
  'routes/repeat-supply.js': 'the agreement chit of a repeat supply, never a client job chit'
});

/** the chit a body door names, or null (not a body door, no chit in the body, or no id) */
function bodyChitOf(req) {
  const path = String(req.url).split('?')[0];
  const door = BODY_DOORS.find((one) => one.method === req.method && one.path.test(path));
  return door && req.body && typeof req.body === 'object' ? chitIdOf(req.body.chit_id) : null;
}

/** closes the chit this request names (in its address or its body) to a seat that may not read it */
async function closeIfHeld(req, chit_id, shut) {
  if (await mayRead(req, chit_id)) return;
  if (shut) req.url = shut.url;
  else req.body.chit_id = NO_CHIT;
}

/** application middleware: a request at a door whose chit this seat may not read goes on as a request for a chit that does not exist */
function jobReadGuard(req, res, next) {
  if (req.method === 'OPTIONS') return next(); /* a preflight carries no chit; every other verb is asked: a read AND a write of a client job another person holds are closed to a seat */
  const shut = closedUrl(req.url);
  const chit_id = shut ? shut.chit_id : bodyChitOf(req);
  if (!chit_id) return next();
  return auth(req, res, (err) => (err ? next(err) : closeIfHeld(req, chit_id, shut).then(() => next(), next)));
}

module.exports = { jobReadGuard, closedUrl, chitIdOf, DOORS, BODY_DOORS, OUTSIDE_BODY, NO_CHIT };
