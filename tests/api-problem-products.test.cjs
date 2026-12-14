#!/usr/bin/env node
/**
 * api-problem-products.test.cjs — API-4 sweep, the catalogue items: every answer of routes/products.js.
 *
 * OWNS      the proof that each refusal of the 26 products routes is a Problem body AND still carries the keys it answered before (docs/contracts/api-legacy.json, recorded
 *           from the code before the sweep), that no success answer moved (--compare against a capture of the code before), and this file's rows of docs/contracts/api-error-tests.json
 *           (the statuses each route is tested for, which the register's error_tests column reads). Also: no answer outside the statuses the route's contract declares
 *           (lib/products-contract.js), and that contract's words as units. The old express-validator chains run beside the schemas that replaced them, to prove they agree.
 * CALLED BY scripts/guards.cjs · CI. No database, no network: the real route file over a stand-in db and auth (tests/lib/problem-world.cjs).
 * FLOW      route list (read from the router itself) x world (signed out, staff, a failing db, an empty db) + the named extras (tests/lib/products-scenes.cjs) → real route → body →
 *           Problem fields present · frozen legacy keys equal · no leak on a 5xx · statuses tested → manifest
 *
 *   node tests/api-problem-products.test.cjs                    check
 *   node tests/api-problem-products.test.cjs --write            rewrite this file's rows of docs/contracts/api-error-tests.json
 *   node tests/api-problem-products.test.cjs --capture F        (run on the code BEFORE the change) record each answer to file F
 *   node tests/api-problem-products.test.cjs --freeze F         merge a capture F into docs/contracts/api-legacy.json (the frozen answers)
 *   node tests/api-problem-products.test.cjs --compare F        the answers now against a capture F: byte for byte for a success, the old keys in order for a refusal
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { harness, PARTY, OWNER, STAFF, SECRET_SQL, sameValue, raising, answering, firstOf } = require('./lib/problem-world.cjs');
const scenes = require('./lib/products-scenes.cjs');
const chainTable = require('./lib/products-chains.cjs');

const HERE = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
const MOUNT = '/api/products';
const FOREIGN = require('./lib/foreign-id-world.cjs');
/** QA-130: a route born after the sweep froze the old answers: nothing was frozen for any of its scenarios (a plain Problem, no legacy keys to keep) */
const BORN_AFTER = (route) => route === 'POST ' + MOUNT + '/categories/bulk';
const lab = harness({
  here: HERE,
  mounts: [MOUNT],
  routeFiles: { [MOUNT]: 'routes/products.js' },
  legacyFile: path.join(HERE, 'docs', 'contracts', 'api-legacy.json'),
  inherited: (scenario, answer) => answer.status === 401 && scenario.id === 'signed-out',
  added: (route) => BORN_AFTER(route),
  notFrozen: (one, scenario) => (one.status === 401 && scenario === 'signed-out') || BORN_AFTER(one.route)
});
const { check } = lab;
const TESTED_FILE = path.join(HERE, 'docs', 'contracts', 'api-error-tests.json');
const REGISTER_FILE = path.join(HERE, 'docs', 'error-codes.json');
const EVIDENCE_FILE = path.join(HERE, 'docs', 'contracts', 'api-hardening-evidence-areas.json');
const sources = () => ({
  store: require(path.join(HERE, 'lib', 'storage-object')),
  schedule: require(path.join(HERE, 'lib', 'schedule')),
  catwrite: require(path.join(HERE, 'lib', 'catalogue-write')),
  cost: require(path.join(HERE, 'lib', 'cost')),
  schema: require(path.join(HERE, 'lib', 'schema')),
  boot: require(path.join(HERE, 'lib', 'schema-bootstrap')),
  cats: require(path.join(HERE, 'lib', 'categories')),
  gov: require(path.join(HERE, 'lib', 'govresolve')),
  starter: require(path.join(HERE, 'lib', 'starter-fields'))
});
const WORLDS = [
  { id: 'signed-out', setup: { realAuth: true } },
  { id: 'staff-asks', setup: { who: STAFF } },
  { id: 'db-fails', setup: { db: 'fail' } },
  { id: 'nothing-found', setup: {} }
];
const contractModule = () => require(path.join(HERE, 'lib', 'products-contract.js'));

