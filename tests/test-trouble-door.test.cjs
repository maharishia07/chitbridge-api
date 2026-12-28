#!/usr/bin/env node
// @type: contract
// @guard
/**
 * test-trouble-door.test.cjs — the two routes of the trouble maker's server lock (routes/test-trouble.js): they answer only on a test server for a shop marked for tests;
 * with the live posture they are 404 even for such a shop. Over the stand-in world of tests/lib/problem-world.cjs; no database, no network.
 * CALLED BY scripts/guards.cjs · CI.
 * MIN error-never-leaks (the scene db-fails: the sweep of tests/lib/problem-world.cjs holds that a 5xx says nothing of its cause)
 * CARD      28-platform-and-operations/api-standard
 *
 *   node tests/test-trouble-door.test.cjs            check
 *   node tests/test-trouble-door.test.cjs --write    check, then record these routes' rows of docs/contracts/api-error-tests.json and api-hardening-evidence-areas.json
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { harness, answering, firstOf, sameValue } = require('./lib/problem-world.cjs');
const ALLOW = require('./lib/allowlist-world.cjs');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const HERE = path.join(__dirname, '..');
const MOUNT = '/api/test';
const DOOR = 'GET ' + MOUNT + '/trouble';
const COUNT = 'POST ' + MOUNT + '/trouble/count';
const EVIDENCE_FILE = path.join(HERE, 'docs', 'contracts', 'api-hardening-evidence-areas.json');
const TESTED_FILE = path.join(HERE, 'docs', 'contracts', 'api-error-tests.json');

const lab = harness({
  here: HERE,
  mounts: [MOUNT],
  routeFiles: { [MOUNT]: 'routes/test-trouble.js' },
  legacyFile: path.join(HERE, 'docs', 'contracts', 'api-legacy.json'),
  inherited: (scenario, answer) => answer.status === 401 && scenario.id === 'signed-out'
});
const { check } = lab;

const TEST_SHOP = answering(/is_test/, [{ is_test: true }]);
const REAL_SHOP = answering(/is_test/, [{ is_test: false }]);
const ENTRIES = answering(/FROM journal_entry/, [
  { source_ref: 'manual:bank:abc:1' }, { source_ref: 'pay:9', pay_ref: 'bank:abc:2' }, { source_ref: 'manual:bank:abc:1' },
  { source_ref: 'chit:5', chit_ref: 'bank:abc:3' }, { source_ref: 'manual:bank:abc:9' }
]);
const linesOf = (n) => Array.from({ length: n }, (_, at) => 'bank:n:' + at);
const ASKED = { refs: ['bank:abc:1', 'bank:abc:2', 'bank:abc:3', 'bank:abc:4'] };
/* every scene is `after: true`: these routes are new, nothing was frozen for them */
const WORLDS = [
  { id: 'signed-out', setup: { realAuth: true } },
  { id: 'db-fails', setup: { db: 'fail' } },
  { id: 'nothing-found', setup: {} }
];
/* `live` is said in every scene: the world keeps a key the next scene does not name */
const scene = (route, id, expect, setup, body) => ({ route, id, expect, setup: Object.assign({ live: false }, setup), body, after: true });
const EXTRAS = [
  scene(DOOR, 'test-server-test-shop', 200, { sqlRows: TEST_SHOP }),
  scene(DOOR, 'test-server-real-shop', 404, { sqlRows: REAL_SHOP }),
  scene(DOOR, 'live-posture-test-shop', 404, { sqlRows: TEST_SHOP, live: true }),
  scene(COUNT, 'counted', 200, { sqlRows: firstOf(TEST_SHOP, ENTRIES) }, ASKED),
  scene(COUNT, 'test-server-real-shop', 404, { sqlRows: REAL_SHOP }, ASKED),
  scene(COUNT, 'as-many-as-allowed', 200, { sqlRows: firstOf(TEST_SHOP, ENTRIES) }, { refs: linesOf(5000) }),
  scene(COUNT, 'one-more-than-allowed', 422, { sqlRows: TEST_SHOP }, { refs: linesOf(5001) }),
  scene(COUNT, 'live-posture-test-shop', 404, { sqlRows: TEST_SHOP, live: true }, ASKED),
  scene(COUNT, 'live-posture-empty-body', 404, { sqlRows: TEST_SHOP, live: true }, {}),
  scene(COUNT, 'no-refs', 422, { sqlRows: TEST_SHOP }, {}),
  scene(COUNT, 'a-key-it-does-not-know', 422, { sqlRows: TEST_SHOP }, { refs: [], other: 1 })
];

