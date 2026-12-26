'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-line-backfill.realstack.cjs — FIN-207 slice 2: b971 RUN TWICE, as the database's owner, on books that already hold one bank line twice.
 * The line is booked by a bank sale and again as money out: the claim is taken away between the two, as on a database that had no b971 yet.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> CB_OWNER_DB_URL=postgres://postgres:...@<db host>/<same db> node tests/bank-line-backfill.realstack.cjs
 * CARD      14-accounting/books-posting
 */
const url = process.env.DATABASE_URL || '';
const owner = process.env.CB_OWNER_DB_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const hostOf = (of) => (/^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(of) || []);
if (hostOf(url)[1] !== 'cb_app' || !ALLOWED_HOSTS.test(hostOf(url)[2]) || !ALLOWED_HOSTS.test(hostOf(owner)[2] || '')) { console.error('REFUSED: needs DATABASE_URL as cb_app and CB_OWNER_DB_URL, both on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankfill_test_secret_at_least_32_chars_pad';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { Client } = require('pg');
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

const EXPECTED = 6; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 500);
const RUN = 'bf' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();
const ref = 'bank:' + (RUN.replace(/[^0-9a-f]/g, 'd') + 'd'.repeat(24)).slice(0, 24) + '-1';
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bf-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const db = new Client({ connectionString: owner });
  await db.connect();
  try {
    const bridgeId = 'CB' + RUN;
    const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Bank backfill ' + RUN, bridgeId.toLowerCase()]);
    const M = identity.identity_id;
    await withEntity(M, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M));
    const own = { identity_id: M, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
    const on = await call(own, 'POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + said(on));
    const chart = await withEntity(M, (h) => h.query("SELECT code, role FROM ledger_account WHERE entity_id = $1 AND role IN ('bank', 'cash')", [M])).then((r) => r.rows);
    const codeOf = (role) => chart.find((row) => row.role === role).code;

    /* the sale, waiting then posted; then the claim taken away, as if b971 had not been there */
    const chit = crypto.randomUUID();
    await withEntity(M, (h) => h.query("INSERT INTO chit_header (chit_id, entity_id, sender_entity_id, sender_entity_bridge_id, sender_entity_display_name, direction, role, business_json) VALUES ($1, $2, $2, $3, $4, 'sent', 'Act', $5::jsonb)", [chit, M, bridgeId, identity.display_name, JSON.stringify({ bank_line: ref, client_ref: ref, till: { id: 'BANK' }, customer: { party_id: crypto.randomUUID() } })]));
    const sold = await require(path.join(API, 'lib', 'books.js')).postEntry(null, M, { type: 'manual', owner: true, date: day, currency: 'AUD', narration: 'The sale as posted', lines: [{ account: codeOf('bank'), dr: 44 }, { account: codeOf('cash'), cr: 44 }], source_ref: 'chit:' + chit, bank_ref: ref });
    await db.query('DELETE FROM books_bank_line WHERE entity_id = $1', [M]);
    const again = await call(own, 'POST', '/api/books/events', { kind: 'drawings', amount_minor: 4400, date: day, paid_from: 'bank', client_ref: ref, narration: 'The same line again' });
    ok('the books hold the line twice before the file runs', again.status === 200 && !again.body.duplicate, said(again));
    await db.query('DELETE FROM books_bank_line WHERE entity_id = $1', [M]);
    const count = () => db.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [M]).then((r) => r.rows[0].n);
    const claims = () => db.query('SELECT entry_id, payment_id, chit_id FROM books_bank_line WHERE entity_id = $1 AND bank_line = $2', [M, ref]).then((r) => r.rows);
    const before = await count();

    const file = fs.readFileSync(path.join(API, 'migrations', 'b971_bank_line_claim.sql'), 'utf8');
    const run = async () => {
      const results = [].concat(await db.query(file));
      return ((results[results.length - 1] || {}).rows || []).filter((row) => row.shop === M);
    };
    const first = await run();
    ok('the file ends with the doubled line, both entries named, and what to do', first.length === 1 && first[0].line === ref && String(first[0].held_by_oldest_first).split(', ').length === 2 && /reverse the LATER entry/.test(first[0].what_to_do), JSON.stringify(first));
    const held = await claims();
    ok('one claim, held by the older one (the sale)', held.length === 1 && held[0].chit_id === chit, JSON.stringify(held));
    ok('no entry added, changed away or reversed', (await count()) === before, before + ' -> ' + (await count()));
    const second = await run();
    ok('run again: the same list, the same one claim', second.length === 1 && JSON.stringify(await claims()) === JSON.stringify(held), JSON.stringify(second));

    /* what the list says to do */
    const later = (again.body.posted || {}).entry_id;
    const back = await call(own, 'POST', '/api/books/entries/' + later + '/reverse', { reason: 'booked twice' });
    const third = await run();
    ok('the later entry reversed: the list is empty and the sale still holds the line', back.status === 200 && !!sold && third.length === 0 && (await claims()).length === 1, said(back) + JSON.stringify(third));
  } finally {
    await db.end();
    server.close();
  }
}
main().then(() => {
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  if (pass + fail !== EXPECTED) { console.error('  ran ' + (pass + fail) + ' of ' + EXPECTED + ' checks'); process.exit(1); }
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