/** lib/products-contract.js as a unit: the words of a refusal and of a fault, as the products routes always said them */
function checkWords() {
  console.log('\n-- lib/products-contract.js: the products refusals as a unit --');
  const words = contractModule();
  const fault = (status, text) => words.faultOf(Object.assign(new Error(text || 'Because.'), { status }), { id: 'r1' }, 'Add failed');
  [[400, 'PRODUCT_BAD_REQUEST'], [404, 'NOT_FOUND'], [409, 'PRODUCT_CLASH'], [422, 'PRODUCT_REFUSED']].forEach(([status, code]) => {
    const spec = fault(status);
    check('faultOf: a refusal with status ' + status + ' keeps its status, its words and the screen\'s label (' + code + ')', spec.status === status && spec.code === code && sameValue(spec.legacy, { error: 'Add failed', message: 'Because.' }), spec);
  });
  const finer = words.faultOf(Object.assign(new Error('At most 2 decimal places.'), { status: 400, code: 'PRICE_DECIMALS' }), { id: 'r1' }, 'Add failed');
  check('faultOf: a price finer than its currency keeps status 400 and its own code PRICE_DECIMALS, the words unchanged', finer.status === 400 && finer.code === 'PRICE_DECIMALS' && finer.legacy.message === 'At most 2 decimal places.', finer);
  check('the published refusals list PRICE_DECIMALS beside PRODUCT_BAD_REQUEST at 400', words.REFUSALS.some((row) => row.status === 400 && row.code === 'PRICE_DECIMALS') && words.REFUSALS.some((row) => row.status === 400 && row.code === 'PRODUCT_BAD_REQUEST'), words.REFUSALS);
  const server = fault(502, SECRET_SQL);
  check('faultOf: a 5xx from a library says nothing of its cause', server.status === 500 && server.code === 'INTERNAL' && !JSON.stringify(server).includes('vault'), server);
  const plain = words.faultOf(new Error(SECRET_SQL), { id: 'r1' }, 'List failed');
  check('faultOf: anything else is a 500 INTERNAL that says nothing of its cause, the label kept', plain.status === 500 && plain.legacy.error === 'List failed' && !JSON.stringify(plain).includes('vault'), plain);
  const odd = words.badStatus(Object.assign(new Error('x'), { status: 400 }), 'Say this.');
  check('badStatus: the library\'s status and sentence under the label "Bad status"', odd.status === 400 && sameValue(odd.legacy, { error: 'Bad status', message: 'Say this.' }), odd);
  const declined = words.words.declined('Invalid product', { error: 'Because.', code: 'SERVER_OWNED' });
  check('declined: a server-owned key travels with its code, in the place it had', sameValue(Object.keys(declined.legacy), ['error', 'code', 'message']) && declined.code === 'SERVER_OWNED', declined);
  const plainDecl = words.words.declined('Invalid product', { error: 'Because.', code: null });
  check('declined: no code, none in the old body', sameValue(Object.keys(plainDecl.legacy), ['error', 'message']), plainDecl);
}

/** CUR-1b: a shop whose own money is withdrawn (BGN) is refused in words by every products door that stamps a price: 422, MONEY_CURRENCY_UNKNOWN, withdrawn: true, the successor named */
function checkWithdrawnShop(recording) {
  console.log(String.fromCharCode(10) + '-- a shop whose own money is withdrawn: a worded 422 on every products door that stamps a price --');
  ['POST /api/products/bulk-update|edits-shop-money-withdrawn', 'POST /api/products/import|import-shop-money-withdrawn', 'POST /api/products/:id/schedule|schedule-shop-money-withdrawn'].forEach((key) => {
    const answer = recording[key];
    const body = (answer && answer.body) || {};
    check(key + ': 422, MONEY_CURRENCY_UNKNOWN, withdrawn: true, the successor (EUR) named, nothing converted', !!answer && answer.status === 422 && body.code === 'MONEY_CURRENCY_UNKNOWN' && body.withdrawn === true && /replaced by EUR/.test(String(body.detail)) && /nothing is converted/.test(String(body.detail)), answer && { status: answer.status, body });
  });
}

