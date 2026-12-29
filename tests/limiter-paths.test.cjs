/**
 * tests/limiter-paths.test.cjs — M07 (IAM §35): EVERY PUBLIC DOOR HAS A LIMITER.
 *
 * An INVENTORY, not a spot check. The REAL server.js is loaded (database stubbed, listen() made a no-op), its Express router
 * stacks are walked, and every route reachable with NO credential middleware in front of it is listed. Each one must have
 * a rate limiter of its own in front of it. The blanket /api limiter (500 per 15 min) does NOT count: it is a floor for
 * the whole API, far too wide to blunt OTP / code guessing.
 *
 * "Public" here means: no auth middleware in the chain (middleware/auth, customerAuth, requireScope, admin, ...).
 * A route that authenticates INSIDE its handler (till pair/claim, ctp deliver) looks public from the outside — and is.
 *
 * Run: node tests/limiter-paths.test.cjs · no network, no DB.
 */
'use strict';
const path = require('path');
const assert = require('assert');
const Module = require('module');
const API = path.join(__dirname, '..');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-secret-for-limiter-paths';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

/* ── database: nothing answers (the one stub, tools/load-app.cjs) ────────────────────────────────────────────── */
const { stubDatabase, loadApp, leavesOf } = require(path.join(API, 'tools', 'load-app.cjs'));
stubDatabase();

/* ── tag every limiter the code builds, so the walk can tell a limiter from any other middleware ─────────────── */
const rlPath = require.resolve('express-rate-limit', { paths: [API] });
const realRL = require(rlPath);
const factory = (realRL.rateLimit || realRL);
const tagged = function (opts) { const fn = factory(opts); fn.__limiter = opts || {}; return fn; };
Object.assign(tagged, realRL);
tagged.rateLimit = tagged; tagged.default = tagged;
require.cache[rlPath].exports = tagged;

/* ── server.js, without listening (tools/load-app.cjs) ───────────────────────────────────────────────────────── */
const app = loadApp();

const isGlobal = (fn) => !!fn.__limiter && /Please try again in 15 minutes|asked for a lot in a short time|Too many requests from this network/.test(JSON.stringify(fn.__limiter.message || ""));   // the blanket /api ones: per person (api-global) and per address (api-ip-ceiling), T-F-02
const GUARD_NAME = /^(auth|customerAuth|requireScope|admin|requireAdmin|authenticate|verifyToken|requireAuth|authed|requireRole)$/;
const guardish = (fn) => fn.__guard || GUARD_NAME.test(fn.name || '');

/** every leaf route, with the ordered middleware in front of it: [{method, path, chain:[fn...]}] (the walk is tools/load-app.cjs leavesOf) */
const leaves = leavesOf(app);

/* a chain entry is either a bare fn (route-level) or a {fn, mount} wrapper (use-level) */
const norm = (e) => (typeof e === 'function' ? { fn: e, always: true } : e);
const covers = (e, p) => e.always || e.layer.match(p.slice(e.prefix.length) || '/') === true;
function limitersFor(leaf) {
  return leaf.chain.map(norm).filter((e) => e.fn.__limiter && covers(e, leaf.path)).filter((e) => !isGlobal(e.fn));
}
function guardedBy(leaf) {
  return leaf.chain.map(norm).some((e) => guardish(e.fn) && covers(e, leaf.path));
}

/* ── the two doors that are public and deliberately without a limiter, each with its reason ───────────────────── */
const EXEMPT = {
  'OPTIONS *': 'the CORS preflight — carries no body and reaches no handler of ours',
  'GET /health': 'the platform health probe — throttling it would make a busy hour look like an outage',
};

let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); }
  catch (e) { console.log("  FAIL " + what + " :: " + e.message); process.exitCode = 1; } };

const doors = leaves.filter((l) => !guardedBy(l));
const key = (l) => l.method + ' ' + l.path;
const maxOf = (l) => limitersFor(l).map((e) => e.fn.__limiter.max);
const find = (m, p) => leaves.find((l) => l.method === m && l.path === p);

