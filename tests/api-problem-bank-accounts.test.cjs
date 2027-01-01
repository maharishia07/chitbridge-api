#!/usr/bin/env node
// @guard
/**
 * api-problem-bank-accounts.test.cjs — Bank settings: every answer of the six /api/governance/bank-accounts routes.
 * @type contract
 *
 * OWNS      each declared status of the six routes, the Problem body of every refusal, strict input, that a full account number is answered only on `show`, the foreign
 *           ref (another shop's ref = an unknown one), and this file's rows of docs/contracts/api-error-tests.json and api-hardening-evidence-areas.json.
 * CALLED BY scripts/guards.cjs · CI. No database, no network: the real routes/governance.js and lib/bank-accounts.js over a stand-in db and auth.
 * FLOW      scenario (who, vault held, books off or on) → real route → status in the contract → Problem body → statuses covered → manifest
 *
 *   node tests/api-problem-bank-accounts.test.cjs                 check
 *   node tests/api-problem-bank-accounts.test.cjs --write         rewrite this file's rows of the two contract files
 *   node tests/api-problem-bank-accounts.test.cjs --capture F     record each answer to file F (for tools/api-allowlist.cjs)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const kit = require('./lib/problem-sweep-kit.cjs');
const FOREIGN = require('./lib/foreign-id-world.cjs');

const { HERE, argv, flagValue, check, counts } = kit;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.OUTPUT_ALLOWLIST = 'enforce';
process.env.CB_BANK_SETTINGS = 'on';
const KEY = '0'.repeat(64);
process.env.VAULT_ENC_KEY = KEY;

const MOUNT = '/api/governance';
const BASE = MOUNT + '/bank-accounts';
const MINE = (route) => route.includes(' ' + BASE);
const EVIDENCE_FILE = path.join(HERE, 'docs', 'contracts', 'api-hardening-evidence-areas.json');

/* ── stand-ins ──────────────────────────────────────────────────────────────────────────────────────────────── */
const SHOP = '11111111-1111-4111-8111-111111111111';
const OTHER = '33333333-3333-4333-8333-333333333333';
const MAIN = '44444444-4444-4444-8444-444444444444';
const SECOND = '55555555-5555-4555-8555-555555555555';
const OWNER = { identity_id: SHOP, identity_type: 'entity', display_name: 'Test shop' };
const STRANGER = { identity_id: OTHER, identity_type: 'entity', display_name: 'Another shop' };
const STAFF = { identity_id: '66666666-6666-4666-8666-666666666666', parent_entity_id: SHOP, identity_type: 'actor', access_level: 'viewer' };
const SECRET_SQL = 'relation "entity_profile" does not exist -- SELECT secret FROM vault';
const REF = 'acct-ref-0001';
const NUMBER = '123456789012';
const FRESH = { realAuth: false, who: OWNER, db: 'ok', held: {}, used: '', net: 0, writes: 0 };
const world = Object.assign({}, FRESH);

/** what each statement gets; the vault row is answered only to its own entity, as RLS and `WHERE entity_id = $1` would */
function rowsFor(sql, params) {
  if (world.db === 'fail') throw new Error(SECRET_SQL);
  let rows = [];
  if (/SELECT vault FROM entity_profile/.test(sql)) rows = world.held[params[0]] ? [{ vault: world.held[params[0]] }] : [];
  else if (/UPDATE entity_profile SET vault/.test(sql)) world.writes += 1;
  else if (/FROM unnest/.test(sql)) rows = params[1].map((id) => ({ id, used: world.used }));
  else if (/FROM account_balance\s+WHERE entity_id = \$1 AND account_id = ANY/.test(sql)) rows = params[1].map((id) => ({ account_id: id, dr: world.net, cr: 0 }));
  return { rows, rowCount: rows.length };
}
const mock = (relative, exported) => {
  const file = require.resolve(path.join(HERE, relative));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exported };
};
function installStubs() {
  const client = { query: async (sql, params) => rowsFor(String(sql), params || []) };
  const known = { query: client.query, withEntity: async (id, run) => run(client), withTransaction: async (run) => run(client) };
  const db = new Proxy(known, { get: (target, name) => (name in target ? target[name] : typeof name === 'symbol' || name === 'then' ? undefined : async () => ({ rows: [], rowCount: 0 })) });
  mock('db', db);
  mock('db/index', db);
  const realAuth = require(path.join(HERE, 'middleware', 'auth'));
  const stubAuth = (req, res, next) => {
    if (world.realAuth) return realAuth(req, res, next);
    req.identity = world.who;
    return next();
  };
  mock('middleware/auth', Object.assign(stubAuth, realAuth, { entityOf: (req) => req.identity.parent_entity_id || req.identity.identity_id }));
  console.error = () => undefined; /* a 5xx is logged; the scenarios read the answer */
}
/** swap a library function for the length of the run */
const stand = (mod, name, value) => Object.defineProperty(require(path.join(HERE, mod)), name, { configurable: true, enumerable: true, writable: true, value });

