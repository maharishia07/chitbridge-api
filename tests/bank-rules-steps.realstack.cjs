'use strict';
/**
 * tests/bank-rules-steps.realstack.cjs - a rule's amount steps at their edges, 31 Dec 2026, on a REAL Postgres as cb_app (RLS on), through the real routes.
 * HAND-COMPUTED  AU shop, registered for GST. R: WESTGATE FUEL to 6080, GST inside the price, posts up to 200.00, takes nothing above 1,000.00.
 *   199.99 posts: 6080 181.81, GST 18.18 · 200.00 posts: 181.82 and 18.18 · 200.01 and 1,000.00 wait · 1,000.01 is not R's · 0.01 posts: 6080 0.01
 *   money in of 200.00 is not R's. Then a wider rule FUEL to 6090, posts up to 500.00: which rule takes 300.00 and 1,000.01.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rules-steps.realstack.cjs   (needs b980 and b982)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
// @guard
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rulesteps_test_secret_at_least_32_chars_';
process.env.BOOKS_BANK_CONDITIONS = '1';
process.env.BOOKS_BANK_AUTOPOST = '1';
const { shopDayAt } = require('./lib/shop-day.cjs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = (req, res, next) => {
  if (req.identity) return next();
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const EXPECTED = 14; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 800);
const RUN = 'st' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const FP = (RUN.replace(/[^0-9a-f]/g, 'd') + 'd'.repeat(24)).slice(0, 24);
const ref = (n) => 'bank:' + FP + '-' + n;
const D = shopDayAt(-10, 'Australia/Sydney');

async function business() {
  const bridgeId = 'CB' + RUN + 's';
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Steps ' + RUN, bridgeId.toLowerCase()]);
  return { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'st-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let back = null;
  try { back = await res.json(); } catch (_) { back = null; }
  return { status: res.status, body: back };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const M = await business(), O = { identity_id: M.id, bridge_id: M.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: M.name };
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
    const on = await call(O, 'POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + said(on));
    await require('./lib/shop-day.cjs').beganLongAgo(M);
    const bank = (await withEntity(M.id, (h) => h.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank' AND is_group = false ORDER BY code LIMIT 1", [M.id]))).rows[0].code;

    const save = (rule) => call(O, 'POST', '/api/books/bank/rules', { conditions: [rule] });
    const rule = (word, klass, limit, more) => ({ act: 'save', id: crypto.randomUUID(), side: 'out', when: Object.assign({ match: 'all', text: [{ field: 'description', op: 'has', value: word }] }, more), answer: { type: 'expense', class: klass, paid_from: 'bank', tax_kind: 'taxable' }, pack: 'AU@1.0.0', post_limit_minor: limit });
    let n = 0;
    const send = async (amount, description, side) => {
      n += 1;
      const one = { ref: ref(n), date: D, amount_minor: amount, side: side || 'out', description };
      return call(O, 'POST', '/api/books/bank/rules/post', { account: bank, currency: 'AUD', lines: [one], statement_refs: [one.ref] });
    };
    const posted = (r) => (r.body && r.body.posted) || [];
    const waits = (r) => (r.body && r.body.waits) || [];
    const lines = async (entry) => (await withEntity(M.id, (h) => h.query('SELECT a.code, l.dr_minor::int AS dr, l.cr_minor::int AS cr FROM journal_line l JOIN ledger_account a ON a.entity_id = l.entity_id AND a.account_id = l.account_id WHERE l.entity_id = $1 AND l.entry_id = $2', [M.id, entry]))).rows;
    const entries = async () => (await withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [M.id]))).rows[0].n;
    /* debit to the ledger, the other debit (GST), credit to the bank, in minor units */
    const split = async (r) => {
      const made = posted(r)[0];
      if (!made) return said(r);
      const got = await lines(made.entry_id), at = (code) => got.filter((one) => one.code === code);
      return [(at('6080').concat(at('6090'))[0] || {}).dr, got.filter((one) => one.dr && !['6080', '6090'].includes(one.code)).reduce((all, one) => all + one.dr, 0), (at(bank)[0] || {}).cr].join(' ');
    };

    const R = rule('WESTGATE FUEL', 'fuel', 20000, { amount_to: 100000 }); /* 'fuel' is the pack's role for 6080 Motor vehicle expenses (lib/reg-au.js) */
    const kept = await save(R);
    ok('the rule with both steps is saved and switched on', kept.status === 201, said(kept));
    const a1 = await split(await send(19999, 'WESTGATE FUEL A1'));
    ok('A1 199.99 posts: 6080 181.81, GST 18.18, bank 199.99', a1 === '18181 1818 19999', a1);
    const r2 = await send(20000, 'WESTGATE FUEL A2'), a2 = await split(r2);
    const read = [{ entry_id: (posted(r2)[0] || {}).entry_id }];
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'books-narration.js')).markByRule(h, M.id, read));
    ok('A2 200.00 posts: 181.82 and 18.18; the entry says up to 200.00', a2 === '18182 1818 20000' && !!read[0].by_rule && read[0].by_rule.limit_minor === 20000, a2 + ' ' + JSON.stringify(read));
    const before = await entries();
    const r3 = await send(20001, 'WESTGATE FUEL A3'), r4 = await send(100000, 'WESTGATE FUEL A4');
    ok('A3 200.01 and A4 1,000.00 wait, nothing posted', posted(r3).length + posted(r4).length === 0 && (waits(r3)[0] || {}).reason === 'RULE_WAIT_OVER_LIMIT' && (waits(r4)[0] || {}).reason === 'RULE_WAIT_OVER_LIMIT' && (await entries()) === before, said(r3) + said(r4));
    const r5 = await send(100001, 'WESTGATE FUEL A5');
    ok('A5 1,000.01 is left to the person: nothing posted, and it waits', posted(r5).length === 0 && waits(r5).length === 1 && (await entries()) === before, said(r5));
    const r6 = await send(1, 'WESTGATE FUEL A6'), a6 = await split(r6);
    ok('A6 0.01 posts: 6080 0.01, no GST', a6 === '1 0 1', a6);
    const r7 = await send(20000, 'WESTGATE FUEL A7', 'in');
    ok('A7 200.00 money in is not this rule', posted(r7).length === 0 && waits(r7).length === 0, said(r7));
    const b3 = await save(rule('TOLLWAY', 'fuel', 20000, { amount_to: 10000 }));
    ok('B3 asked directly, a new rule: upper 100.00 under the posting 200.00 is refused', b3.status === 422 && /next amount must be above A\$200\.00/.test(JSON.stringify(b3.body)), said(b3));
    const b3c = await save(Object.assign({}, R, { when: Object.assign({}, R.when, { amount_to: 10000 }) }));
    const stands = (((await call(O, 'GET', '/api/books/bank/rules')).body || {}).conditions || []).find((one) => one.id === R.id) || {};
    ok('B3 asked directly, the kept rule changed with its posting amount: refused, and R stands as before', b3c.status === 422 && /next amount must be above A\$200\.00/.test(JSON.stringify(b3c.body)) && (stands.when || {}).amount_to === 100000 && (stands.posts || {}).limit_minor === 20000, said(b3c) + JSON.stringify(stands));

    /* the page's own answers: the new rule is saved with "This one comes first", then R is moved one step up (the list's arrows) */
    const wide = await save(Object.assign(rule('FUEL', 'bank_charges', 50000, {}), { first: true }));
    const back = await call(O, 'POST', '/api/books/bank/rules', { conditions: [{ act: 'up', id: R.id }] });
    ok('the wider rule is saved after R', wide.status === 201 && back.status === 201, said(wide) + said(back));
    const count = await entries();
    const c1 = await send(30000, 'WESTGATE FUEL C1');
    ok('C1 300.00: R stands first and takes it, over its own 200.00, so it waits: never posted by the wider rule', posted(c1).length === 0 && (waits(c1)[0] || {}).reason === 'RULE_WAIT_OVER_LIMIT' && (await entries()) === count, said(c1));
    const c2 = await send(100001, 'WESTGATE FUEL C1b');
    ok('1,000.01: not R any more; the wider rule takes it and waits, over its 500.00', posted(c2).length === 0 && (waits(c2)[0] || {}).reason === 'RULE_WAIT_OVER_LIMIT' && (await entries()) === count, said(c2));
    const c3 = await send(30000, 'EASTVALE FUEL C1c'), c3s = await split(c3);
    ok('the wider rule alone posts 300.00 to 6090: 272.73 and 27.27', c3s === '27273 2727 30000', c3s);
    const debit = (await withEntity(M.id, (h) => h.query('SELECT sum(dr_minor)::bigint AS dr, sum(cr_minor)::bigint AS cr FROM journal_line WHERE entity_id = $1', [M.id]))).rows[0];
    ok('G trial balance: debit is credit, 199.99 + 200.00 + 0.01 + 300.00 = 700.00', String(debit.dr) === '70000' && String(debit.cr) === '70000', JSON.stringify(debit));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 200);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
