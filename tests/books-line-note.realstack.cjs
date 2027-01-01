'use strict';
/**
 * tests/books-line-note.realstack.cjs - a description on each line of a typed journal, on a REAL Postgres as cb_app, through the real routes (b991).
 * HAND FIGURES  made-up: a journal of A$120.00: Dr bank charges 70.00 "card machine rent" · Dr bank charges 50.00 (no words) · Cr bank 120.00 "one debit on the statement".
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-line-note.realstack.cjs
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'linenote_test_secret_at_least_32_chars_pad';
const { shopDayAt } = require('./lib/shop-day.cjs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
const Setup = require(path.join(API, 'lib', 'country-setup.js'));
const EXPECTED = 8; /* the checks below, counted; fewer ran = a failure */
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 800);
const RUN = 'ln' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const D = shopDayAt(-10, 'Australia/Sydney');
const RENT = 'card machine rent', DEBIT = 'one debit on the statement';

async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'ln-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let answered = null;
  try { answered = await res.json(); } catch (_) { answered = null; }
  return { status: res.status, body: answered };
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-correct.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const bridgeId = 'CB' + RUN;
    const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Line note ' + RUN, bridgeId.toLowerCase()]);
    const id = identity.identity_id, who = { identity_id: id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
    await net.nodeOf(id, { ensure: true });
    await withEntity(id, (h) => Setup.save(h, id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: false }, source: { tax: 'typed' } }, id));
    const on = await call(who, 'POST', '/api/books/enable', {});
    if (on.status !== 200) throw new Error('enable ' + said(on));
    await require('./lib/shop-day.cjs').beganLongAgo(id);
    const codeOf = async (role) => (await withEntity(id, (h) => h.query('SELECT code FROM ledger_account WHERE entity_id = $1 AND role = $2 AND is_group = false ORDER BY code LIMIT 1', [id, role]))).rows[0].code;
    const bank = await codeOf('bank'), charges = await codeOf('bank_charges');
    const lines = (first) => [{ code: charges, dr_minor: 7000, note: first }, { code: charges, dr_minor: 5000 }, { code: bank, cr_minor: 12000, note: DEBIT }];
    const journal = (first, ref) => call(who, 'POST', '/api/books/entries', { date: D, narration: 'bank charges', lines: lines(first), client_ref: ref });
    /* the words of one entry's lines, in line order */
    const stored = async (entryId) => (await withEntity(id, (h) => h.query('SELECT note FROM journal_line WHERE entity_id = $1 AND entry_id = $2 ORDER BY line_no', [id, entryId]))).rows.map((r) => r.note);
    const want = JSON.stringify([RENT, null, DEBIT]);

    const grid = await call(who, 'GET', '/api/books/events');
    ok('the journal form is told the words are kept', grid.status === 200 && grid.body.events.some((e) => e.kind === 'journal' && e.line_note === true), said(grid));
    const made = await journal('  ' + RENT + '  ', 'one-' + RUN);
    ok('written, trimmed, and none where none was said', made.status === 200 && JSON.stringify(await stored(made.body.entry_id)) === want, said(made));
    const day = await call(who, 'GET', '/api/books/daybook?from=' + D + '&to=' + D);
    const shown = ((day.body && day.body.entries) || []).find((e) => e.entry_id === made.body.entry_id);
    ok('the day book reads them back', !!shown && JSON.stringify(shown.lines.map((l) => l.note)) === want, said(day));
    const ledger = await call(who, 'GET', '/api/books/ledger/' + charges + '?from=' + D + '&to=' + D);
    ok('the ledger reads them back', ledger.status === 200 && JSON.stringify(ledger.body.lines.filter((l) => l.entry_id === made.body.entry_id).map((l) => l.note).sort()) === JSON.stringify([RENT, null].sort()), said(ledger));
    const long = await journal('x'.repeat(201), 'long-' + RUN);
    ok('201 characters are refused and nothing is posted', long.status === 422 && !(long.body && long.body.entry_id), said(long));
    const broken = await journal('two\nlines', 'nl-' + RUN);
    ok('a line break is refused', broken.status === 422, said(broken));
    const corrected = await call(who, 'POST', '/api/books/entries/' + made.body.entry_id + '/correct', { reason: 'words', client_ref: 'cor-' + RUN, lines: lines('rent of the card machine') });
    const newId = corrected.body && (corrected.body.entry_id || (corrected.body.entry || {}).entry_id);
    ok('a correction carries the words sent with it', corrected.status === 200 && !!newId && JSON.stringify(await stored(newId)) === JSON.stringify(['rent of the card machine', null, DEBIT]), said(corrected));
    const other = await journal(RENT, 'two-' + RUN);
    const undone = await call(who, 'POST', '/api/books/entries/' + other.body.entry_id + '/reverse', { reason: 'not mine' });
    ok('a reversal keeps them', undone.status === 200 && JSON.stringify(await stored(undone.body.entry_id)) === want, said(undone));
  } finally {
    server.close();
  }
  if (pass + fail !== EXPECTED) { console.log('  FAIL ran ' + (pass + fail) + ' checks, expected ' + EXPECTED); fail++; }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