console.log('— public doors (no credential middleware), and the limiter in front of each —');
doors.forEach((l) => console.log('   ' + key(l).padEnd(58) + (EXEMPT[key(l)] ? 'exempt' : 'limit ' + maxOf(l).join(' + '))));
console.log('   ' + doors.length + ' public doors of ' + leaves.length + ' routes');

it('the walk found the doors it must find (a walk that finds nothing would pass everything)', () => {
  assert.ok(leaves.length > 300, 'only ' + leaves.length + ' routes walked');
  ['POST /api/till/pair/claim', 'POST /api/signin/ask', 'POST /api/signin/verify', 'GET /api/actors/check-login',
   'POST /api/catalogue/:bridge_id/login/verify', 'POST /api/entities/register', 'POST /api/actors/login']
    .forEach((k) => assert.ok(doors.some((l) => key(l) === k), k + ' not found as a public door'));
});

it('every public door has a limiter of its own in front of it (the blanket /api one does not count)', () => {
  const bare = doors.filter((l) => !EXEMPT[key(l)] && !limitersFor(l).length).map(key);
  assert.deepStrictEqual(bare, [], 'public doors with no limiter: add one in server.js (auth-type: authLimiter; reads: publicLimiter)');
});

it('the exemptions are real doors (a stale exemption would quietly permit whatever takes that path next)', () => {
  Object.keys(EXEMPT).forEach((k) => assert.ok(doors.some((l) => key(l) === k), k + ' is no longer a public door'));
});

it('device pairing, key@Name lookup and storefront sign-in sit behind the STRICT auth budget (<= 30 per 15 min)', () => {
  ['POST /api/till/pair/claim', 'POST /api/catalogue/:bridge_id/login/verify',
   'POST /api/signin/ask', 'POST /api/signin/verify', 'POST /api/signin/pin', 'POST /api/entities/register',
   'POST /api/entities/verify', 'POST /api/actors/login', 'POST /api/actors/set-pin'].forEach((k) => {
    const [m, p] = [k.split(' ')[0], k.slice(k.indexOf(' ') + 1)];
    const l = find(m, p); assert.ok(l, k + ' not found');
    assert.ok(limitersFor(l).some((e) => e.fn.__limiter.max <= 30 && e.fn.__limiter.windowMs === 15 * 60 * 1000), k + ' has no strict limiter: ' + maxOf(l));
  });
});

it('check-login has its OWN 120 per 15 min limiter and is NOT on the shared auth budget', () => {
  const l = find('GET', '/api/actors/check-login'); assert.ok(l);
  const ls = limitersFor(l).map((e) => e.fn.__limiter);
  assert.strictEqual(ls.length, 1, 'expected exactly one limiter: ' + maxOf(l));
  assert.ok(ls[0].max === 120 && ls[0].windowMs === 900000);
  const ask = limitersFor(find('POST', '/api/signin/ask'))[0];
  assert.notStrictEqual(limitersFor(l)[0].fn, ask.fn, 'check-login shares the auth limiter instance');
});

it('limits that already existed are unchanged: auth 30/15min, catalogue 60/15min, assist 40/15min, services 240/min', () => {
  const lim = (m, p) => limitersFor(find(m, p)).map((e) => e.fn.__limiter);
  assert.ok(lim('POST', '/api/signin/ask').some((o) => o.max === 30 && o.windowMs === 900000));
  assert.ok(lim('POST', '/api/catalogue/:bridge_id/order/start').some((o) => o.max === 60 && o.windowMs === 900000));
  assert.ok(lim('POST', '/api/assist').some((o) => o.max === 40 && o.windowMs === 900000));
  assert.ok(lim('GET', '/api/offers/kinds').some((o) => o.max === 240 && o.windowMs === 60000));
  assert.ok(lim('POST', '/api/ctp/deliver').some((o) => o.max === 120 && o.windowMs === 60000));
});

