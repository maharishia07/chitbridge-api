// @guard
'use strict';
/**
 * books-may.test.cjs — GUARD (REQ-ACTION-GRANT, docs PR #170): what the screen offers is what the gate allows, for the 22 actions of the five circle screens.

 *
 * OWNS      the 22 keys of lib/books-may.js ACTIONS · that every seat gets the same keys with a sentence · that `ok` equals the SEAT-MATRIX cell for the four shop seats (owner, accountant, counter, viewer)
 *           and the acting firm seats (adviser, auditor: writes refused, the auditor's writes HIDDEN) · that routes/books.js `owner` and routes/books-grants.js call the SAME predicate (not a copy)
 *           · that GET /api/books/may refuses an unknown screen or key with 422 INVALID_INPUT. (no database and no look: tests/books-may-http.test.cjs, over HTTP).
 * CALLED BY scripts/guards-list-1.cjs
 * FLOW      seat fixtures (tools/seat-matrix.cjs SEATS) → lib/books-may.mayMap → compared with matrix.cellOf(chainOf(routes/books.js)) → fail on any difference
 * CARD      28-platform-and-operations/api-standard
 *
 *   node tests/books-may.test.cjs
 */
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const fs = require('fs');
const path = require('path');
const matrix = require('../tools/seat-matrix.cjs');
const may = require('../lib/books-may');
const contract = require('../lib/books-contract');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const chains = matrix.chainOf(read('routes/books.js'));
let failed = 0, passed = 0;
const check = (ok, text) => { if (ok) passed++; else { failed++; console.log('  FAIL ' + text); } };

const EXPECTED = [
  'GET /assets', 'POST /assets', 'POST /assets/:id/dispose', 'POST /assets/:id/method', 'GET /assets/:id/missed-years', 'POST /assets/:id/missed-years', 'POST /depreciation/run', 'GET /depreciation/schedule',
  'GET /recurring', 'POST /recurring', 'PATCH /recurring/:id', 'DELETE /recurring/:id', 'POST /recurring/:id/post', 'POST /recurring/:id/skip', 'POST /accruals', 'POST /accruals/:ref/reverse',
  'GET /api/books-grants', 'POST /api/books-grants', 'PATCH /api/books-grants/:id', 'POST /api/books-grants/:id/revoke', 'GET /api/books-grants/log',
  'POST /gst/close', 'POST /gst/pay', 'POST /periods/:fy/:p/:act',
  'POST /accounts'
];
check(JSON.stringify(Object.keys(may.ACTIONS).sort()) === JSON.stringify(EXPECTED.slice().sort()), 'ACTIONS holds exactly the 22 keys of the five screens (section 3 of REQ-ACTION-GRANT)');

/* the shop's seats, from the matrix's own fixtures; the firm seats are the acting header the grant front validates */
const seats = Object.fromEntries(matrix.SEATS.map((s) => [s.key, s.req]));
const acting = (role) => ({ api_key: null, identity: { identity_type: 'entity' }, headers: { 'x-books-for': 'member-1', 'x-books-role': role } });
const everySeat = Object.assign({ adviser: acting('adviser'), auditor: acting('auditor') }, seats);

/* 1. every seat gets the same keys; a refusal always carries a sentence (nothing is left to the web to invent) */
for (const [name, req] of Object.entries(everySeat)) {
  const map = may.mayMap(req, EXPECTED);
  check(JSON.stringify(Object.keys(map).sort()) === JSON.stringify(EXPECTED.slice().sort()), name + ': the same 22 keys');
  for (const key of EXPECTED) {
    const a = map[key];
    check(a && typeof a.ok === 'boolean' && typeof a.show === 'boolean', name + ' ' + key + ': { ok, show } booleans');
    check(a.ok || (typeof a.why === 'string' && a.why.length > 0), name + ' ' + key + ': a refusal carries its sentence');
    check(a.depends === undefined || a.depends === true, name + ' ' + key + ': depends is true or absent, never a string');
  }
}

/* 2. the four shop seats: ok equals the SEAT-MATRIX cell (the same predicates the gates use) */
for (const seat of ['owner', 'accountant', 'counter', 'viewer']) {
  for (const key of EXPECTED.filter((k) => !k.includes('/api/'))) {
    const chain = chains[key] || (contract.ROUTES[key] && contract.ROUTES[key].gates);
    check(!!chain, key + ': a gate chain exists in routes/books.js or the books contract');
    const cell = chain ? matrix.cellOf(chain, seats[seat]) : null;
    check(may.mayOf(key, seats[seat]).ok === (cell === true), seat + ' ' + key + ': may.ok equals the matrix cell (' + String(cell) + ')');
  }
}
/* C-11: the staff accountant (S2) is refused the asset register and the accruals, every action greyed with the sentence, and its write is not offered live */
for (const key of ['GET /assets', 'POST /assets', 'POST /depreciation/run', 'GET /recurring', 'POST /recurring', 'POST /gst/close', 'POST /periods/:fy/:p/:act']) {
  const a = may.mayOf(key, seats.accountant);
  check(a.ok === false && a.show === true && a.why === 'Only the owner may do this.', 'C-11/C-13 S2 ' + key + ': greyed with "Only the owner may do this."');
}
check(Object.keys(may.ACTIONS).every((k) => may.mayOf(k, seats.owner).ok === true), 'the owner may every one of the 22');

