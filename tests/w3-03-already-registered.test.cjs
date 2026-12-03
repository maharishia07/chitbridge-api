// @guard
/**
 * tests/w3-03-already-registered.test.cjs — W3-03 (walk 3 Dec 2026): registering with an e-mail that already has a verified sign-in lands the person in the OLD shop.
 * Decided (OWASP no account enumeration; critic before code): step 1 stays generic; AFTER the right code (the mailbox is proved, so nothing is told to a stranger) the
 * verify answer says `already_registered: true`, only when the register panel sent agreed_at AND the e-mail was already verified before this code. Never for a plain sign-in.
 * Run: node tests/w3-03-already-registered.test.cjs · no network, no DB (db stubbed).
 */
'use strict';
const path = require('path');
process.env.JWT_SECRET = 'test-only-secret-w3-03';
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const t = (name, ok, extra) => { if (ok) { pass++; console.log('  ok  ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '\n       ' + extra : '')); } };
let SQL = [], WAS = false;
const q = async (sql, args) => {
  const text = String((sql && sql.text) || sql);
  SQL.push({ sql: text, args });
  if (/UPDATE identities SET email_verified = TRUE/.test(text)) return { rows: [{ pending_user_id: null, was_verified: WAS }], rowCount: 1 };
  return { rows: [], rowCount: 1 };
};
const stub = (rel, exports) => { const p = require.resolve(path.join(API, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
stub('db', { query: q, withEntity: async (id, fn) => fn({ query: q }), withTransaction: async (fn) => fn({ query: q }), readBatch: async () => ({}), trySavepoint: async (d, fn) => fn() });
stub('lib/schema', { hasColumn: async () => true, has: async () => true, columns: async () => [], table: async () => ({}) });
const { markVerified } = require(path.join(API, 'routes', 'signin'));
const existing = require(path.join(API, 'lib', 'signin-existing'));
const alreadyRegistered = existing.alreadyRegistered;
const contractSource = require('fs').readFileSync(path.join(API, 'lib', 'signin-contract.js'), 'utf8');

(async () => {
  const AT = '2026-12-03T01:00:00.000Z', J = (x) => JSON.stringify(x);
  WAS = true;
  const panel = { agreed_at: AT }, plain = {};
  await markVerified({ identity_id: 'e1' }, panel);
  await markVerified({ identity_id: 'e1' }, plain);
  t('verified BEFORE this code + the register panel (agreed_at) => already_registered', J(existing.extras(panel)) === '{"already_registered":true}');
  t('…the same e-mail at a PLAIN sign-in (no agreed_at) => nothing said', J(existing.extras(plain)) === '{}');
  WAS = false;
  const first = { agreed_at: AT };
  await markVerified({ identity_id: 'e2' }, first);
  t('a first registration (never verified before) => nothing said', J(existing.extras(first)) === '{}');
  t('a request that never went through markVerified (an actor, a customer) => nothing said', J(existing.extras({ agreed_at: AT })) === '{}');
  t('the one rule fails closed on anything but a real true', alreadyRegistered(undefined, { agreed_at: AT }) === false && alreadyRegistered('t', { agreed_at: AT }) === false && alreadyRegistered(true, null) === false && alreadyRegistered(true, { agreed_at: '' }) === false);
  /* the wrapped door: only a success answer (it carries a token) gains the key; a refusal is untouched */
  const run = async (body, answer) => { let sent; const res = { json: (x) => { sent = x; return x; } }; await existing.answering(async (rq, rs) => rs.json(answer))({ body }, res); return sent; };
  WAS = true; await markVerified({ identity_id: 'e1' }, panel);
  t('the wrapped door adds already_registered to the success answer', (await run(panel, { token: 'x', entity: {} })).already_registered === true);
  t('…and leaves a refusal (no token) exactly as it was', J(await run(panel, { error: 'Verification failed' })) === '{"error":"Verification failed"}');
  t('…and the statement reads the old flag in the SAME write (one round trip, no race)', /FROM \(SELECT email_verified AS was FROM identities WHERE identity_id = \$1\) o/.test(SQL[SQL.length - 1].sql));

  t('the verify answer contract names already_registered (additive, a boolean)', /already_registered: BOOL/.test(contractSource));
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