const CHART = [
  { account_id: MAIN, parent_id: 'p', code: '1100', name: 'Bank', role: 'bank', active: true },
  { account_id: SECOND, parent_id: 'p', code: '1101', name: 'Second bank', role: null, active: true }
];
let booksOn = false;
function installBooks() {
  stand('lib/books', 'settingOf', async () => (booksOn ? { enabled: true, country: 'IN', timezone: 'Asia/Kolkata' } : null));
  stand('lib/books', 'packOf', () => ({ currency: 'INR' }));
  stand('lib/books-store', 'accounts', async () => CHART);
  stand('lib/books-store', 'logChange', async () => undefined);
  stand('lib/bank-last4', 'setLast4', async () => ({}));
  stand('lib/bank-rec-log', 'unexplained', async () => ({ accounts: [] }));
  stand('lib/bank-rules-rows', 'switchOffNaming', async () => 1);
  stand('lib/schema', 'hasTable', async () => true);
  stand('lib/schema', 'hasColumn', async () => true);
}

/** the vault as the database holds it: one Bank section, with what the scenario adds */
function vaultWith(extra) {
  const rows = [
    { name: 'Account id', value: REF, tag: 'account_ref' },
    { name: 'Account no.', value: NUMBER, tag: 'account_no' },
    { name: 'Bank name', value: 'Test Bank', tag: 'bank_name' }
  ].concat(extra || []);
  return require(path.join(HERE, 'lib', 'vaultcrypto')).encryptVault({ sections: [{ type: 'bank', label: 'Everyday', rows }] });
}
const ledger = (id) => ({ name: 'Ledger in Accounts', value: id, tag: 'ledger_id' });
const RETIRED = { name: 'Retired on', value: '2026-12-01', tag: 'retired_on' };

/* ── the scenarios ──────────────────────────────────────────────────────────────────────────────────────────── */
const G = 'GET ' + BASE;
const P = 'POST ' + BASE;
const C = 'PATCH ' + BASE + '/:ref';
const R = 'POST ' + BASE + '/:ref/retire';
const B = 'POST ' + BASE + '/:ref/bring-back';
const D = 'DELETE ' + BASE + '/:ref';
const ADD = { ref: 'new-ref-0001', name: 'Savings', account_no: '999988887777', bank_name: 'Test Bank' };
const BODIES = { [P]: ADD, [C]: { name: 'Renamed' }, [R]: {}, [B]: {} };
/** one scenario: id, route, the status it is made for, and what differs from the plain world (held = the vault rows to add; null = nothing held) */
const X = (id, route, expect, more) => Object.assign({ id, route, expect, held: [], setup: {} }, more);

