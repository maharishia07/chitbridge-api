#!/usr/bin/env node
// @guard
/**
 * api-problem-screen-lock.test.cjs — API-4 sweep, the owner's screen lock: every refusal of routes/screen-lock.js (5 routes under /api/session) is a Problem body.
 *
 * OWNS      the proof that each refusal of the lock routes is a Problem body with its frozen keys (error, code, message), that no 5xx says its cause, the 2xx answers recorded for the
 *           closed output schema (S34), and this file's rows of docs/contracts/api-error-tests.json and api-hardening-evidence-areas.json (the register's error_tests and output_allowlist columns).
 * CALLED BY scripts/guards.cjs · CI. No database, no network: the real route file over a stand-in db and auth.
 * FLOW      route list x world (signed out, a key, staff, a failing db, an empty db) + the named extras (set, change, remove, unlock, wrong PIN, the limit) → real route → body → Problem fields present
 *           · statuses tested → manifest
 * CARD      18-identity-sign-in-and-access/sign-in
 *
 *   node tests/api-problem-screen-lock.test.cjs                    check
 *   node tests/api-problem-screen-lock.test.cjs --write            rewrite this file's rows of docs/contracts/api-error-tests.json and api-hardening-evidence-areas.json
 *   node tests/api-problem-screen-lock.test.cjs --capture F        record each answer to file F (tools/api-allowlist.cjs reads it)
 */
'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const kit = require('./problem-sweep-kit.cjs');
const ALLOW = require('./lib/allowlist-world.cjs');

const HERE = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
const EVIDENCE_FILE = path.join(HERE, 'docs', 'contracts', 'api-hardening-evidence-areas.json');
const TESTED_FILE = path.join(HERE, 'docs', 'contracts', 'api-error-tests.json');
const MOUNT = '/api/session';
const MINE = (route) => route.includes(' ' + MOUNT + '/') || route.endsWith(' ' + MOUNT);
const argv = process.argv.slice(2);
const flagValue = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
const { check, tally } = kit.checker(argv);

const SHOP = '11111111-1111-4111-8111-111111111111';
const OWNER = { identity_id: SHOP, identity_type: 'entity', display_name: 'Test shop' };
const STAFF = { identity_id: '44444444-4444-4444-8444-444444444444', parent_entity_id: SHOP, identity_type: 'actor', access_level: 'editor' };
const SECRET_SQL = 'relation "party_secret" does not exist -- SELECT secret FROM vault';
const FRESH = { realAuth: false, who: OWNER, asKey: false, db: 'ok', sqlRows: null };
const world = Object.assign({}, FRESH);
let pinHash = '';

/** the rows a statement gets: a scenario's own rows first, then nothing (or the secret failure when the db is down) */
function rowsFor(sql) {
  if (world.db === 'fail') throw new Error(SECRET_SQL);
  if (world.sqlRows) {
    const given = world.sqlRows(String(sql));
    if (given) return given;
  }
  return { rows: [], rowCount: 0 };
}
const mock = (relative, exported) => {
  const file = require.resolve(path.join(HERE, relative));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exported };
};
function installStubs() {
  const realAuth = require(path.join(HERE, 'middleware', 'auth'));
  const stubAuth = (req, res, next) => {
    if (world.realAuth) return realAuth(req, res, next);
    req.identity = world.who;
    req.session = { jti: 'jti-1', device_id: 'dev-1' };
    if (world.asKey) req.api_key = { jti: 'j1', scopes: ['till'] };
    return next();
  };
  mock('middleware/auth', Object.assign(stubAuth, realAuth, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id }));
  const client = { query: async (sql) => rowsFor(sql) };
  const known = { query: async (sql) => rowsFor(sql), withEntity: async (id, run) => run(client), withTransaction: async (run) => run(client) };
  const db = new Proxy(known, { get: (target, name) => (name in target ? target[name] : typeof name === 'symbol' || name === 'then' ? undefined : async () => ({ rows: [], rowCount: 0 })) });
  mock('db', db);
  mock('db/index', db);
  mock('lib/person-session', { close: async () => ({ removed: true }), deviceIdOf: () => null });
  mock('lib/signin-events', { record: () => undefined, fromRequest: () => ({}), ACTIONS: [] });
  mock('lib/policy', { get: async () => ({ screen_lock_idle: '5' }) });
  console.error = () => undefined;
  console.warn = () => undefined;
}