it('SEC audit 2026-11-16: order/start and support/start have a per-CONTACT cool-down - one code per contact a minute, the same key from any address, a different contact its own', () => {
  for (const p of ['/api/catalogue/:bridge_id/order/start', '/api/catalogue/:bridge_id/support/start']) {
    const cool = limitersFor(find('POST', p)).map((e) => e.fn.__limiter).find((o) => o.max === 1 && o.windowMs === 60000);
    assert.ok(cool, p + ' has no one-per-minute contact cool-down');
    const req = (ip, phone, bridge) => ({ ip, path: p.replace(':bridge_id', bridge || 'shop1').replace('/api/catalogue', ''), params: { bridge_id: bridge || 'shop1' }, body: { phone } });
    assert.strictEqual(cool.keyGenerator(req('1.1.1.1', '+91 98400 11111')), cool.keyGenerator(req('9.9.9.9', '9840011111')), 'the same phone from another address is the same key');
    assert.notStrictEqual(cool.keyGenerator(req('1.1.1.1', '9840011111')), cool.keyGenerator(req('1.1.1.1', '9840022222')), 'another contact has its own');
    assert.strictEqual(cool.skip(req('1.1.1.1', 'junk')), true, 'a contact that does not parse is not counted');
  }
  const a = limitersFor(find('POST', '/api/catalogue/:bridge_id/order/start')).map((e) => e.fn.__limiter).find((o) => o.max === 1);
  const b = limitersFor(find('POST', '/api/catalogue/:bridge_id/support/start')).map((e) => e.fn.__limiter).find((o) => o.max === 1);
  assert.strictEqual(a, b, 'one limiter, used by both doors - no second one');
});

it('signed-in traffic is not throttled by the new limiters: renew / logout / sessions stay outside the auth budget', () => {
  ['POST /api/signin/renew', 'POST /api/signin/logout'].forEach((k) => {
    const l = find(k.split(' ')[0], k.split(' ')[1]);
    if (l) assert.ok(!limitersFor(l).length, k + ' must not carry a limiter: ' + maxOf(l));
  });
  const OWN = ['/api/test/trouble/count', /* a signed-in door of test shops with its OWN per-business budget (lib/rate-limit namedLimiter, 30 a minute; routes/test-trouble.js) */ '/api/network/firm-invites',/* firm-connect-1138: the owner's invitation mail has its own 10 / 15 min per login (lib/own-limiters.js) */ '/api/books/year/:fy/reopen', '/api/books/periods/:fy/:p/reopen', /* rate_limited: the two reopens have their own 10 a minute per business (routes/books.js reopenLimiter) */ '/api/chits/jobs/open', '/api/chits/holds', '/api/chits/my-work', '/api/chits/hand-over-all', '/api/crm/followups', /* API-1118-REPORTED: signed-in doors with their OWN per-business budget (lib/rate-limit namedLimiter: 120, 120 per person, 30, 30 a minute) */ /* ASSIGN-1 + column 16: a signed-in door with its OWN limiter (10 a minute per business, routes/chits-jobs.js), by design */ '/api/till', '/api/offers', '/api/pricing', '/api/invoice', '/api/integrations', '/api/products', '/api/ctp', '/api/assist', '/api/governance/ai-draft', '/api/connectors/reissue-code', '/api/connectors/:actorId/erp-test', '/api/catalogue', '/deliver', '/query'];
  const guarded = leaves.filter((l) => guardedBy(l) && !OWN.some((p) => l.path === p || l.path.startsWith(p + '/')));
  const M06 = ['POST /api/signin/pin', 'POST /api/actors/set-pin', 'PUT /api/session/pin', 'POST /api/session/pin/remove', 'POST /api/session/unlock', /* OWNER-LOCK: the screen-lock PIN doors, signed in but PIN-guessing (20 a minute per token) */ 'POST /api/signin/provider/link/start', 'DELETE /api/signin/provider/links/:link_id', /* SEC-112 connect: re-proof doors (PIN or code guesses) */   // signed-in but PIN-guessing doors: M06 put them in authLimiter on purpose
    'POST /api/channels/:id/approve', 'POST /api/channels/:id/template-approve', 'POST /api/channels/:id/revoke',
    'POST /api/network/connections']; /* NET-131, cb-security: an ask that named nobody tells a caller which names are unknown, so it has a day's budget of 30 per business (lib/own-limiters); this ONE door, no other connection door */   // R2-09: platform-key doors (x-cb-admin-key guesses), no signed-in user; they share the sign-in budget on purpose
  const newlyLimited = guarded.filter((l) => !M06.includes(key(l))).filter((l) => limitersFor(l).some((e) => e.fn.__limiter.max <= 30 || /Too many attempts/.test(JSON.stringify(e.fn.__limiter.message || ''))));
  assert.deepStrictEqual(newlyLimited.map(key), [], 'a signed-in route sits behind a strict public limiter');
});

