'use strict';
/**
 * tests/bank-posted-pages.realstack.cjs - the posted bank lines of a month are all answered, however many there are (the list was cut at 500 with nothing said),
 * on a REAL Postgres as cb_app (RLS on), through the real routes. 501 lines, then 2,001, each posted from its own bank line.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-posted-pages.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankposted_test_secret_at_least_32_chars';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const EXPECTED = 7; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const RUN = 'bp' + (Date.now() % 1e10).toString(36).padStart(6, '0');
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bp-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function shop() {
  const bridgeId = 'CB' + RUN;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Posted pages ' + RUN, bridgeId.toLowerCase()]);
  const id = identity.identity_id;
  await withEntity(id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, id));
  const own = { identity_id: id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  const on = await call(own, 'POST', '/api/books/enable', { start_date: '2026-07-01' });
  if (on.status !== 200) throw new Error('enable ' + JSON.stringify(on.body));
  return own;
}
const PREFIX = crypto.randomBytes(12).toString('hex'); /* the file mark of the bank refs */
const refOf = (n) => 'bank:' + PREFIX + '-' + n;
/** lines n = from..to, each posted as one bank charge from its own statement line, eight at a time */
async function post(own, from, to) {
  for (let start = from; start <= to; start += 8) {
    const batch = [];
    for (let n = start; n < start + 8 && n <= to; n++) batch.push(call(own, 'POST', '/api/books/events', { kind: 'expense', class: 'bank_charges', amount: 1, paid_from: 'bank', date: '2026-08-05', client_ref: refOf(n) }));
    (await Promise.all(batch)).forEach((r) => { if (r.status >= 300) throw new Error('post ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 300)); });
  }
}
const logOf = (own, more) => call(own, 'GET', '/api/books/bank/log?account=1500&marks_limit=0&detail=1' + more);
const month = '&from=2026-08-01&to=2026-08-31';
/** every ref 1..count stands in the answer once, each with its entry number */
function all(answer, count) {
  const posted = (answer.body && answer.body.posted) || [];
  const numbered = new Set(posted.filter((p) => p.entry_no).map((p) => p.ref));
  let missing = 0;
  for (let n = 1; n <= count; n++) if (!numbered.has(refOf(n).replace(/^manual:/, ''))) missing++;
  return { said: 'status ' + answer.status + ', ' + posted.length + ' posted, ' + missing + ' missing, posted_more ' + (answer.body && answer.body.posted_more), ok: answer.status === 200 && posted.length === count && !missing };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const own = await shop();
    await post(own, 1, 501);
    const first = await logOf(own, month), a = all(first, 501);
    ok('501 lines of a month: all answered with their entry numbers', a.ok, a.said);
    ok('and the answer says nothing was left out', first.body.posted_more === false, a.said);
    const open = await logOf(own, '');
    ok('no period asked: one page only, and the answer says there is more', open.body.posted.length === 500 && open.body.posted_more === true, open.body.posted.length + ' posted, posted_more ' + open.body.posted_more);
    ok('and then the exceptions are not counted', open.body.exceptions === null, JSON.stringify(open.body.exceptions).slice(0, 100));
    await post(own, 502, 2001);
    const second = await logOf(own, month), b = all(second, 2001);
    ok('2,001 lines of a month: all answered with their entry numbers', b.ok, b.said);
    ok('and the answer says nothing was left out', second.body.posted_more === false, b.said);
    ok('the books hold one entry per line', (await withEntity(own.identity_id, (h) => h.query("SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND source_ref LIKE '%' || $2 || '%'", [own.identity_id, PREFIX]))).rows[0].n === 2001);
  } catch (err) {
    fail++; console.log('  FAIL stopped: ' + String(err && err.stack || err).slice(0, 700));
  } finally { server.close(); }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail || pass !== EXPECTED ? 1 : 0);
}
main();
