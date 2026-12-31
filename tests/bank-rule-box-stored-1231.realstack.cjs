'use strict';
/**
 * tests/bank-rule-box-stored-1231.realstack.cjs - what the simple rule box leaves STORED, with the bodies the box sends (act save, then post_on), on a REAL Postgres as cb_app (RLS on), through the real routes.
 * Cases: add · copy with a changed name and amount · change · switch off · opened and left without saving.
 * Figures (AUD, minor units): posts by itself up to 200.00 (20000), the copy up to 150.00 (15000), a stop above 200.00 (amount_to 20000).
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rule-box-stored-1231.realstack.cjs   (needs b980 and b982 on the database)
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankrules_test_secret_at_least_32_chars_pad';
process.env.BOOKS_BANK_CONDITIONS = '1';
process.env.BOOKS_BANK_AUTOPOST = '1'; /* this throwaway database only */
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

const EXPECTED = 9; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 900);
const RUN = 'bx' + (Date.now() % 1e10).toString(36).padStart(6, '0');
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bx-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function shopOf(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Rule box ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  return biz;
}
const ANSWER = { type: 'expense', class: 'bank_charges', paid_from: 'bank', tax_kind: 'gst_free' };
const words = (...list) => ({ match: 'all', text: [Object.assign({ field: 'description', op: 'has' }, list.length > 1 ? { values: list } : { value: list[0] })] });
/** every column the box's presses can change, as the database holds it */
const stored = (M) => withEntity(M.id, (h) => h.query('SELECT rule_id::text AS id, is_on, when_json AS w, auto_max_minor::text AS up_to, auto_at IS NOT NULL AS posting FROM bank_rule WHERE entity_id = $1 ORDER BY rule_id', [M.id])).then((r) => r.rows);
const one = async (M, id) => (await stored(M)).find((row) => row.id === id) || {};
const send = (M, change) => call(M.own, 'POST', '/api/books/bank/rules', { conditions: [change] });
const save = (M, id, when) => send(M, { act: 'save', id, side: 'out', when, answer: ANSWER, pack: 'AU@1.0.0' });
const postOn = (M, id, limit) => send(M, { act: 'post_on', id, limit_minor: limit });
const namesOf = (row) => { const test = ((row.w || {}).text || [])[0] || {}; return test.values || [test.value]; };

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const M = await shopOf('m');
  const first = crypto.randomUUID(), copy = crypto.randomUUID();
  try {
    const stop = Object.assign(words('westgate fuel'), { amount_to: 20000 });
    const added = [await save(M, first, stop), await postOn(M, first, 20000)];
    let row = await one(M, first);
    ok('add: the words, the stop above, the posting limit 20000 and posting are stored', row.is_on === true && namesOf(row)[0] === 'westgate fuel' && row.w.amount_to === 20000 && row.up_to === '20000' && row.posting === true, JSON.stringify(row) + ' ' + added.map(said).join(' '));
    const original = JSON.stringify(row);

    const copied = [await save(M, copy, Object.assign(words('highway fuel'), { amount_to: 20000 })), await postOn(M, copy, 15000)];
    row = await one(M, copy);
    ok('copy with a changed name and amount: its own row with its own words and limit', (await stored(M)).length === 2 && namesOf(row)[0] === 'highway fuel' && row.up_to === '15000' && row.posting === true, JSON.stringify(row) + ' ' + copied.map(said).join(' '));
    ok('and the rule it came from is as it was', JSON.stringify(await one(M, first)) === original, JSON.stringify(await one(M, first)));

    const changed = await save(M, first, Object.assign(words('westgate fuel', 'eastvale fuel'), { amount_to: 20000 }));
    row = await one(M, first);
    ok('change by adding a name: the save alone switches posting off (a wider rule is confirmed again)', changed.status === 201 && namesOf(row).length === 2 && row.up_to === null && row.posting === false, JSON.stringify(row) + ' ' + said(changed));
    const again = await postOn(M, first, 20000); /* the box reads the rules after its save, sees posting off and sends this (bkwSwitchPosting) */
    row = await one(M, first);
    ok('then the box\'s own second send: the same limit and posting are stored again', row.up_to === '20000' && row.posting === true, JSON.stringify(row) + ' ' + said(again));
    const narrowed = await save(M, first, Object.assign(words('westgate fuel'), { amount_to: 20000 }));
    row = await one(M, first);
    ok('change by taking a name out: the limit and posting stay stored with the save alone', narrowed.status === 201 && namesOf(row).length === 1 && row.up_to === '20000' && row.posting === true, JSON.stringify(row) + ' ' + said(narrowed));
    const raised = [await save(M, first, words('westgate fuel', 'eastvale fuel')), await postOn(M, first, 25000)];
    row = await one(M, first);
    ok('change the amount and take the stop off: 25000 stored, no upper amount', row.up_to === '25000' && row.posting === true && row.w.amount_to === undefined, JSON.stringify(row) + ' ' + raised.map(said).join(' '));

    const off = await send(M, { act: 'off', id: copy });
    row = await one(M, copy);
    ok('switch off: stored off, its words kept', off.status === 201 && row.is_on === false && namesOf(row)[0] === 'highway fuel', JSON.stringify(row) + ' ' + said(off));

    const before = JSON.stringify(await stored(M));
    const read = await call(M.own, 'GET', '/api/books/bank/rules');
    ok('opened and left without saving (the box reads, sends nothing): nothing more is stored', read.status === 200 && JSON.stringify(await stored(M)) === before, said(read));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