/* ── SEC-79 / SEC-82 / SEC-84 ─────────────────────────────────────────────────────────────────────────────────── */
const jwt = require('jsonwebtoken');
const { callerKey } = require(path.join(API, 'lib', 'limiter-key'));
const fakeReq = (headers, ip) => ({ headers, ip: ip || '203.0.113.9' });

it('SEC-79 · rotating an invented header does not earn a fresh bucket (same IP, same key)', () => {
  const a = callerKey(fakeReq({ 'x-api-key': 'made-up-1' })), b = callerKey(fakeReq({ 'x-api-key': 'made-up-2' }));
  const c = callerKey(fakeReq({ authorization: 'Bearer anything-else' })), d = callerKey(fakeReq({}));
  assert.ok(a === b && b === c && c === d && /^ip:/.test(a), [a, b, c, d].join(' | '));
  assert.notStrictEqual(a, callerKey(fakeReq({}, '203.0.113.10')), 'a different address is a different bucket');
});

it('SEC-79 · a token whose signature verifies keeps its own bucket (shared shop Wi-Fi is not one bucket)', () => {
  const tok = (jti) => jwt.sign({ identity_id: 'ent-1', identity_type: 'entity', jti }, process.env.JWT_SECRET, { algorithm: 'HS256' });
  const k1 = callerKey(fakeReq({ authorization: 'Bearer ' + tok('j1') })), k1b = callerKey(fakeReq({ 'x-api-key': tok('j1') }));
  assert.strictEqual(k1, k1b, 'Bearer and X-Api-Key of one token are one bucket');
  assert.notStrictEqual(k1, callerKey(fakeReq({ authorization: 'Bearer ' + tok('j2') })));
  const forged = jwt.sign({ identity_id: 'ent-1', jti: 'j1' }, 'not-the-secret', { algorithm: 'HS256' });
  assert.ok(/^ip:/.test(callerKey(fakeReq({ authorization: 'Bearer ' + forged }))), 'a forged token falls back to the address');
});

it('SEC-79 · no limiter in the code keys on the raw header any more', () => {
  ['server.js', 'routes/till.js'].forEach((f) => assert.ok(!require('fs').readFileSync(path.join(API, f), 'utf8').includes("req.headers.authorization || req.ip"), f + ' still keys on the raw header'));
});

it('SEC-84 · every limiter in server.js sends the standard RateLimit headers, and Retry-After is exposed to browsers', () => {
  const src = require('fs').readFileSync(path.join(API, 'server.js'), 'utf8');
  const made = src.split('rateLimit({').length - 1, withStd = src.split('standardHeaders: true').length - 1;
  assert.ok(made >= 7 && made === withStd, made + ' limiters, ' + withStd + ' with standardHeaders');
  const at = src.indexOf('exposedHeaders: ['), exposed = src.slice(at, src.indexOf(']', at));
  ['Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'].forEach((h) => assert.ok(exposed.includes("'" + h + "'"), h + ' not exposed'));
});

