// @guard
/**
 * tests/signin-staff-by-email.test.cjs — SEC-112 P1b row 6 (commit aabcde329): an employee the owner added WITH an e-mail (POST /api/actors stores it in
 * identities.email) is found by that e-mail at /api/signin ask + verify; the code goes to the stored address, so possession is the proof.
 *
 * OWNS      the proof of lib/identity-auth.js byContact's actor lookup by stored e-mail: the staff member signs in; a deactivated or removed one, a PIN holder, an unknown
 *           address and a customer row on the same e-mail are each answered with the ONE ask answer (SEC-143) and no code; one e-mail on two accounts is AMBIGUOUS, no code.
 * CALLED BY CI (scripts/guards-list-2.cjs); the harness is the model's (tests/employee-first-signin.test.cjs: in-memory identities table + the shared tests/lib stubs).
 * CARD      18-identity-sign-in-and-access/sign-in
 * UNIT      18/Sign-in by e-mail
 * Run: node tests/signin-staff-by-email.test.cjs · no network beyond 127.0.0.1, no DB.
 */
'use strict';
require('./support/session-listing-stub.cjs'); /* SEC-113: sign-in lists a session; this offline test has no listing table */
const path = require('path');
const http = require('http');
const API = path.join(__dirname, '..');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

Object.assign(process.env, { JWT_SECRET: 'test-only-secret-signin-staff-by-email', NODE_ENV: 'development', SIGNIN_ASK_PER_ACCOUNT_MAX: '1000', DEV_OTP: '123456', DATABASE_URL: 'postgres://cb@127.0.0.1:5432/cb_test' /* SEC1: the fixed codes work on a LOCAL stack only */ });
['OTP_EMAIL_ENABLED', 'RESEND_API_KEY', 'FROM_EMAIL', 'PLATFORM_ROOT_ENTITY', 'DEV_OTP_IN_RESPONSE', 'DEV_OTP_CUSTOMER', 'SMS_PROVIDER'].forEach((k) => { delete process.env[k]; });

const say = console.log.bind(console);
['log', 'warn', 'error', 'info'].forEach((k) => { console[k] = () => {}; });
let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) { pass++; say('  ok  ' + name); } else { fail++; say('  FAIL ' + name + (extra ? '\n       ' + extra : '')); } };

/* ── the database (the model's stand-in): a shop, and one employee exactly as POST /api/actors writes one WITH an e-mail ── */
const MAIL = 'cook@staff.test';
let DB = {}, DOCS = [];
const reset = () => {
  require(path.join(API, 'lib', 'employee-code'))._resetAsk(); /* SEC-106: each scene is a fresh person, with no earlier asks counted */
  DOCS = [];
  DB = {
    shop: { identity_type: 'entity', display_name: 'Mayur Bhavan', user_id: 'mayuri123', email: 'owner@mayur.test', bridge_id: 'B-SHOP', status: 'active', otp_attempts: 0 },
    cook: { identity_type: 'actor', parent_entity_id: 'shop', actor_key: 'cook', user_id: 'cook@mayuri123.br', display_name: 'Cook', email: MAIL, bridge_id: 'B-COOK',
            actor_role: 'staff', actor_type: 'human', break_status: 'active', status: 'active', otp_code: null, otp_expires_at: null, otp_attempts: 0, pin_hash: null, pin_attempts: 0 },
  };
  Object.keys(DB).forEach((k) => { DB[k].identity_id = k; });
};
const lc = (v) => (v == null ? v : String(v).toLowerCase());
const P = (params, n) => params[Number(n) - 1];
const splitTop = (s, sep) => { const out = []; let d = 0, cur = ''; for (let i = 0; i < s.length; i++) { const c = s[i]; if (c === '(') d++; else if (c === ')') d--;
  if (d === 0 && s.startsWith(sep, i)) { out.push(cur); cur = ''; i += sep.length - 1; continue; } cur += c; } out.push(cur); return out.map((x) => x.trim()).filter(Boolean); };