/** the answers every one of the six routes owes */
const shared = [G, P, C, R, B, D].flatMap((route) => [
  X('signed-out', route, 401, { setup: { realAuth: true } }),
  X('staff-asks', route, 403, { setup: { who: STAFF } }),
  X('switched-off', route, 404, { env: { CB_BANK_SETTINGS: '' } }),
  X('db-fails', route, 500, { setup: { db: 'fail' } }),
  X('vault-will-not-open', route, 503, { env: { VAULT_ENC_KEY: '1'.repeat(64) } })
]);
const EXTRAS = [
  X('list', G, 200),
  X('list-nothing-held', G, 200, { held: null }),
  X('list-books-on', G, 200, { books: true, held: [ledger(SECOND)] }),
  X('list-shows-one', G, 200, { query: '?show=' + REF }),
  X('show-given-twice', G, 422, { query: '?show=a&show=b' }),
  X('added', P, 201, { held: null }),
  X('added-books-on', P, 201, { held: null, books: true }),
  X('same-ref-again', P, 201, { body: Object.assign({}, ADD, { ref: REF }) }),
  X('number-kept-already', P, 409, { body: Object.assign({}, ADD, { account_no: NUMBER }) }),
  X('nothing-said', P, 422, { body: {} }),
  X('unknown-key', P, 422, { body: Object.assign({ zz_unknown: 1 }, ADD), names: 'zz_unknown' }),
  X('bad-bsb', P, 422, { body: Object.assign({}, ADD, { bsb: '12' }) }),
  X('bad-ref', P, 422, { body: Object.assign({}, ADD, { ref: 'x' }) }),
  X('changed', C, 200),
  X('number-changed-books-on', C, 200, { books: true, held: [ledger(SECOND)], body: { account_no: '111122223333' } }),
  X('gone', C, 404, { ref: 'no-such-ref-01' }),
  X('retired-account', C, 409, { held: [RETIRED] }),
  X('unknown-key', C, 422, { body: { zz_unknown: 1 }, names: 'zz_unknown' }),
  X('bad-bsb', C, 422, { body: { bsb: '12' } }),
  X('retired', R, 200),
  X('retired-books-on', R, 200, { books: true, held: [ledger(SECOND)] }),
  X('gone', R, 404, { ref: 'no-such-ref-01' }),
  X('main-stays', R, 409, { books: true, held: [ledger(MAIN)] }),
  X('has-a-balance', R, 409, { books: true, held: [ledger(SECOND)], setup: { net: 100 } }),
  X('unknown-key', R, 422, { body: { zz_unknown: 1 }, names: 'zz_unknown' }),
  X('brought-back', B, 200, { held: [RETIRED] }),
  X('brought-back-books-on', B, 200, { books: true, held: [ledger(SECOND), RETIRED] }),
  X('gone', B, 404, { ref: 'no-such-ref-01' }),
  X('unknown-key', B, 422, { body: { zz_unknown: 1 }, names: 'zz_unknown' }),
  X('deleted', D, 200),
  X('deleted-books-on', D, 200, { books: true, held: [ledger(SECOND)] }),
  X('gone', D, 404, { ref: 'no-such-ref-01' }),
  X('used', D, 409, { books: true, held: [ledger(SECOND)], setup: { used: 'entries' } }),
  X('main-stays', D, 409, { books: true, held: [ledger(MAIN)] }),
  X('ref-too-long', D, 422, { ref: 'a'.repeat(201) })
];

async function runScenario(port, scenario) {
  const [method, template] = scenario.route.split(' ');
  booksOn = !!scenario.books;
  Object.assign(world, FRESH, scenario.setup, { writes: 0, held: scenario.held === null ? {} : { [SHOP]: vaultWith(scenario.held) } });
  const before = Object.keys(scenario.env || {}).map((name) => [name, process.env[name]]);
  Object.assign(process.env, scenario.env || {});
  const url = template.replace(':ref', scenario.ref || REF) + (scenario.query || '');
  const body = scenario.body !== undefined ? scenario.body : BODIES[scenario.route];
  const answer = await kit.send(port, method, url, body);
  before.forEach(([name, value]) => { process.env[name] = value; });
  return Object.assign(answer, { request: { url, body } });
}

