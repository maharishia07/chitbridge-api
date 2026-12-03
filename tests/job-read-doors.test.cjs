#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/job-read-doors.test.cjs - H-h1-008 (3 Dec 2026): the GUARD of the one read gate of a client job chit.
 * (1) every routes/*.js file with a GET/HEAD route that names a chit in its address is in lib/job-read-guard READ_DOORS and mounts jobReadGuard on that param (so a new door fails here, not in production);
 * (2) the rule itself, mayReadJob, over a stand-in database: the owner, a manager and a grant skip it with no query; the switch off or a non-job chit is readable; a job chit under `assigned` asks holds() for THAT client.
 * The SQL is proved on a real stack by tests/job-read-doors.realstack.cjs (two staff seats, a real Postgres): an in-memory fake cannot prove SQL.
 * Run: node tests/job-read-doors.test.cjs
 * CARD 01-rail-core-the-chit/assign
 */
'use strict';
const path = require('path');
const fs = require('fs');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const API = path.join(__dirname, '..');
let fail = 0, n = 0;
const check = (name, ok, extra) => { n++; if (!ok) { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); } };

/* (1) the doors: found by reading the router files, never listed by hand */
const { DOORS, closedUrl, NO_CHIT } = require('../lib/job-read-guard');
/* ANY route path (any verb, on one line or several) that names a chit in its address: a string literal that starts with a slash and holds :chit_id or :chitId */
const NAMES_A_CHIT = /['"`]\/[^'"`\n]*:(chit_id|chitId)\b/;
const found = fs.readdirSync(path.join(API, 'routes')).filter((file) => file.endsWith('.js') && NAMES_A_CHIT.test(fs.readFileSync(path.join(API, 'routes', file), 'utf8'))).map((file) => 'routes/' + file);
const viaChits = ['routes/chit-proposals.js', 'routes/chits-trace.js']; /* mounted INSIDE routes/chits.js (router.use), so under /api/chits/ */
const OUTSIDE = { 'routes/actors.js': 'PUT /assign/:chit_id and the hand-over doors keep their own held-by-other rule (ASSIGN_HELD_BY_OTHER, 403 with its words)' }; /* a file may stay outside the guard only with its reason written here */
for (const file of found) check(file + ' names a chit in a route address: it must be a door (lib/job-read-guard DOORS), mounted inside routes/chits.js, or outside with a reason', DOORS.some((door) => door.file === file) || viaChits.includes(file) || !!OUTSIDE[file]);
check('every door file is in the list the scan found (no stale door)', DOORS.every((door) => found.includes(door.file)), DOORS.map((door) => door.file).filter((file) => !found.includes(file)).join());
const serverSrc = fs.readFileSync(path.join(API, 'server.js'), 'utf8');
const guardAt = serverSrc.indexOf('job-read-guard');
check('server.js mounts jobReadGuard', guardAt > 0);
for (const door of DOORS) {
  const base = door.prefix.replace(/\/$/, '').replace(/\/tax\/invoice$/, '/tax');
  const mountAt = serverSrc.indexOf("app.use('" + base + "'");
  check(door.file + ' is mounted at ' + base + ' in server.js, AFTER the guard (so the guard is in front of it)', mountAt > guardAt && guardAt > 0, 'guard at ' + guardAt + ', mount at ' + mountAt);
}
const sample = '11111111-1111-4111-8111-111111111111';
check('closedUrl: a by-id read at a door has its id pointed at no chit', closedUrl('/api/chits/' + sample).url === '/api/chits/' + NO_CHIT && closedUrl('/api/chits/' + sample).chit_id === sample);
check('closedUrl: a sub-read and a query string keep everything else', closedUrl('/api/chits/' + sample + '/messages?thread_type=all').url === '/api/chits/' + NO_CHIT + '/messages?thread_type=all');
check('closedUrl: the tax invoice, invoice, work, service and adopt doors', ['/api/tax/invoice/', '/api/invoice/', '/api/work/', '/api/service/', '/api/adopt/'].every((prefix) => closedUrl(prefix + sample).url === prefix + NO_CHIT));
/* cb-security (3 Dec): every FORM of an id the database reads as the same uuid is the same chit: each was a bypass of the plain-form match */
const forms = { 'percent-encoded digit': '%31' + sample.slice(1), 'percent-encoded hyphen': sample.replace(/-/g, '%2D'), '32 hex, no hyphens': sample.replace(/-/g, ''), 'braces': '{' + sample + '}', 'braces percent-encoded': '%7B' + sample + '%7D', 'upper case': sample.toUpperCase(), 'hyphens moved': '1111-1111-1111-4111-8111-1111-1111-1111'.replace(/-/g, '').replace(/^(.{4})(.{4})(.*)$/, '$1-$2$3') };
for (const [name, form] of Object.entries(forms)) check('closedUrl: ' + name + ' is read as the same chit (' + form + ')', !!closedUrl('/api/chits/' + form + '/messages') && closedUrl('/api/chits/' + form + '/messages').chit_id.length === 36 && closedUrl('/api/chits/' + form + '/messages').url === '/api/chits/' + NO_CHIT + '/messages');
check('closedUrl: the prefix in another letter case is the same door', closedUrl('/API/Chits/' + sample).url === '/API/Chits/' + NO_CHIT);
check('closedUrl: a malformed escape and a word are no id (the route answers them itself)', closedUrl('/api/chits/%E0%A4%A') === null && closedUrl('/api/invoice/build') === null);
check('closedUrl: a list, a static path and another API are no door', ['/api/chits/inbox', '/api/chits', '/api/work/list', '/api/books/' + sample, '/api/tax/ledger'].every((url) => closedUrl(url) === null));
check('closedUrl: a longer segment is no uuid door', closedUrl('/api/chits/' + sample + 'x') === null);

/* the chit in the BODY (cb-security, 3 Dec): every route that reads req.body.chit_id is a body door or outside with its reason, found by reading the router files */
const guard = require('../lib/job-read-guard');
const READS_BODY_CHIT = /req\.body\.chit_id\b|\{[^}]*\bchit_id\b[^}]*\}\s*=\s*req\.body/;
const bodyFiles = fs.readdirSync(path.join(API, 'routes')).filter((file) => file.endsWith('.js') && READS_BODY_CHIT.test(fs.readFileSync(path.join(API, 'routes', file), 'utf8'))).map((file) => 'routes/' + file);
for (const file of bodyFiles) check(file + ' reads the chit from the body: it must be a body door (BODY_DOORS) or outside with a reason (OUTSIDE_BODY)', guard.BODY_DOORS.some((door) => door.file === file) || !!guard.OUTSIDE_BODY[file]);
check('every body door file is in the list the scan found (no stale door)', guard.BODY_DOORS.every((door) => bodyFiles.includes(door.file)), guard.BODY_DOORS.map((door) => door.file).filter((file) => !bodyFiles.includes(file)).join());
check('a body door is POST /api/attachments and POST /api/folders/move only, not a lookalike', guard.BODY_DOORS.every((door) => door.method === 'POST') && guard.BODY_DOORS[0].path.test('/api/attachments') && !guard.BODY_DOORS[0].path.test('/api/attachments/' + sample) && guard.BODY_DOORS[1].path.test('/api/folders/move') && !guard.BODY_DOORS[1].path.test('/api/folders/moved'));
for (const [file, why] of Object.entries(guard.OUTSIDE_BODY)) check(file + ' stays outside, and says why', why.length > 20 && bodyFiles.includes(file));

