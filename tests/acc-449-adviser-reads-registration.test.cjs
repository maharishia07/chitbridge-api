#!/usr/bin/env node
// @guard
// @type: unit
/**
 * acc-449-adviser-reads-registration.test.cjs — ACC-449 (the owner 14 Dec 2026): a firm seat with a live books grant READS the client's registration (GET /api/governance/country-setup), cut to named keys; every write on it and
 * "add a customer for the client" stay refused, in words.
 * OWNS the proof of the 'registration' delegation area, middleware/books-grant.js refuseElsewhere for it and for /api/crm/walk-ins/add, routes/governance.js's one grant front, and lib/registration-grant-view's allow-list cut.
 * CALLED BY CI. No database, no network. The live-grant proof (the real look, the log row, the same refusals as /api/crm/parties) is tests/acc-449-registration-read.realstack.cjs.
 * CARD 04-network/ACC-176B-ADVISER-REQUIREMENT
 * RED FIRST: with lib/registration-grant-view.js, the area and the door edits undone, every section below fails.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const realAssert = require('assert');
let checks = 0; /* the guard runner counts "N checks" a file prints: every assertion below is one */
const assert = new Proxy(realAssert, { get: (target, name) => (typeof target[name] === 'function' ? (...args) => { checks++; return target[name](...args); } : target[name]) });
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = ''; process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const grant = require('../middleware/books-grant');
const delegation = require('../lib/delegation');
const view = require('../lib/registration-grant-view');
const govRouter = require('../routes/governance');
const ID = '10000000-0000-4000-8000-000000000001';
const REG = '/api/governance/country-setup';
const ROOT = path.join(__dirname, '..');
function run(p, method, headers) {
  const out = { next: false, status: null, body: null };
  const res = { statusCode: 200, status(c) { out.status = c; return this; }, setHeader() {}, set() { return this; }, type() { return this; }, json(b) { out.body = b; return this; }, send(b) { out.body = b; return this; } };
  grant.refuseElsewhere({ path: p, headers: headers || { 'x-books-for': ID }, id: 'r1', method, originalUrl: p, get() { return undefined; } }, res, () => { out.next = true; });
  return out;
}
const said = (o) => JSON.stringify(o.body || {});

/* 1 the one read reaches its route (which holds the grant front); every other method on the exact path is refused read-only with the registration's own sentence */
for (const p of [REG, REG + '/']) {
  assert.strictEqual(run(p, 'GET').next, true, 'GET ' + p + ' reaches its route');
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
    const o = run(p, m);
    assert.strictEqual(o.next, false, m + ' ' + p + ' refused');
    assert.strictEqual(o.status, 403, m + ' ' + p);
    assert.ok(said(o).includes('BOOKS_FOR_READ_ONLY'), m + ' ' + p + ': ' + said(o));
    assert.ok(said(o).includes(view.READ_ONLY_WORDS), m + ' ' + p + ' says the registration sentence, not the parties one: ' + said(o));
  }
}
assert.strictEqual(run(REG, 'PUT', {}).next, true, 'no header: the shop own PUT is untouched');
assert.strictEqual(run(REG, 'GET', {}).next, true, 'no header: the shop own GET is untouched');
assert.ok(!view.READ_ONLY_WORDS.includes('parties'), 'the registration sentence does not talk of parties');

/* 2 the parties still say their own sentence (the helper is shared, the words are per area) */
assert.ok(said(run('/api/crm/parties', 'DELETE')).includes('conversation or a client'), 'the parties sentence is unchanged');

/* 3 the area is EXACT: a longer path, another case, an encoded dash or a doubled slash are no registration read */
assert.strictEqual(delegation.areaOfPath(REG), 'registration');
assert.strictEqual(delegation.areaOfPath(REG + '/'), 'registration');
for (const p of [REG + '/x', REG + '/countries', '/API/GOVERNANCE/COUNTRY-SETUP', '/api/governance/country%2Dsetup', '//api/governance/country-setup', '/api/governance/profile', '/api/governance']) assert.strictEqual(delegation.areaOfPath(p), null, p);
const wrongCase = run('/API/GOVERNANCE/COUNTRY-SETUP', 'GET');
assert.strictEqual(wrongCase.next, false, 'another case is outside the area: refused');
assert.ok(said(wrongCase).includes('BOOKS_FOR_NOT_HERE'), said(wrongCase));
assert.ok(delegation.FIRM_READ_AREAS.has('registration') && delegation.FIRM_READ_AREAS.has('parties') && delegation.FIRM_READ_AREAS.size === 2, 'the read-only areas are the two named');
for (const role of ['adviser', 'auditor']) assert.strictEqual(delegation.grantReaches(role, 'registration'), true, role + ' reaches the registration');
assert.strictEqual(delegation.grantReaches('nobody', 'registration'), false, 'an unknown role reaches nothing');