/** every code the words and the faults can answer under is a row of docs/ERROR-CODES.md with its sentence written */
function checkCodesRegistered() {
  console.log(String.fromCharCode(10) + '-- the codes the products routes answer under are in the register --');
  const { words, faultOf } = contractModule();
  const bundle = Object.assign([], { error: 'e', message: 'm', code: 'COST_BLIND' });
  const codes = Object.keys(words).map((name) => words[name](bundle, bundle).code);
  codes.push(words.scheduleRefused({ error: 'not_enabled' }).code, words.declined('x', { error: 'e', code: null }).code);
  [400, 404, 409, 422, 413].forEach((status) => codes.push(faultOf(Object.assign(new Error('x'), { status }), {}, 'x').code));
  const known = new Set(JSON.parse(fs.readFileSync(REGISTER_FILE, 'utf8')).codes.filter((row) => row.shopkeeper !== 'PENDING').map((row) => row.code));
  const missing = [...new Set(codes)].filter((code) => !known.has(code));
  check('every code the products words and faults answer under (' + new Set(codes).size + ' codes) is a register row with its sentence written', missing.length === 0, missing);
}

/** lib/contract-kit.js as widened for this sweep: a row's own refusals join the area's list */
function checkKitWidening() {
  console.log('\n-- lib/contract-kit.js: a row\'s own refusals --');
  const kit = require(path.join(HERE, 'lib', 'contract-kit.js'));
  const spec = { mount: '/api/x', refusals: [{ status: 400 }], refusalsWhen: 'said', extension: 'x-refusals' };
  const built = kit.contractOf(Object.assign({ routes: { 'GET /a': { summary: 'a', gates: ['said'], refusals: [{ status: 429 }] }, 'GET /b': { summary: 'b', refusals: [{ status: 429 }] }, 'GET /c': { summary: 'c', gates: ['said'] }, 'GET /d': { summary: 'd' } } }, spec));
  const listed = (route) => (built.OPERATIONS['GET /api/x' + route]['x-refusals'] || []).map((one) => one.status);
  check('kit: a row with the area gate and its own refusals lists both, the area\'s first', sameValue(listed('/a'), [400, 429]), listed('/a'));
  check('kit: a row with only its own refusals lists those', sameValue(listed('/b'), [429]), listed('/b'));
  check('kit: a row with only the gate lists the area\'s', sameValue(listed('/c'), [400]), listed('/c'));
  check('kit: a row with neither lists none', sameValue(listed('/d'), []), listed('/d'));
}

/** the contract in front of the router: every route has a row, and a row has a route; the downloads declare their media type */
function checkContractShape(routes) {
  console.log('\n-- the contract and the router agree --');
  const contract = contractModule();
  const operations = Object.keys(contract.OPERATIONS);
  check('every route the router holds has an operation, and every operation a route (' + operations.length + ')', sameValue(operations.sort(), Object.keys(routes).sort()), operations.filter((key) => !routes[key]));
  const media = (key) => Object.keys(contract.OPERATIONS[key].responses['200'].content)[0];
  check('the workbook is declared as a spreadsheet, the export as csv, a picture as bytes', /spreadsheetml/.test(media('GET /api/products/workbook.xlsx')) && media('GET /api/products/export.csv') === 'text/csv' && media('GET /api/products/media/:item_id/:mid') === 'application/octet-stream');
  const media404 = contract.OPERATIONS['GET /api/products/media/:item_id/:mid'];
  check('the picture door asks for no credentials: no security, no 401', sameValue(media404.security, []) && !('401' in media404.responses), Object.keys(media404.responses));
  const limited = ['POST /api/products/bulk', 'POST /api/products/import', 'POST /api/products/import/preflight', 'POST /api/products/lists/adopt'];
  check('the four routes behind a limiter list its 429', limited.every((key) => (contract.OPERATIONS[key]['x-products-refusals'] || []).some((one) => one.status === 429)));
  const typed = contract.OPERATIONS['POST /api/products/status/bulk'].requestBody.content['application/json'].schema;
  check('a body keeps its typed fields and its required list (ids and status)', sameValue(typed.required, ['ids', 'status']) && typed.properties.ids.type === 'array' && typed.properties.status.type === 'string', typed);
}