(async () => {
  lab.installStubs();
  const faults = require.resolve(path.join(HERE, 'lib', 'fault-switch'));
  require.cache[faults] = { id: faults, filename: faults, loaded: true, exports: { postureIsTest: () => !lab.world.live } };
  const router = require(path.join(HERE, 'routes', 'test-trouble.js'));
  const contract = require(path.join(HERE, 'lib', 'test-trouble-contract.js')).TEST_TROUBLE;
  const app = lab.appOf([{ mount: MOUNT, router }]);
  const { fromError } = require(path.join(HERE, 'lib', 'problem'));
  app.use((err, req, res, next) => fromError(req, res, err, { error: 'Server error', message: 'Something went wrong' }));
  const server = app.listen(0);
  const recording = {};
  const scenarios = lab.scenariosOf(lab.routesOf(router, MOUNT), WORLDS, EXTRAS).map((one) => Object.assign({ after: true }, one));
  const tested = await lab.checkRoutes(server.address().port, scenarios, recording, contract.allowedStatuses(), () => ({}));
  /* the budget: with one a minute the next count of the same business is refused (the sweep has spent more than one) */
  process.env.TEST_TROUBLE_PER_MIN = '1';
  const often = lab.scenariosOf(lab.routesOf(router, MOUNT), [], [scene(COUNT, 'too-often', 429, { sqlRows: TEST_SHOP }, ASKED)]).filter((one) => one.id === 'too-often');
  const again = await lab.checkRoutes(server.address().port, often.map((one) => Object.assign({ after: true }, one)), recording, contract.allowedStatuses(), () => ({}));
  Object.keys(again).forEach((route) => again[route].forEach((status) => (tested[route] = tested[route] || new Set()).add(status)));
  delete process.env.TEST_TROUBLE_PER_MIN;
  server.close();

  const counted = recording[COUNT + '|counted'];
  check('three of the four asked are in the books, one of them twice; a line not asked is not counted', sameValue(counted.body, { books: 3, twice: 1 }), counted.body);
  check('the live posture reads nothing from the database', recording[DOOR + '|live-posture-test-shop'].statements === 0 && recording[COUNT + '|live-posture-test-shop'].statements === 0);

  [DOOR, COUNT].forEach((route) => {
    const notTestShop = recording[route + '|test-server-real-shop'];
    const notTestServer = recording[route + '|live-posture-test-shop'];
    /* the request's own trace id differs between two requests; everything a caller can read besides it is compared */
    const said = (one) => [one.status, one.type, Object.keys(one.body || {}), Object.entries(one.body || {}).filter(([key]) => !/trace|request|instance/i.test(key))];
    check(route + ': "not a test shop" and "not a test server" are the very same 404 (status, code, words, keys)', sameValue(said(notTestShop), said(notTestServer)), [notTestShop.body, notTestServer.body]);
    check(route + ': for a real shop one statement is run, its own test mark; no entry is read or counted', notTestShop.statements === 1, notTestShop.statements);
  });
  const allowHeld = ALLOW.checkAllowList(recording, contract.OPERATIONS, check);
  const coverage = lab.coverageOf(tested);
  const onDisk = JSON.parse(fs.readFileSync(TESTED_FILE, 'utf8'));
  if (lab.argv.includes('--write')) {
    const merged = Object.assign(onDisk, coverage);
    fs.writeFileSync(TESTED_FILE, JSON.stringify(Object.fromEntries(Object.keys(merged).sort().map((route) => [route, merged[route]])), null, 1) + '\n');
    ALLOW.writeEvidence(EVIDENCE_FILE, lab.mine, allowHeld);
  } else {
    const mine = Object.fromEntries(Object.keys(onDisk).filter(lab.mine).sort().map((route) => [route, onDisk[route]]));
    check('docs/contracts/api-hardening-evidence-areas.json says output_allowlist for exactly the routes whose success answers held closed here', sameValue(ALLOW.evidenceOf(EVIDENCE_FILE, lab.mine), allowHeld), allowHeld);
    check('docs/contracts/api-error-tests.json lists exactly the statuses these scenarios cover for these routes', sameValue(mine, coverage), coverage);
  }
  console.log('\n  ' + lab.count.passed + ' checks, ' + lab.count.failed + ' failed');
  process.exitCode = lab.count.failed ? 1 : 0;
})();