/* 4 exactly ONE route of the governance router holds the grant front, and it is GET /country-setup; every other route there, with the header, is refused (born closed) */
const fronted = [];
govRouter.stack.filter((layer) => layer.route).forEach((layer) => {
  const full = '/api/governance' + layer.route.path.replace(/:[a-z_]+/g, ID);
  const hasFront = layer.route.stack.some((s) => s.handle === grant);
  Object.keys(layer.route.methods).forEach((m) => {
    const method = m.toUpperCase();
    if (hasFront) fronted.push(method + ' ' + full);
    if (method === 'GET' && full === REG) { assert.ok(hasFront, 'GET /country-setup holds the grant front: with the header and no front it would answer as the firm OWN shop'); return; }
    const o = run(full, method);
    assert.strictEqual(o.next, false, method + ' ' + full + ' must be refused under X-Books-For');
    assert.strictEqual(o.status, 403, method + ' ' + full);
  });
});
assert.deepStrictEqual(fronted, ['GET ' + REG], 'exactly the one listed read holds the grant front');

/* 5 adding a customer for a client: refused in its own plain sentence, on every method; the other CRM paths keep the generic sentence (no wider change) */
for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  for (const p of ['/api/crm/walk-ins/add', '/api/crm/walk-ins/add/']) {
    const o = run(p, m);
    assert.strictEqual(o.next, false, m + ' ' + p + ' refused');
    assert.strictEqual(o.status, 403);
    assert.ok(said(o).includes('BOOKS_FOR_NOT_HERE') && said(o).includes(view.NO_CUSTOMER_WORDS), m + ' ' + p + ': ' + said(o));
  }
}
assert.ok(/customers/i.test(view.NO_CUSTOMER_WORDS) && /Ask the shop/.test(view.NO_CUSTOMER_WORDS), 'the sentence says what to do');
assert.strictEqual(run('/api/crm/walk-ins/add', 'POST', {}).next, true, 'no header: the shop own add is untouched');
for (const p of ['/api/crm/walk-ins', '/api/crm/walk-ins/add/x', '/api/crm/segments']) {
  const o = run(p, 'POST');
  assert.ok(said(o).includes('BOOKS_FOR_NOT_HERE') && !said(o).includes(view.NO_CUSTOMER_WORDS), p + ' keeps the generic sentence: ' + said(o));
}
assert.strictEqual(run('/api/crm/walk-ins/add', 'GET').next, false, 'a GET there is outside every area as before');

/* 6 THE CUT IS AN ALLOW-LIST: the keys the route answers are read FROM ITS SOURCE, each filled with a marker; none but country · tax.registered · tax.number · asked.basis survives, so a key the route gains later fails here until it is judged */
const source = fs.readFileSync(path.join(ROOT, 'routes', 'governance.js'), 'utf8');
const answer = /router\.get\('\/country-setup'[\s\S]*?res\.json\(\{ ([^}]*) \}\);\n  \} catch/.exec(source);
assert.ok(answer, 'the GET answer list is found in routes/governance.js');
const routeKeys = answer[1].split(',').map((part) => part.split(':')[0].trim()).filter(Boolean);
assert.ok(routeKeys.length >= 15 && routeKeys.includes('tax') && routeKeys.includes('country') && routeKeys.includes('asked'), 'the route answers its named keys: ' + routeKeys.join(','));
const hostile = Object.fromEntries(routeKeys.map((key) => [key, 'LEAK_' + key]));
Object.assign(hostile, {
  country: { code: 'AU', name: 'Australia', currency: 'LEAK_country_extra', pack_id: 'LEAK_country_extra' },
  tax: { registered: true, number: '12345678901', scheme: 'LEAK_scheme', registered_on: 'LEAK_on', input_credit: 'LEAK_ic', id: 'LEAK_id', brand_new_key: 'LEAK_new' },
  asked: { basis: 'cash', region: 'LEAK_region', period: 'LEAK_period', basis_ground: 'LEAK_ground', basis_ground_history: ['LEAK_h'], brand_new_key: 'LEAK_new' },
  brand_new_top_key: 'LEAK_top'
});
const cut = view.registrationCut(hostile);
assert.deepStrictEqual(cut, { country: { code: 'AU', name: 'Australia' }, tax: { registered: true, number: '12345678901' }, asked: { basis: 'cash' } }, JSON.stringify(cut));
assert.ok(!JSON.stringify(cut).includes('LEAK'), 'nothing of the rest leaks: ' + JSON.stringify(cut));
assert.deepStrictEqual(Object.keys(cut).sort(), ['asked', 'country', 'tax']);