/** the schemas that replaced the express-validator chains refuse exactly what the chains refused */
async function checkChainsAgree() {
  console.log('\n-- the schemas agree with the chains they replaced --');
  const { schemaValidate } = require(path.join(HERE, 'middleware', 'validate'));
  const contract = contractModule();
  for (const route of Object.keys(contract.CHAINS)) {
    const outcome = await chainTable.compare(route, contract.operationFor(route), schemaValidate(contract.operationFor(route), contract.schemaOptionsFor(route)));
    check(route + ': the schema and the chain agree on ' + outcome.cases + ' bodies (verdict and refusal body)', outcome.disagree.length === 0, outcome.disagree.slice(0, 6));
    chainTable.KNOWN_DIFFERENCES.filter((one) => one.route === route).forEach((one) => check(route + ': a known difference holds as recorded: ' + one.what, outcome.known.includes(one.what), outcome.known));
  }
}

/**
 * output_allowlist in the shop's own world (API-8, S34): the generator's stand-in database answers these reads from an empty shelf, so here every route whose 200 schema is closed (additionalProperties false,
 * derived from the answers and the handler's own keys) has every recorded 200 fit that schema, and the allow-list filter drops nothing from it. A key the schema does not list would be cut, so a drop
 * here is an answer that moved. → { route: { output_allowlist: true } }
 */
function checkAllowList(recording) {
  console.log('\n-- the closed success schemas hold every recorded 200 --');
  const proved = {};
  const operations = contractModule().OPERATIONS;
  const engine = require(path.join(HERE, 'middleware', 'validate.js')).bodyEngine;
  const { prune } = require(path.join(HERE, 'lib', 'output-allowlist.js'));
  Object.keys(operations).sort().forEach((route) => {
    const schema = (((operations[route].responses[200] || {}).content || {})['application/json'] || {}).schema;
    if (!schema || schema.additionalProperties !== false) return;
    const answers = Object.values(recording).filter((one) => one.route === route && one.status === 200 && one.body);
    const fits = engine.compile(schema);
    const held = answers.length > 0 && answers.every((one) => fits(one.body) && prune(schema, one.body).dropped.length === 0);
    check(route + ': every recorded 200 (' + answers.length + ') holds only the keys its operation lists (a closed schema the answers fit)', held, { answers: answers.length, errors: fits.errors });
    if (held) proved[route] = { output_allowlist: true };
  });
  return FOREIGN.ownedBy(proved, lab.mine); /* only the routes this test owns: another area's routes it happens to call are proved in that area's test */
}
/** the products routes the evidence file says output_allowlist for */
function allowListEvidenceOnDisk() {
  const routes = JSON.parse(fs.readFileSync(EVIDENCE_FILE, 'utf8')).routes || {};
  return Object.fromEntries(Object.keys(routes).filter((route) => lab.mine(route) && routes[route].output_allowlist).sort().map((route) => [route, { output_allowlist: true }]));
}
/** write this file's output_allowlist rows into the evidence file (other routes and columns stay as they are) */
function writeAllowList(proved) {
  const onDisk = JSON.parse(fs.readFileSync(EVIDENCE_FILE, 'utf8'));
  const routes = onDisk.routes || {};
  Object.keys(routes).filter(lab.mine).forEach((route) => {
    delete routes[route].output_allowlist;
    if (!Object.keys(routes[route]).length) delete routes[route];
  });
  Object.keys(proved).forEach((route) => (routes[route] = Object.assign(routes[route] || {}, proved[route])));
  const sorted = Object.fromEntries(Object.keys(routes).sort().map((route) => [route, routes[route]]));
  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify(Object.assign({}, onDisk, { routes: sorted }), null, 1) + '\n');
}