/* 3. who can see my books: the shop's own seats never draw the owner's acts (C-12); GET is open to a person who may use a grant */
for (const key of ['POST /api/books-grants', 'PATCH /api/books-grants/:id', 'POST /api/books-grants/:id/revoke', 'GET /api/books-grants/log']) {
  for (const seat of ['accountant', 'counter', 'viewer']) {
    const a = may.mayOf(key, everySeat[seat]);
    check(a.ok === false && a.show === false && a.why === may.MEMBER_WORDS, 'C-12 ' + seat + ' ' + key + ': refused and not drawn (a firm seat can never give access)');
  }
  check(may.mayOf(key, seats.owner).ok === true, 'owner ' + key);
}
/* B: the grants routes sit outside the grant front, so the route asks the REAL caller whatever X-Books-For says, and so does the answer (an acting adviser is not greyed on a read the server allows) */
check(may.mayOf('GET /api/books-grants', everySeat.adviser).ok === may.mayOf('GET /api/books-grants', { api_key: null, identity: everySeat.adviser.identity }).ok, 'B: an acting adviser asking about GET /api/books-grants is answered as the real caller, not greyed by the header');
const front = require('../middleware/books-grant');
for (const seat of ['accountant', 'counter', 'viewer']) {
  const reads = ['adviser', 'auditor'].some((role) => front.mayUseGrant(seats[seat], role));
  check(may.mayOf('GET /api/books-grants', seats[seat]).ok === reads, seat + ': GET /api/books-grants ok equals mayUseGrant (the gate ownerOrGrantUser), so the screen reads the answer, never a role');
}

/* 4. the acting firm seats: the adviser's writes are refused but drawn (grey), the read-only auditor's writes are not drawn (W15-71); the adviser READS the owner-only registers (A1, A5, B1) */
for (const key of EXPECTED.filter((k) => k.startsWith('POST') || k.startsWith('PATCH') || k.startsWith('DELETE')).filter((k) => !k.includes('/api/') && k !== 'POST /accounts')) {
  const adv = may.mayOf(key, everySeat.adviser), aud = may.mayOf(key, everySeat.auditor);
  check(adv.ok === false && adv.show === true, 'S3 adviser ' + key + ': greyed, drawn');
  check(aud.ok === false && aud.show === false, 'S4 auditor ' + key + ': not drawn');
}
for (const key of ['GET /assets', 'GET /depreciation/schedule', 'GET /recurring']) {
  check(may.mayOf(key, everySeat.adviser).ok === true, 'S3 adviser ' + key + ': the server lets it READ (the web hid it behind a role test)');
  check(may.mayOf(key, everySeat.auditor).ok === false, 'S4 auditor ' + key + ': refused (held back for the auditor)');
}

/* a new bank account: the owner alone is offered it; nobody else sees a button, and ok is the route gate's own answer */
const branchManager = { api_key: null, identity: { identity_type: 'actor', parent_entity_id: 'shop', role: 'manager', branch_id: 'branch-1' }, headers: {} };
const own = may.mayOf('POST /accounts', seats.owner);
check(own.ok === true && own.show === true && own.why === null, 'owner POST /accounts: may, and drawn');
for (const [name, req] of Object.entries({ accountant: seats.accountant, 'one-branch manager': branchManager, counter: seats.counter, viewer: seats.viewer, adviser: everySeat.adviser, auditor: everySeat.auditor })) {
  const a = may.mayOf('POST /accounts', req);
  check(a.ok === false && a.show === false && a.why === may.OWNER_WORDS, name + ' POST /accounts: refused and not drawn');
}
check(may.mayOf('POST /accounts', branchManager).ok === may.ownerAct(branchManager, 'POST'), 'one-branch manager: the same answer as the route gate');

/* 5. one predicate: the route gates call the table, they do not copy the rule */
check(/function owner\(req, res, next\) \{\s*if \(!booksMay\.ownerAct\(req, req\.method\)\)/.test(read('routes/books.js')), 'routes/books.js owner() calls booksMay.ownerAct (no second copy of the owner rule)');
check(/ownerOnly\(booksMay\.MEMBER_WORDS\)/.test(read('routes/books-grants.js')) && /booksMay\.grantReadAct\(req\)/.test(read('routes/books-grants.js')), 'routes/books-grants.js memberOnly and ownerOrGrantUser use the predicates of lib/books-may');

/* 6. the read: closed schema, 422 INVALID_INPUT for a bad scope (no database and no look: tests/books-may-http.test.cjs) */
const asked = (query, req) => may.answer(query, req || seats.owner);
check(asked({}).status === 422 && asked({}).body.code === 'INVALID_INPUT', 'no screen and no keys: 422 INVALID_INPUT');
check(asked({ screen: 'nope' }).status === 422 && asked({ screen: 'nope' }).body.code === 'INVALID_INPUT', 'an unknown screen: 422 INVALID_INPUT');
check(asked({ keys: 'POST /nothing' }).status === 422, 'an unknown key: 422');
check(asked({ screen: 'assets', extra: '1' }).status === 422, 'an unknown query key: 422 (strict_input)');
const assets = asked({ screen: 'assets' });
check(assets.status === 200 && Object.keys(assets.body.may).sort().join() === may.SCREENS.assets.slice().sort().join(), 'screen=assets answers exactly the asset keys');
check(Object.keys(may.SCREENS).sort().join() === 'access,accruals,assets,bank,bas', 'the five screens are assets, accruals, access, bas, bank');
check(Object.values(may.SCREENS).flat().sort().join() === EXPECTED.slice().sort().join(), 'the screens together hold the 22 keys, none twice');
const routeSource = read('routes/books-may.js');
const booksMayContract = require('../lib/books-may-contract');
check(!!booksMayContract.ROUTES['GET /may'] && /router.openapi/.test(routeSource), 'the contract declares GET /may and the router publishes it (unit-per-rule: one operation, fail-closed on a key; a refusal path is the 422 above)');

console.log(failed ? failed + ' failed, ' + passed + ' passed' : 'books-may: all ' + passed + ' passed');
process.exitCode = failed ? 1 : 0;