/* 7 registered: true, false, ABSENT when never said (never false); basis: cash, accrual, unset stays unset; the number is kept whole */
const base = { country: { code: 'IN', name: 'India' }, tax: {}, asked: {} };
assert.strictEqual('registered' in view.registrationCut(Object.assign({}, base, { tax: { registered: null, number: null } })).tax, false, 'null (never said) is absent');
assert.strictEqual('registered' in view.registrationCut(Object.assign({}, base, { tax: { number: '33ABCDE1234F1Z5' } })).tax, false, 'missing is absent');
assert.strictEqual(view.registrationCut(Object.assign({}, base, { tax: { registered: false } })).tax.registered, false, 'an explicit no stays false');
assert.strictEqual(view.registrationCut(Object.assign({}, base, { tax: { registered: true } })).tax.registered, true);
assert.strictEqual(view.registrationCut(Object.assign({}, base, { tax: { registered: 'false' } })).tax.registered === undefined, true, 'a string is not a statement');
assert.strictEqual(view.registrationCut(Object.assign({}, base, { tax: { number: '33ABCDE1234F1Z5' } })).tax.number, '33ABCDE1234F1Z5', 'the tax number is kept whole (a public registry number, no masking)');
assert.strictEqual('number' in view.registrationCut(Object.assign({}, base, { tax: { number: null } })).tax, false, 'no number is absent, not null');
for (const basis of ['cash', 'accrual']) assert.strictEqual(view.registrationCut(Object.assign({}, base, { asked: { basis } })).asked.basis, basis);
for (const basis of [undefined, null, '', 'weekly']) assert.strictEqual('basis' in view.registrationCut(Object.assign({}, base, { asked: { basis } })).asked, false, 'basis ' + String(basis) + ' stays unset');
assert.deepStrictEqual(view.registrationCut({}), { country: {}, tax: {}, asked: {} }, 'an empty profile answers empty objects, never a throw');
assert.deepStrictEqual(view.registrationCut(null), { country: {}, tax: {}, asked: {} }, 'no profile at all');

/* 7b FIN-205: tax.input_credit goes to an ADVISER grant only, exactly true or false; unsaid stays absent, any other value is cut; an auditor grant (or none) reads what it read before */
const creditFor = (value, preset) => view.registrationCut(Object.assign({}, base, { tax: { registered: true, input_credit: value } }), preset).tax;
for (const value of [true, false]) assert.strictEqual(creditFor(value, 'adviser').input_credit, value, 'input_credit ' + value + ' is read by an adviser grant');
for (const value of [undefined, null, '', 'true', 1, 0, 'LEAK_ic']) assert.strictEqual('input_credit' in creditFor(value, 'adviser'), false, 'input_credit ' + String(value) + ' is absent');
for (const preset of ['auditor', undefined, 'ADVISER']) assert.strictEqual('input_credit' in creditFor(true, preset), false, 'preset ' + String(preset) + ' reads no input_credit');
const composition = view.registrationCut(Object.assign({}, base, { tax: { registered: true, scheme: 'composition', input_credit: false } }), 'adviser').tax;
assert.deepStrictEqual(composition, { registered: true, input_credit: false }, 'a composition client: registered, may not claim; the scheme stays cut');
assert.ok(!JSON.stringify(view.registrationCut(hostile, 'adviser')).includes('LEAK'), 'hostile text is still cut for an adviser');
assert.ok(/registrationCut\(setup, req\.identity\.acting_preset\)/.test(source), 'the route passes the live grant preset');