/* ── the foreign-id world for GET /:id/schedule (S35, weaker reading): shop B asks for shop A's parked change list by an item id ── */
const SCHEDULE_ROUTE = 'GET ' + MOUNT + '/:id/schedule';
const STRANGER = { identity_id: '66666666-6666-4666-8666-666666666666', identity_type: 'entity', display_name: 'Shop B' };
const PARKED = { schedule_id: PARTY, item_id: PARTY, effective_at: '2027-01-01T00:00:00.000Z', patch: { status: 'unavailable' }, created_at: '2026-11-01T00:00:00.000Z' };
/** the stand-in db of this world: the parked change is shop A's, so a statement answers it only when it names shop A as the owner (as WHERE entity_id = $1 and RLS would) */
const parkedFor = (planted) => (sql, params) => (planted && /catalogue_item_schedule/.test(sql) && (params || [])[0] === OWNER.identity_id ? { rows: [PARKED], rowCount: 1 } : null);

/** shop B asks for shop A's item: the answer must be the one an unknown item gets (200, nothing parked), and shop A must see its row; proved to FAIL under a store that ignores the owner */
async function checkScheduleIds(port) {
  console.log(String.fromCharCode(10) + '-- signed in as another shop: the schedule list of a foreign item answers as an unknown item (S35, weaker reading: this route answers 200, not 404) --');
  const schema = sources().schema;
  const was = schema.hasTable;
  schema.hasTable = async () => true; /* the parked-changes table exists in this world */
  const play = async (who, planted) => {
    Object.assign(lab.world, { realAuth: false, who: who === 'owner' ? OWNER : STRANGER, asKey: false, db: 'ok', sqlRows: parkedFor(planted), jsonThrows: false, noCustomer: false });
    return lab.send(port, 'GET', MOUNT + '/' + PARTY + '/schedule');
  };
  try {
    const sentence = await FOREIGN.sameAsUnknownCase(play);
    check(SCHEDULE_ROUTE + ': another shop\'s item answers byte for byte as an unknown one, and the owner sees its parked change', sentence === null, sentence);
    const bite = await FOREIGN.biteCase(play, FOREIGN.sameAsUnknownCase);
    check(SCHEDULE_ROUTE + ': the case can FAIL (a store that ignores the owner is caught)', bite === null, bite);
    return sentence === null ? { [SCHEDULE_ROUTE]: { foreign_id_404: true } } : {};
  } finally {
    schema.hasTable = was;
  }
}
/* ── the same weaker reading for DELETE /:id/schedule/:sid: shop B cancels shop A's parked change by its id → exactly what an unknown id answers (200, cancelled:false), and shop A's own cancel answers true ── */
const CANCEL_ROUTE = 'DELETE ' + MOUNT + '/:id/schedule/:sid';
/** the stand-in db: the UPDATE cancels a row only for a statement that names shop A as the owner (as WHERE entity_id = $2 and RLS would) */
const cancelFor = (planted) => (sql, params) => (planted && /UPDATE catalogue_item_schedule/.test(sql) && (params || [])[1] === OWNER.identity_id ? { rows: [], rowCount: 1 } : null);
async function checkCancelIds(port) {
  console.log(String.fromCharCode(10) + '-- signed in as another shop: cancelling a foreign parked change answers as an unknown one (S35, weaker reading: this route answers 200 cancelled:false, not 404) --');
  const schema = sources().schema;
  const was = schema.hasTable;
  schema.hasTable = async () => true;
  const play = async (who, planted) => {
    Object.assign(lab.world, { realAuth: false, who: who === 'owner' ? OWNER : STRANGER, asKey: false, db: 'ok', sqlRows: cancelFor(planted), jsonThrows: false, noCustomer: false });
    return lab.send(port, 'DELETE', MOUNT + '/' + PARTY + '/schedule/' + PARTY);
  };
  try {
    const sentence = await FOREIGN.sameAsUnknownCase(play);
    check(CANCEL_ROUTE + ": another shop's parked change answers byte for byte as an unknown one, and the owner cancels its own", sentence === null, sentence);
    const bite = await FOREIGN.biteCase(play, FOREIGN.sameAsUnknownCase);
    check(CANCEL_ROUTE + ': the case can FAIL (a store that ignores the owner is caught)', bite === null, bite);
    return sentence === null ? { [CANCEL_ROUTE]: { foreign_id_404: true } } : {};
  } finally {
    schema.hasTable = was;
  }
}
const isScheduleRoute = (route) => route === SCHEDULE_ROUTE || route === CANCEL_ROUTE;
const scheduleEvidenceOnDisk = () => FOREIGN.evidenceOf(EVIDENCE_FILE, isScheduleRoute);
/* ── Slice 1 (critic 6 Nov, class C): the foreign-id world of the three item-id writes whose store call is entity-scoped (catwrite.patchItems / the media read): shop A holds the item,
   shop B asks for it (the stand-in answers the row only to a statement that names shop A) → exactly the unknown id's 404 ── */