async function checkRoutes(port, recording) {
  const tested = {};
  const allowed = require(path.join(HERE, 'lib', 'governance-contract.js')).allowedStatuses();
  for (const scenario of shared.concat(EXTRAS)) {
    const answer = await runScenario(port, scenario);
    const label = scenario.route + ' · ' + scenario.id;
    recording[scenario.route + '|' + scenario.id] = { route: scenario.route, status: answer.status, body: answer.json, request: answer.request };
    check(label + ': answers ' + scenario.expect, answer.status === scenario.expect, [answer.status, answer.json]);
    check(label + ': the full account number only when asked for', scenario.id === 'list-shows-one' ? answer.text.includes(NUMBER) : !answer.text.includes(NUMBER), answer.text);
    if (answer.status < 400) continue;
    (tested[scenario.route] = tested[scenario.route] || new Set()).add(answer.status);
    check(label + ': ' + answer.status + ' is a status the contract declares', allowed(scenario.route).includes(answer.status), allowed(scenario.route));
    check(label + ': a refusal writes nothing', world.writes === 0, world.writes);
    if (scenario.names) check(label + ': names the key it refused', answer.text.includes(scenario.names), answer.text);
    if (answer.status >= 500) check(label + ': a 5xx says nothing of its cause', !/SELECT secret|relation "/.test(answer.text), answer.text);
    if (scenario.id !== 'signed-out') kit.checkProblemBody(label, answer); /* the sign-in middleware's 401 is still its old body */
  }
  return tested;
}

/** a limit kept on record counts only while the account is an overdraft */
async function checkHeldLimit(port) {
  const limit = { name: 'Agreed overdraft limit', value: '500000', tag: 'limit_minor' };
  for (const [kind, want] of [['overdraft', '500000'], ['savings', undefined], ['current', undefined]]) {
    booksOn = true;
    Object.assign(world, FRESH, { held: { [SHOP]: vaultWith([ledger(SECOND), limit, { name: 'Kind of account', value: kind, tag: 'kind' }]) } });
    const answer = await kit.send(port, 'GET', BASE);
    const one = answer.json.accounts.find((account) => !account.no_details); /* the account with details; the main ledger has none here */
    check('a held limit on ' + kind + ': shown and counted only for an overdraft', one.limit_minor === want && !!one.limit === !!want, [one.limit_minor, one.limit]);
  }
}

/** every bank ledger in use is a line, with or without details; cash, a closed ledger and a clearing channel with no statement are not; a number already on a ledger makes no second one */
async function checkBareLedgers(port) {
  const extra = [['77777777-7777-4777-8777-777777777771', '1102', 'Cash in hand', 'cash', true], ['77777777-7777-4777-8777-777777777772', '1103', 'Closed account', null, false], ['77777777-7777-4777-8777-777777777773', '1104', 'Card clearing', 'card', true]]
    .map(([account_id, code, name, role, active]) => ({ account_id, parent_id: 'p', code, name, role, active }));
  CHART.push(...extra);
  booksOn = true;
  const listed = async (held) => {
    Object.assign(world, FRESH, { held });
    return (await kit.send(port, 'GET', BASE)).json.accounts.map((one) => [one.name, !!one.no_details, one.ledger_code]);
  };
  const bare = await listed({});
  check('no details yet: the bank ledgers in use, each once, and nothing else', JSON.stringify(bare) === JSON.stringify([['Bank', true, '1100'], ['Second bank', true, '1101']]), bare);
  const kept = await listed({ [SHOP]: vaultWith([ledger(SECOND)]) });
  check('details on one ledger: still one line for it', JSON.stringify(kept) === JSON.stringify([['Bank', true, '1100'], ['Everyday', false, '1101']]), kept);
  stand('lib/bank-last4', 'readLast4', async () => new Map([[SECOND, '4417']]));
  Object.assign(world, FRESH, { held: {} });
  const twin = await kit.send(port, 'POST', BASE, Object.assign({}, ADD, { account_no: '999994417' }));
  check('a number already on a ledger without details is refused by its name, nothing written', twin.status === 409 && twin.text.includes('Second bank') && world.writes === 0, [twin.status, twin.json, world.writes]);
  stand('lib/bank-last4', 'readLast4', async () => new Map());
  CHART.length -= extra.length;
}

/** S35: another shop's ref answers exactly as an unknown ref, and a store that ignored the owner would be caught */
async function checkForeignRefs(port) {
  const recording = FOREIGN.recorder();
  const cases = [C, R, B, D].map((route) => ({
    route,
    play: async (who, planted) => {
      const [method, template] = route.split(' ');
      booksOn = false;
      Object.assign(world, FRESH, { who: who === 'owner' ? OWNER : STRANGER, held: planted ? { [SHOP]: vaultWith() } : {} });
      return kit.send(port, method, template.replace(':ref', REF), BODIES[route]);
    }
  }));
  const failures = await FOREIGN.runCases(cases, recording.record);
  check('foreign ref: the four /:ref routes answer another shop\'s ref exactly as an unknown one', failures.length === 0, failures);
  for (const one of cases) {
    const blind = await FOREIGN.biteCase(one.play);
    check('foreign ref: ' + one.route + ' case can fail', blind === null, blind);
  }
  return recording.proved();
}

/** S34: a route is proved only when its success schema is closed and every recorded success fits it with no key cut */
function checkAllowList(recording) {
  const words = require(path.join(HERE, 'lib', 'governance-contract.js'));
  const engine = require(path.join(HERE, 'middleware', 'validate.js')).bodyEngine;
  const filter = require(path.join(HERE, 'lib', 'output-allowlist.js'));
  const proved = {};
  Object.keys(words.OPERATIONS).filter(MINE).sort().forEach((route) => {
    const success = Object.keys(words.OPERATIONS[route].responses).find((code) => Number(code) < 300);
    const schema = words.OPERATIONS[route].responses[success].content['application/json'].schema;
    const closed = schema.additionalProperties === false;
    if (!closed) return console.log('  open answer schema, no output_allowlist claimed yet (tools/api-allowlist.cjs): ' + route);
    const fits = engine.compile(schema);
    const answers = Object.values(recording).filter((one) => one.route === route && one.status === Number(success));
    const held = answers.length > 0 && answers.every((one) => fits(one.body) && filter.prune(schema, one.body).dropped.length === 0);
    check(route + ': every recorded ' + success + ' holds only the listed keys', held, fits.errors);
    if (held) proved[route] = { output_allowlist: true };
  });
  check('the output filter dropped no key', filter.droppedCount() === 0, filter.droppedKeys());
  return proved;
}

const allowListOnDisk = () => {
  const routes = JSON.parse(fs.readFileSync(EVIDENCE_FILE, 'utf8')).routes || {};
  return Object.fromEntries(Object.keys(routes).filter((route) => MINE(route) && routes[route].output_allowlist).sort().map((route) => [route, { output_allowlist: true }]));
};
function writeAllowList(proved) {
  const onDisk = JSON.parse(fs.readFileSync(EVIDENCE_FILE, 'utf8'));
  const routes = onDisk.routes || {};
  Object.keys(routes).filter(MINE).forEach((route) => {
    delete routes[route].output_allowlist;
    if (!Object.keys(routes[route]).length) delete routes[route];
  });
  Object.keys(proved).forEach((route) => (routes[route] = Object.assign(routes[route] || {}, proved[route])));
  const sorted = Object.fromEntries(Object.keys(routes).sort().map((route) => [route, routes[route]]));
  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(Object.assign({}, onDisk, { routes: sorted }), null, 1) + '\n');
}

