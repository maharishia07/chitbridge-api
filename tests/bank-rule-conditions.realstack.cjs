'use strict';
/**
 * tests/bank-rule-conditions.realstack.cjs - requirement 10: written rules with several conditions are kept per book (b980), on a REAL Postgres as cb_app (RLS on), through the real routes.
 * Figures (AUD, minor units): a rule on "service charge", money out, up to 22.00 (2200).
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rule-conditions.realstack.cjs   (needs b980 on the database)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankrules_test_secret_at_least_32_chars_pad';
process.env.BOOKS_BANK_CONDITIONS = '1';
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

const EXPECTED = 14; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 500);
const RUN = 'br' + (Date.now() % 1e10).toString(36).padStart(6, '0');
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'br-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function shopOf(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Bank rules ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  return biz;
}
const ANSWER = { type: 'expense', class: 'bank_charges', paid_from: 'bank' };
const WHEN = { match: 'all', text: [{ field: 'description', op: 'has', value: 'service charge' }], amount_to: 2200 };
const stored = (M) => withEntity(M.id, (h) => h.query('SELECT rule_id, is_on, when_json::text AS words FROM bank_rule WHERE entity_id = $1', [M.id])).then((r) => r.rows);
const save = (M, id, when) => call(M.own, 'POST', '/api/books/bank/rules', { conditions: [{ act: 'save', id, side: 'out', when, answer: ANSWER, pack: 'AU@1.0.0' }] });
const read = (M) => call(M.own, 'GET', '/api/books/bank/rules');

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const there = await query("SELECT to_regclass('public.bank_rule') IS NOT NULL AS there");
  if (!there.rows[0].there) throw new Error('b980 is not on this database: run migrations/b980_bank_rule.sql first');
  const M = await shopOf('m'), N = await shopOf('n');
  const id = crypto.randomUUID();
  try {
    const saved = await save(M, id, WHEN);
    ok('a written rule is saved', saved.status === 201 && saved.body.written === 1 && saved.body.conditions.length === 1, said(saved));
    const back = await read(M);
    ok('and read back with its conditions, answer and who', back.status === 200 && back.body.conditions_kept === true && back.body.conditions[0].when.text[0].value === 'service charge' && back.body.conditions[0].when.amount_to === 2200 && back.body.conditions[0].answer.class === 'bank_charges' && back.body.conditions[0].on === true, said(back));
    const other = await read(N);
    ok('another shop reads none of it', other.status === 200 && other.body.conditions.length === 0, said(other));
    const reach = await call(N.own, 'POST', '/api/books/bank/rules', { conditions: [{ act: 'forget', id }] });
    ok('and cannot forget it', reach.status === 201 && reach.body.written === 0 && (await stored(M)).length === 1, said(reach));
    const again = await save(M, id, Object.assign({}, WHEN, { amount_to: 5000 }));
    ok('the same id saved again replaces itself', again.status === 201 && again.body.conditions.length === 1 && again.body.conditions[0].when.amount_to === 5000, said(again));
    const off = await call(M.own, 'POST', '/api/books/bank/rules', { conditions: [{ act: 'off', id }] });
    ok('switched off, it stays in the list', off.status === 201 && off.body.conditions[0].on === false, said(off));

    const digits = await save(M, crypto.randomUUID(), { text: [{ field: 'reference', op: 'has', value: 'acct 12 34 56' }] });
    ok('a phrase with 6 digits is refused', digits.status >= 400 && digits.status < 500, said(digits));
    ok('and the refusal does not repeat it', !JSON.stringify(digits.body).includes('12 34 56'), said(digits));
    const onlyNot = await save(M, crypto.randomUUID(), { text: [{ field: 'description', op: 'not', value: 'rent' }] });
    ok('only "has not" is refused', onlyNot.status >= 400 && onlyNot.status < 500, said(onlyNot));
    const four = await save(M, crypto.randomUUID(), { text: [1, 2, 3, 4].map(() => ({ field: 'description', op: 'has', value: 'a' })) });
    ok('a fourth phrase is refused', four.status >= 400 && four.status < 500, said(four));
    ok('refused rules leave nothing behind', (await stored(M)).length === 1);

    process.env.BOOKS_BANK_CONDITIONS = '';
    const shut = await read(M), refused = await save(M, crypto.randomUUID(), WHEN);
    ok('switched off on the server: the page is told none are kept', shut.body.conditions_kept === false && shut.body.conditions.length === 0, said(shut));
    ok('and a save is refused 503', refused.status === 503, said(refused));
    process.env.BOOKS_BANK_CONDITIONS = '1';

    const gone = await call(M.own, 'POST', '/api/books/bank/rules', { conditions: [{ act: 'forget', id }] });
    ok('forget deletes the row and its words', gone.status === 201 && gone.body.written === 1 && (await stored(M)).length === 0, said(gone));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