/** the owner's row as the lock routes read it, and the writes that answer */
const PIN_ROW = (over) => (sql) => {
  if (/SELECT\s+identities\.identity_id/.test(sql)) return { rows: [Object.assign({ identity_id: SHOP, identity_type: 'entity', status: 'active', pin_hash: pinHash, pin_attempts: 0, pin_locked_at: null }, over)], rowCount: 1 };
  if (/pin_attempts\s*\+\s*1/.test(sql)) return { rows: [{ pin_attempts: 1, pin_locked_at: null }], rowCount: 1 };
  if (/^\s*UPDATE\s+identities/i.test(sql)) return { rows: [{ identity_id: SHOP }], rowCount: 1 };
  return undefined;
};
const LOCKED = { pin_attempts: 5, pin_locked_at: new Date() };
const WORLDS = [
  { id: 'signed-out', setup: { realAuth: true } },
  { id: 'key-asks', setup: { asKey: true } },
  { id: 'staff-asks', setup: { who: STAFF } },
  { id: 'db-fails', setup: { db: 'fail' } },
  { id: 'nothing-found', setup: {} }
];
const X = (id, route, status, extra) => Object.assign({ id, route, expect: status, setup: {} }, extra);
const HELD = { sqlRows: PIN_ROW() };
const NONE = { sqlRows: PIN_ROW({ pin_hash: null }) };
const GOOD = { pin: '482917', confirm_pin: '482917' };
const CHANGE = { current_pin: '482917', new_pin: '358024', confirm_pin: '358024' };
const EXTRAS = [
  X('lock-answers', 'GET /api/session/lock', 200, { setup: HELD }),
  X('db-fails-lock', 'GET /api/session/lock', 500, { setup: { db: 'fail' } }),
  X('set-db-fails', 'POST /api/session/pin', 500, { body: GOOD, setup: { db: 'fail' } }),
  X('set-answers', 'POST /api/session/pin', 200, { body: GOOD, setup: NONE }),
  X('set-weak-pin-refused', 'POST /api/session/pin', 400, { body: { pin: '123456', confirm_pin: '123456' }, setup: NONE }),
  X('set-not-matching-refused', 'POST /api/session/pin', 400, { body: { pin: '482917', confirm_pin: '482910' }, setup: NONE }),
  X('set-held-refused', 'POST /api/session/pin', 409, { body: GOOD, setup: HELD }),
  X('change-answers', 'PUT /api/session/pin', 200, { body: CHANGE, setup: HELD }),
  X('change-wrong-current-pin', 'PUT /api/session/pin', 400, { body: Object.assign({}, CHANGE, { current_pin: '111111' }), setup: HELD }),
  X('change-at-the-limit-ends-the-session', 'PUT /api/session/pin', 401, { body: CHANGE, setup: { sqlRows: PIN_ROW(LOCKED) } }),
  X('change-no-pin-held', 'PUT /api/session/pin', 409, { body: CHANGE, setup: NONE }),
  X('remove-answers', 'POST /api/session/pin/remove', 200, { body: { current_pin: '482917' }, setup: HELD }),
  X('remove-wrong-current-pin', 'POST /api/session/pin/remove', 400, { body: { current_pin: '111111' }, setup: HELD }),
  X('remove-no-pin-held', 'POST /api/session/pin/remove', 409, { body: { current_pin: '482917' }, setup: NONE }),
  X('unlock-answers', 'POST /api/session/unlock', 200, { body: { pin: '482917' }, setup: HELD }),
  X('unlock-wrong-pin', 'POST /api/session/unlock', 400, { body: { pin: '111111' }, setup: HELD }),
  X('unlock-at-the-limit-ends-the-session', 'POST /api/session/unlock', 401, { body: { pin: '482917' }, setup: { sqlRows: PIN_ROW(LOCKED) } }),
  X('unlock-no-pin-held', 'POST /api/session/unlock', 409, { body: { pin: '482917' }, setup: NONE }),
  X('unlock-db-fails', 'POST /api/session/unlock', 500, { body: { pin: '482917' }, setup: { db: 'fail' } })
];