(async () => {
  installStubs();
  const router = require(path.join(HERE, 'routes', 'governance.js'));
  installBooks();
  const app = express();
  app.use((req, res, next) => { req.id = 'req-test'; next(); });
  app.use(express.json());
  app.use(MOUNT, router);
  const server = app.listen(0);
  const recording = {};
  const tested = await checkRoutes(server.address().port, recording);
  const capture = flagValue('--capture');
  if (capture) {
    server.close();
    fs.writeFileSync(capture, JSON.stringify(recording, null, 1));
    console.log('captured ' + Object.keys(recording).length + ' answers, ' + counts.failed + ' checks failed');
    process.exitCode = counts.failed ? 1 : 0;
    return;
  }
  await checkHeldLimit(server.address().port);
  await checkBareLedgers(server.address().port);
  const foreign = await checkForeignRefs(server.address().port);
  server.close();
  const listed = checkAllowList(recording);
  kit.settleCoverage(tested, MINE);
  if (argv.includes('--write')) {
    writeAllowList(listed);
    FOREIGN.writeEvidence(EVIDENCE_FILE, MINE, foreign);
  } else {
    check('the evidence file says foreign_id_404 for exactly the routes that held here', kit.sameValue(FOREIGN.evidenceOf(EVIDENCE_FILE, MINE), foreign), foreign);
    check('the evidence file says output_allowlist for exactly the routes that held here', kit.sameValue(allowListOnDisk(), listed), listed);
  }
  console.log('\n  ' + counts.passed + ' checks, ' + counts.failed + ' failed');
  process.exitCode = counts.failed ? 1 : 0;
})();