/* (2) the rule over a stand-in database */
const register = require('../lib/assign-register');
const seat = (extra) => Object.assign({ identity: { identity_id: 'ACTOR-1', identity_type: 'actor', parent_entity_id: 'FIRM', hat: 'act' } }, extra || {});
const fake = (rows) => { const log = []; return { log, query: async (sql, params) => { log.push({ sql: String(sql), params }); return { rows: [rows.shift() || {}] }; } }; };
(async () => {
  let db = fake([]);
  check('the owner is readable with no query', (await register.mayReadJob(db, { entity_id: 'FIRM', chit_id: 'C', req: { identity: { identity_id: 'FIRM', identity_type: 'entity' } } })) === true && db.log.length === 0);
  db = fake([]);
  check('a manager is readable with no query', (await register.mayReadJob(db, { entity_id: 'FIRM', chit_id: 'C', req: seat({ identity: { identity_id: 'M', identity_type: 'actor', parent_entity_id: 'FIRM', hat: 'manager' } }) })) === true && db.log.length === 0);
  db = fake([]);
  check('a firm reading under a grant is readable with no query', (await register.mayReadJob(db, { entity_id: 'FIRM', chit_id: 'C', req: seat({ acting_for_grant: true }) })) === true && db.log.length === 0);
  db = fake([{ everyone: true, job: null }]);
  check('switch off (everyone): readable in ONE statement', (await register.mayReadJob(db, { entity_id: 'FIRM', chit_id: 'C', req: seat() })) === true && db.log.length === 1);
  db = fake([{ everyone: false, job: null }]);
  check('switch assigned, the chit is no job chit: readable in ONE statement', (await register.mayReadJob(db, { entity_id: 'FIRM', chit_id: 'C', req: seat() })) === true && db.log.length === 1);
  db = fake([{ everyone: false, job: { plug: 'client', role: 'adviser', subject: 'CLIENT-9' } }, { ok: false }]);
  check('a job chit under assigned, another person holds the client: refused', (await register.mayReadJob(db, { entity_id: 'FIRM', chit_id: 'C', req: seat() })) === false);
  check('... and holds() was asked about THAT client, that role and that actor', db.log.length === 2 && db.log[1].params.includes('CLIENT-9') && db.log[1].params.includes('adviser') && db.log[1].params.includes('ACTOR-1'), JSON.stringify(db.log[1] && db.log[1].params));
  db = fake([{ everyone: false, job: { plug: 'client', role: 'adviser', subject: 'CLIENT-9' } }, { ok: true }]);
  check('a job chit under assigned, nobody else holds the client (mine or the pool): readable', (await register.mayReadJob(db, { entity_id: 'FIRM', chit_id: 'C', req: seat() })) === true);
  db = fake([{ everyone: false, job: { plug: 'client', role: 'adviser', subject: null } }]);
  check('a job chit that names no client is closed to a seat (fail closed)', (await register.mayReadJob(db, { entity_id: 'FIRM', chit_id: 'C', req: seat() })) === false);
  check('one function, two names (the messages door of routes/chits.js still says the old one)', register.mayReadJobThread === register.mayReadJob && typeof register.mayReadJob === 'function');
  if (fail) { process.exitCode = 1; return; }
  console.log('job-read-doors: ok');
  console.log(String(n) + ' checks');
})();