async function runScenario(port, scenario) {
  Object.assign(world, FRESH, scenario.setup);
  const method = scenario.route.split(' ')[0];
  return kit.send(port, method, scenario.url, scenario.body === undefined && kit.BODY_METHODS.includes(method) ? {} : scenario.body);
}
/** the sign-in middleware's own 401 is still the old body: tested, not a Problem here */
const inherited = (scenario, answer) => answer.status === 401 && scenario.id === 'signed-out';
/** the statuses a test may see from a route, by this area's contract */
const allowedFor = () => {
  const contract = require(path.join(HERE, 'lib', 'screen-lock-contract')).contract;
  return (route) => contract.allowedStatuses()(route);
};

async function checkRoutes(port, scenarios, recording) {
  const tested = {};
  const allowed = allowedFor();
  for (const scenario of scenarios) {
    const answer = await runScenario(port, scenario);
    const label = scenario.route + ' · ' + scenario.id;
    recording[scenario.route + '|' + scenario.id] = { route: scenario.route, status: answer.status, body: answer.json };
    if (answer.status >= 400) (tested[scenario.route] = tested[scenario.route] || new Set()).add(answer.status);
    if (argv.includes('--capture')) continue;
    check(label + ': answers (not a hang)', answer.status !== 0);
    if (scenario.extra) check(label + ': answers the status the scenario is for (' + scenario.expect + ')', answer.status === scenario.expect, answer.status);
    if (answer.status < 400) continue;
    check(label + ': ' + answer.status + ' is a status the contract declares for this route', allowed(scenario.route).includes(answer.status), allowed(scenario.route));
    if (inherited(scenario, answer)) continue;
    kit.checkProblemBody(check, label, answer);
    if (answer.status >= 500) check(label + ': a 5xx says nothing of its cause', !/party_secret|SELECT|vault|relation/.test(answer.text), answer.text);
  }
  return tested;
}

process.on('unhandledRejection', (failure) => console.log('  (unhandled rejection: ' + String(failure && failure.message).slice(0, 80) + ')'));
(async () => {
  pinHash = await require(path.join(HERE, 'lib', 'identity-auth')).hashPin('482917');
  installStubs();
  const router = require(path.join(HERE, 'routes', 'screen-lock.js'));
  const routes = kit.routesOf(router, MOUNT);
  const app = express();
  app.use((req, res, next) => {
    req.id = 'req-test';
    next();
  });
  app.use(express.json());
  app.use(MOUNT, router);
  const server = app.listen(0);
  const recording = {};
  const tested = await checkRoutes(server.address().port, kit.scenariosOf(routes, WORLDS, EXTRAS, {}), recording);
  server.close();
  if (flagValue('--capture')) {
    fs.writeFileSync(flagValue('--capture'), JSON.stringify(recording, null, 1));
    console.log('captured ' + Object.keys(recording).length + ' answers over ' + Object.keys(routes).length + ' routes');
    process.exitCode = 0;
    return;
  }
  const operations = require(path.join(HERE, 'lib', 'screen-lock-contract')).contract.OPERATIONS;
  const allowHeld = ALLOW.checkAllowList(recording, operations, check);
  const coverage = Object.fromEntries(Object.keys(tested).sort().map((route) => [route, [...tested[route]].sort((a, b) => a - b)]));
  const onDisk = JSON.parse(fs.readFileSync(TESTED_FILE, 'utf8'));
  if (argv.includes('--write')) {
    const others = Object.fromEntries(Object.keys(onDisk).filter((route) => !MINE(route)).map((route) => [route, onDisk[route]]));
    ALLOW.writeEvidence(EVIDENCE_FILE, MINE, allowHeld);
    const merged = Object.assign(others, coverage);
    fs.writeFileSync(TESTED_FILE, JSON.stringify(Object.fromEntries(Object.keys(merged).sort().map((route) => [route, merged[route]])), null, 1) + '\n');
  } else {
    check('docs/contracts/api-hardening-evidence-areas.json says output_allowlist for exactly the routes whose success answers held closed here', kit.sameValue(ALLOW.evidenceOf(EVIDENCE_FILE, MINE), allowHeld), allowHeld);
    const mine = Object.fromEntries(Object.keys(onDisk).filter(MINE).sort().map((route) => [route, onDisk[route]]));
    check('docs/contracts/api-error-tests.json lists exactly the statuses these scenarios cover for the lock routes', kit.sameValue(mine, coverage), { onDisk: Object.keys(mine).length, covered: Object.keys(coverage).length });
  }
  console.log('\n  ' + tally.passed + ' checks, ' + tally.failed + ' failed');
  process.exitCode = tally.failed ? 1 : 0;
})();