const WRITE_STRANGER = { identity_id: '33333333-3333-4333-8333-333333333333', identity_type: 'entity', display_name: 'Another shop' };
const HELD_ROUTES = [
  ['PUT ' + MOUNT + '/:id/status', 'PUT', '/status', { status: 'unavailable' }],
  ['PUT ' + MOUNT + '/:id/availability', 'PUT', '/availability', { qty: 3 }],
  ['POST ' + MOUNT + '/:id/media', 'POST', '/media', { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }]
];
const heldItem = () => ({ item_id: PARTY, entity_id: OWNER.identity_id, is_active: true, schema_id: null, item_data: { name: 'Tea', unit: 'kg', price: { amount: 10, currency: 'INR' } } });
async function checkForeignIds(port) {
  console.log('-- signed in as another shop: a foreign item id answers exactly as an unknown one (S35) --');
  const recording = FOREIGN.recorder();
  const cases = HELD_ROUTES.map(([route, method, tail, body]) => ({
    route,
    play: async (who, planted) => {
      Object.assign(lab.world, { realAuth: false, who: who === 'owner' ? OWNER : WRITE_STRANGER, asKey: false, db: 'ok', jsonThrows: false, noCustomer: false, sqlRows: (sql, params) => (planted && /catalogue_items/.test(sql) && params.includes(OWNER.identity_id) ? { rows: [heldItem()], rowCount: 1 } : null) });
      return lab.send(port, method, MOUNT + '/' + PARTY + tail, body);
    }
  }));
  const failures = await FOREIGN.runCases(cases, recording.record);
  failures.forEach((sentence) => check('foreign id: ' + sentence, false));
  check('foreign id: ' + HELD_ROUTES.length + ' item-id writes answer a foreign id exactly as an unknown id (404, same body) and the own id is not a 404', failures.length === 0, failures);
  return recording.proved();
}
const heldByThisWorld = (route) => HELD_ROUTES.some((one) => one[0] === route);