const http = require('http');
const get = (port, p) => new Promise((resolve, reject) => http.get({ port, path: p }, (r) => { r.resume(); r.on('end', () => resolve(r)); }).on('error', reject));
(async () => {
  const srv = http.createServer(app).listen(0);
  const port = srv.address().port;
  try {
    const open = await get(port, '/api/openapi.json');
    it('SEC-84 · a public door answers with RateLimit-Limit / -Remaining / -Reset', () => {
      ['ratelimit-limit', 'ratelimit-remaining', 'ratelimit-reset'].forEach((h) => assert.ok(open.headers[h], h + ' missing'));
      assert.strictEqual(open.headers['ratelimit-limit'], '240');
    });
    const refused = await get(port, '/api/people');
    it('SEC-82 · a 401 carries WWW-Authenticate', () => {
      assert.strictEqual(refused.statusCode, 401);
      assert.ok(/^Bearer /.test(refused.headers['www-authenticate'] || ''), String(refused.headers['www-authenticate']));
    });
    const missing = await get(port, '/api/no-such-door');
    it('SEC-82 · a non-401 answer does not carry it', () => assert.ok(missing.statusCode !== 401 && !missing.headers['www-authenticate']));
  } finally { srv.close(); }

  /* ── the five decisions on a connection: ONE budget of their own, per business; the ask keeps its own ─────────── */
  const DECIDE = ['approve', 'decline', 'suspend', 'resume', 'disconnect'];
  const chainOf = (p) => find('POST', p).chain.map(norm).map((e) => e.fn);
  const decideOf = (a) => chainOf('/api/network/connections/:id/' + a).filter((fn) => fn.limiterName === 'network-connection-decisions');
  const shared = decideOf('approve')[0];
  const askOwn = chainOf('/api/network/connections').find((fn) => fn.limiterName === 'api-network-connection-asks');
  it('approve, decline, suspend, resume and disconnect carry ONE budget of 60 a minute, and the ask does not', () => {
    assert.ok(shared, 'approve has no budget of its own');
    DECIDE.forEach((a) => assert.deepStrictEqual(decideOf(a), [shared], a + ' does not share it'));
    assert.deepStrictEqual(shared.limiterBudget, { windowMs: 60000, max: 60 });
    assert.ok(askOwn && !chainOf('/api/network/connections').includes(shared), 'the ask is counted with the decisions');
    DECIDE.forEach((a) => assert.ok(!chainOf('/api/network/connections/:id/' + a).includes(askOwn), a + ' passes the ask budget'));
  });
  const express = require(require.resolve('express', { paths: [API] }));
  const mini = express();
  const asBusiness = (req, res, next) => { req.identity = { identity_id: 'seat-' + req.query.business, parent_entity_id: req.query.business }; next(); };
  mini.get('/decide', asBusiness, shared, (req, res) => res.end('ok'));
  mini.get('/ask', asBusiness, askOwn, (req, res) => res.end('ok'));
  const small = http.createServer(mini).listen(0);
  try {
    const at = small.address().port;
    const answers = [];
    for (let i = 0; i < 61; i++) answers.push((await get(at, '/decide?business=one')).statusCode);
    const other = await get(at, '/decide?business=two');
    const ask = await get(at, '/ask?business=one');
    it('the sixty-first decision of a business in a minute is refused (429); the sixty before it are not', () => {
      assert.deepStrictEqual(answers.slice(0, 60).filter((s) => s !== 200), []);
      assert.strictEqual(answers[60], 429);
    });
    it('another business is not touched by it', () => assert.strictEqual(other.statusCode, 200));
    it('the ask of that business still has its own whole budget', () => {
      assert.strictEqual(ask.statusCode, 200);
      assert.strictEqual(Number(ask.headers['ratelimit-remaining']), Number(ask.headers['ratelimit-limit']) - 1);
    });
  } finally { small.close(); }
  console.log('  ' + pass + ' checks');
  process.exit(process.exitCode || 0);
})();