/* 8 the Reports seat is refused by seatRefuses, not by a seat table: the path is not a report pattern, and the three report patterns are the only ones */
assert.strictEqual(grant.listedPattern(REG), null, 'the registration is not a listed books pattern, so a Reports seat (reports only) is refused');
const grantSource = fs.readFileSync(path.join(ROOT, 'middleware', 'books-grant.js'), 'utf8');
const reportLine = /const REPORT_PATTERNS = new Set\(\[([^\]]*)\]\)/.exec(grantSource);
assert.ok(reportLine && !/country|governance|registration/.test(reportLine[1]), 'the registration never enters REPORT_PATTERNS: ' + (reportLine && reportLine[1]));
assert.strictEqual(grant.listedFor('adviser', { method: 'GET', path: '/country-setup', baseUrl: '/api/governance', headers: {} }), true, 'the look lists the read for the adviser');
assert.strictEqual(grant.listedFor('auditor', { method: 'GET', path: '/country-setup', baseUrl: '/api/governance', headers: {} }), true, 'and for the auditor');

/* 9 THE READ WRITES NOTHING AND STAMPS NOTHING under a grant: the profile read has no write verb and no row lock, the route passes none, and a grant GET runs READ ONLY (runStamped) */
const csSource = fs.readFileSync(path.join(ROOT, 'lib', 'country-setup.js'), 'utf8');
const profileFn = /\nasync function profile\(db, entity, opt\) \{[\s\S]*?\n\}\n/.exec(csSource);
assert.ok(profileFn, 'CS.profile is found');
assert.ok(!/\b(INSERT|UPDATE|DELETE)\b|FOR UPDATE|\.save\(|opt\.lock/.test(profileFn[0]), 'CS.profile has no write and takes no lock itself');
const factsFn = /\nasync function facts\(db, entity, opt\) \{[\s\S]*?\n\}\n/.exec(csSource);
assert.ok(factsFn && !/\b(INSERT|UPDATE|DELETE)\b/.test(factsFn[0].replace(/ FOR UPDATE/g, '')) && /opt && opt\.lock \? SQL_GOV \+ ' FOR UPDATE'/.test(factsFn[0]), 'facts locks only when asked (opt.lock), which the GET never passes');
assert.ok(/countrySetup\.profile\(handle, entity_id\)\); \/\* a grant GET runs READ ONLY/.test(source), 'the GET calls CS.profile with no option');
assert.ok(/return reqctx\.runReadOnly\(\(\) => next\(\)\);/.test(grantSource) && /const writesUnderGrant = \(req, grant\) => \(grant\.preset === grants\.ADVISER && adviserWrites\(req\)\)/.test(grantSource), 'a grant request that is not an action door runs READ ONLY');
assert.strictEqual(grant.adviserDoor('GET', REG), null, 'GET /country-setup is not one of the adviser action doors');
const dbSource = fs.readFileSync(path.join(ROOT, 'db', 'index.js'), 'utf8');
assert.ok(/isReadOnly\(\) \? 'BEGIN READ ONLY; SET LOCAL '/.test(dbSource), 'a read-only request opens BEGIN READ ONLY: Postgres itself would refuse a write');

/* 10 the contract and the view say the same thing */
const contractSource = fs.readFileSync(path.join(ROOT, 'lib', 'governance-contract.js'), 'utf8');
assert.ok(/'GET \/country-setup': \{ summary: '[^']*firm seat under a books grant reads only country, tax\.registered, tax\.number and asked\.basis/.test(contractSource), 'the contract row names the grant read');
assert.ok(/an adviser grant also tax\.input_credit/.test(contractSource), 'and that only an adviser grant reads input_credit');
assert.ok(/BOOKS_GRANT_NONE \| BOOKS_GRANT_ENDED/.test(contractSource), 'and its refusals');

console.log('acc-449-adviser-reads-registration: ' + checks + ' checks ok');