process.on('unhandledRejection', (failure) => console.log('  (unhandled rejection: ' + String(failure && failure.message).slice(0, 80) + ')'));
(async () => {
  if (lab.flagValue('--freeze')) return lab.freeze(lab.flagValue('--freeze'));
  lab.installStubs();
  const router = require(path.join(HERE, 'routes', 'products.js'));
  const routes = lab.routesOf(router, MOUNT);
  const server = lab.appOf([{ mount: MOUNT, router }]).listen(0);
  const recording = {};
  const capturing = lab.flagValue('--capture') || lab.flagValue('--compare');
  const allowed = capturing ? () => [] : contractModule().allowedStatuses();
  const scenarios = lab.scenariosOf(routes, WORLDS, scenes.extras({ PARTY, OWNER, STAFF, SECRET_SQL, raising, answering, firstOf }), {});
  const tested = await lab.checkRoutes(server.address().port, scenarios, recording, allowed, sources);
  checkWithdrawnShop(recording);
  const scheduleHeld = Object.assign(await checkScheduleIds(server.address().port), await checkCancelIds(server.address().port));
  const scheduleProved = Object.fromEntries(Object.keys(scheduleHeld).sort().map((route) => [route, scheduleHeld[route]])); /* the order the evidence file keeps */
  const foreignProved = await checkForeignIds(server.address().port);
  server.close();
  const allowed200 = checkAllowList(recording);
  if (lab.flagValue('--capture')) {
    fs.writeFileSync(lab.flagValue('--capture'), JSON.stringify(recording, null, 1));
    console.log('captured ' + Object.keys(recording).length + ' answers over ' + Object.keys(routes).length + ' routes');
    process.exit(0);
  }
  if (lab.flagValue('--compare')) {
    lab.compare(lab.flagValue('--compare'), recording);
    process.exit(0);
  }
  checkWords();
  checkCodesRegistered();
  checkKitWidening();
  checkContractShape(routes);
  await checkChainsAgree();
  const legacy = JSON.parse(fs.readFileSync(lab.legacyFile, 'utf8')).routes;
  const frozen = Object.keys(legacy).filter(lab.mine).reduce((sum, route) => sum + legacy[route].answers.length, 0);
  check('every refusal recorded before the sweep is replayed against the code: ' + frozen + ' answers, each once, byte for byte', frozen > 100, frozen);
  check('a caller who is not signed in is refused with 401 on every route that asks for sign-in', Object.keys(recording).filter((key) => key.endsWith('|signed-out')).every((key) => recording[key].status === 401 || /media/.test(key)));
  check('a 500 never says its cause: no answer of any route carries the database text', Object.values(recording).every((one) => !JSON.stringify(one.body || {}).includes('vault')));
  const coverage = lab.coverageOf(tested);
  const onDisk = JSON.parse(fs.readFileSync(TESTED_FILE, 'utf8'));
  const mine = Object.fromEntries(Object.keys(onDisk).filter(lab.mine).sort().map((route) => [route, onDisk[route]]));
  if (lab.argv.includes('--write')) {
    const others = Object.fromEntries(Object.keys(onDisk).filter((route) => !lab.mine(route)).map((route) => [route, onDisk[route]]));
    const merged = Object.assign(others, coverage);
    fs.writeFileSync(TESTED_FILE, JSON.stringify(Object.fromEntries(Object.keys(merged).sort().map((route) => [route, merged[route]])), null, 1) + '\n');
    writeAllowList(allowed200);
    FOREIGN.writeEvidence(EVIDENCE_FILE, isScheduleRoute, scheduleProved);
    FOREIGN.writeEvidence(EVIDENCE_FILE, heldByThisWorld, foreignProved);
  } else {
    check('docs/contracts/api-hardening-evidence-areas.json says foreign_id_404 for exactly the item-id writes that held here', sameValue(FOREIGN.evidenceOf(EVIDENCE_FILE, heldByThisWorld), foreignProved), foreignProved);
    check('docs/contracts/api-hardening-evidence-areas.json says output_allowlist for exactly the products routes whose 200 held closed here', sameValue(allowListEvidenceOnDisk(), allowed200), { onDisk: Object.keys(allowListEvidenceOnDisk()).length, held: Object.keys(allowed200).length });
    check('docs/contracts/api-hardening-evidence-areas.json says foreign_id_404 for the schedule list exactly when it held here', sameValue(scheduleEvidenceOnDisk(), scheduleProved), { onDisk: scheduleEvidenceOnDisk(), held: scheduleProved });
    check('docs/contracts/api-error-tests.json lists exactly the statuses these scenarios cover for routes/products.js', sameValue(mine, coverage), { onDisk: Object.keys(mine).length, covered: Object.keys(coverage).length });
  }
  console.log('\n  ' + lab.count.passed + ' checks, ' + lab.count.failed + ' failed');
  process.exit(lab.count.failed ? 1 : 0);
})();