function where(clause, params) {
  return Object.values(DB).filter((r) => clause.split(/\s+AND\s+/i).every((c) => { let m;
    if ((m = c.match(/^LOWER\((\w+)\) = LOWER\(\$(\d+)\)$/))) return lc(r[m[1]]) === lc(P(params, m[2]));
    if ((m = c.match(/^LOWER\((\w+)\) = \$(\d+)$/))) return lc(r[m[1]]) === P(params, m[2]);
    if ((m = c.match(/^(\w+) = \$(\d+)$/))) return r[m[1]] === P(params, m[2]);
    if ((m = c.match(/^(\w+) = '([^']*)'$/))) return r[m[1]] === m[2];
    if ((m = c.match(/^pin_locked_at IS NULL(?: RETURNING identity_id)?$/))) return !r.pin_locked_at;
    if ((m = c.match(/^pin_locked_at = \$(\d+)$/))) return String(r.pin_locked_at) === String(P(params, m[1]));
    if ((m = c.match(/^\(COALESCE\(otp_attempts, 0\) < \$(\d+) OR \$(\d+)::boolean\)(?: RETURNING identity_id)?$/))) return (r.otp_attempts || 0) < P(params, m[1]) || !!P(params, m[2]);
    throw new Error('stub db: unknown condition ' + c); }));
}
function value(expr, params, row) { let m;
  if (/^CASE WHEN otp_expires_at IS NULL OR otp_expires_at < NOW\(\) THEN 0 ELSE COALESCE\(otp_attempts, 0\) END$/i.test(expr)) return 0;
  if ((m = expr.match(/^\$(\d+)$/))) return P(params, m[1]);
  if (/^NOW\(\)$/i.test(expr)) return 'NOW'; if (/^NULL$/i.test(expr)) return null; if (/^TRUE$/i.test(expr)) return true;
  if (/^-?\d+$/.test(expr)) return Number(expr); if ((m = expr.match(/^'([^']*)'$/))) return m[1];
  if ((m = expr.match(/^COALESCE\((\w+), 0\) \+ 1$/i))) return (row[m[1]] || 0) + 1;
  if ((m = expr.match(/^COALESCE\((\w+), \$(\d+)\)$/i))) return row[m[1]] != null ? row[m[1]] : P(params, m[2]);
  throw new Error('stub db: unknown value ' + expr); }
async function q(sql, params) { params = params || []; const s = require('./lib/secret-sql.cjs').unsecret(sql).replace(/\s+/g, ' ').trim(); let m;
  { const lk = require('./lib/signin-lookup-stub.cjs').answer(s, params, () => Object.values(DB), () => DOCS); if (lk) return lk; } // the definer lookup (kinds email, doc ...) + the by-id read
  if (/^INSERT INTO (signin_events|identities)/i.test(s)) return { rows: [], rowCount: 1 };
  if (/FROM (constitution|installation)\b/i.test(s) || /policy_flags/.test(s)) return { rows: [] };
  if ((m = s.match(/^SELECT (.+?) FROM identities WHERE (.+)$/i))) { const cols = m[1].split(',').map((x) => x.trim());
    const rows = where(m[2], params).map((r) => { const o = {}; cols.forEach((c) => { o[c] = c === '1' ? 1 : (r[c] === undefined ? null : r[c]); }); return o; });
    return { rows, rowCount: rows.length }; }
  const counted = require(path.join(API, 'tests', 'lib', 'pin-count-stub.cjs')).answer(s, params, (id) => DB[id]); if (counted) return counted;
  if ((m = s.match(/^UPDATE identities SET (.+?) WHERE (.+)$/i))) { const hit = where(m[2], params);
    hit.forEach((r) => splitTop(m[1], ',').forEach((a) => { const k = a.match(/^(\w+) = (.+)$/); if (!k) throw new Error('stub db: unknown SET ' + a); r[k[1]] = value(k[2].trim(), params, r); }));
    return { rows: [], rowCount: hit.length }; }
  throw new Error('stub db: unknown statement ' + s.slice(0, 120)); }
const stub = (rel, exports) => { const p = require.resolve(path.join(API, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub('db', { query: q, pool: { query: q, connect: async () => ({ query: q, release() {} }) }, withEntity: async (id, fn) => fn({ query: q }),
  withTransaction: async (fn) => fn({ query: q }), onEntity: async (id, db, fn) => fn({ query: q }), readBatch: async () => ({}),
  trySavepoint: async (db, fn, fb) => { try { return await fn(db); } catch (_) { return fb; } } });
/* hasTable true: the identity_documents table is there (byContact's verified-document read, case 3) */
stub('lib/schema', { hasColumn: async (t, c) => c !== 'auth_fail_count', hasColumns: async () => true, hasTable: async () => true, has: async () => true, columns: async () => [], table: async () => ({}) });
stub('lib/schema-bootstrap', { ensureDefaultSchema: async () => {} });
stub('lib/rootlink', { connect: async () => null });
stub('lib/istest', { atRegistration: () => ({ population: null, entity_kind: 'customer' }), ready: async () => true });

const app = express(); app.use(express.json());
app.use('/api/signin', require(path.join(API, 'routes', 'signin')));
let base;
const call = (method, url, body) => new Promise((resolve, reject) => { const data = body ? JSON.stringify(body) : null;
  const h = { 'content-type': 'application/json', 'x-device-id': 'test-device-0001' }; if (data) h['content-length'] = Buffer.byteLength(data);
  const r = http.request(base + url, { method, headers: h }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch (_) {} resolve({ status: res.statusCode, body: j || {} }); }); });
  r.on('error', reject); if (data) r.write(data); r.end(); });
const ask = (id) => call('POST', '/api/signin/ask', { id });
const verify = (id, otp) => call('POST', '/api/signin/verify', { id, otp });
const isCook = (tok) => { try { const c = jwt.decode(tok) || {}; return c.identity_id === 'cook' && c.identity_type === 'actor' && c.parent_entity_id === 'shop'; } catch (_) { return false; } };
const noCode = () => !DB.cook.otp_code && !DB.shop.otp_code && !(DB.cust && DB.cust.otp_code);
const same = (a, b) => a.status === b.status && JSON.stringify(a.body) === JSON.stringify(b.body);

(async () => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    say('sign-in by the e-mail stored on an employee (' + MAIL + ')');

    say('\n── 1 · ask, then verify, by the stored e-mail: the employee signs in (the verify body id is the e-mail) ──');
    reset();
    const a1 = await ask(MAIL);
    t('ask: the one answer (200, need pin_or_code)', a1.status === 200 && a1.body.need === 'pin_or_code', JSON.stringify(a1.body));
    t('   …and a code was made for the employee (not the owner)', !!DB.cook.otp_code && !DB.shop.otp_code, String(DB.cook.otp_code) + ' / ' + String(DB.shop.otp_code));
    const v1 = await verify(MAIL, DB.cook.otp_code);
    t('verify { id: the e-mail, otp } signs the employee in (200, token names cook under the shop)', v1.status === 200 && isCook(v1.body.token), v1.status + ' ' + JSON.stringify(v1.body).slice(0, 160));
    t('   the code is spent', DB.cook.otp_code === null);

    say('\n── 2 · a deactivated or removed employee answers as an unknown e-mail does, and gets no code ──');
    reset();
    const unknown = await ask('nobody@staff.test');
    for (const state of ['inactive', 'removed', 'terminated']) {
      reset(); DB.cook.break_status = state;
      const a2 = await ask(MAIL);
      t(state + ': the same answer as an unknown e-mail (status and body)', same(a2, unknown), JSON.stringify(a2.body) + ' vs ' + JSON.stringify(unknown.body));
      t('   …and no code was made', noCode(), String(DB.cook.otp_code));
      const v2 = await verify(MAIL, '123456');
      t('   …and 123456 does not sign them in (400, no token)', v2.status === 400 && !v2.body.token, v2.status + ' ' + JSON.stringify(v2.body).slice(0, 120));
    }

    say('\n── 3 · one e-mail on two accounts (a verified EMAIL document on the owner + the employee\'s stored e-mail): ambiguous, no code ──');
    reset();
    const docs = require(path.join(API, 'routes', 'identity-docs'));
    DOCS = [{ identity_id: 'shop', scheme: 'EMAIL', value_hash: docs.docHash('EMAIL', MAIL), status: 'verified', verified_at: 'NOW' }];
    const a3 = await ask(MAIL);
    t('ask: the one answer, not a list of accounts', a3.status === 200 && a3.body.need === 'pin_or_code' && !a3.body.choices && same(a3, unknown), JSON.stringify(a3.body));
    t('   ⭐ …and NO code on either account (AMBIGUOUS_NAME)', noCode(), 'cook ' + DB.cook.otp_code + ' shop ' + DB.shop.otp_code);

    say('\n── 4 · an employee who already holds a PIN: the ask is answered, no code ──');
    reset(); DB.cook.pin_hash = bcrypt.hashSync('4827', 4);
    const a4 = await ask(MAIL);
    t('ask: the one answer', same(a4, unknown), JSON.stringify(a4.body));
    t('   …and no code was made', noCode(), String(DB.cook.otp_code));

    say('\n── 5 · SEC-143 blind: an e-mail that matches no employee is answered like one that does ──');
    reset();
    const hit = await ask(MAIL), miss = await ask('someone-else@staff.test');
    t('same status and same body (no use_pin, no code word, no extra key)', same(hit, miss) && JSON.stringify(Object.keys(hit.body).sort()) === JSON.stringify(Object.keys(miss.body).sort()), JSON.stringify(hit.body) + ' vs ' + JSON.stringify(miss.body));
    t('   …and a miss on verify is the refusal every unknown e-mail gets', (await verify('someone-else@staff.test', '123456')).status === 400);

    say('\n── 6 · a customer row on that e-mail is not offered: the employee signs in, no chooser ──');
    reset();
    DB.cust = { identity_id: 'cust', identity_type: 'customer', display_name: 'Regular', user_id: null, email: MAIL, bridge_id: 'B-CUST', status: 'active', otp_code: null, otp_attempts: 0 };
    const a6 = await ask(MAIL);
    t('ask: the one answer', a6.status === 200 && a6.body.need === 'pin_or_code', JSON.stringify(a6.body));
    t('   the code is the employee\'s; the customer got none', !!DB.cook.otp_code && !DB.cust.otp_code, String(DB.cook.otp_code) + ' / ' + String(DB.cust.otp_code));
    const v6 = await verify(MAIL, DB.cook.otp_code);
    t('verify signs the employee in (200), not a 409 chooser listing the customer', v6.status === 200 && isCook(v6.body.token) && !v6.body.choices, v6.status + ' ' + JSON.stringify(v6.body).slice(0, 160));
  } finally { server.close(); }
  say('\n' + (pass + fail) + ' checks · ' + pass + ' passed · ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { say('ERROR ' + (e && e.stack || e)); process.exitCode = 1; });
