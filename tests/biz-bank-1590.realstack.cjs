'use strict';
/**
 * tests/biz-bank-1590.realstack.cjs - BUSINESS RUN for api #1590 (bank 1201: one which-statement picker, G-6 null-not-zero, B-1 unsigned counts LIVE sign-offs only), REAL Postgres as cb_app, RLS on, the real routes.
 * HAND FIGURES (written before any run, minor units, AUD, account role bank):
 *   BZ1  shop signs Nov alone: statement 2,121,250 = books 2,121,250, difference 0 -> trial balance bank line (as of 2026-11-28): statement_minor 2121250, books_signed_minor 2121250, unexplained 0, apart 0.
 *   BZ2  a statement that REALLY closes at 0 (books 5,000, difference 5,000): statement_minor is 0 (a real zero stays 0, never null), books_signed_minor 5000, unexplained 5000.
 *   BZ3  May (0), June (700), then July-September unsigned, October (35,432): the unbroken run ends 30 June -> as of 2026-10-31 the line says state earlier, period_to 2026-06-30 (the one picker, run rule).
 *   BZ4  G-6 inverse pair on the reader: a row with NO closing_bank_minor says null (not 0); a real 0 says 0; apartMinor of the null row is null.
 *   BZ5  B-1: a mark (work), then Oct signed, then Oct RE-OPENED: unsigned() = null while the sign-off is live (the mark is before it), and = that mark once it is re-opened (the sign-off no longer hides it).
 * Run: sh toolset/sit-realstack.sh <box> <list> with API_REF=area/bank-api-1201.   CARD 16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'biz1590_test_secret_at_least_32_chars_pad';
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

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'bz' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const expect = (c, said) => { if (!c) throw new Error(said); };
async function kase(id, title, fn) { try { await fn(); ok(id + ' ' + title, true); } catch (e) { ok(id + ' ' + title, false, e.message); } }
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bz-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let b = null; try { b = await res.json(); } catch (_) { b = null; }
  return { status: res.status, body: b };
}
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Bank 1590 ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const M = { tag, id: identity.identity_id };
  M.who = { identity_id: M.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const on = await call(M.who, 'POST', '/api/books/enable', {});
  expect(on.status === 200, 'books on for ' + tag + ' ' + JSON.stringify(on.body));
  M.bank = (await withEntity(M.id, (h) => h.query("SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = 'bank' LIMIT 1", [M.id]))).rows[0].account_id;
  return M;
}
/** a signed statement row as the Bank page's POST stores it (insert-only) */
const sign = (M, from, to, bank, books, diff) => withEntity(M.id, (h) => h.query("INSERT INTO bank_rec_log (entity_id, account_id, kind, period_from, period_to, opening_minor, closing_bank_minor, closing_books_minor, difference_minor, currency, tied) VALUES ($1, $2, 'statement', $3, $4, 0, $5, $6, $7, 'AUD', $8) RETURNING seq", [M.id, M.bank, from, to, bank, books, diff, diff === 0])).then((r) => r.rows[0].seq);
const tbLine = async (M, asOf) => { const r = await call(M.who, 'GET', '/api/books/trial-balance?asOf=' + asOf); expect(r.status === 200, 'trial balance ' + r.status); return ((r.body && r.body.bank) || [])[0] || null; };

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    console.log('\n== BIZ-BANK-1590 · run ' + RUN + ' ==');
    const M1 = await business('1'), M2 = await business('2'), M3 = await business('3'), M5 = await business('5');
    await sign(M1, '2026-11-01', '2026-11-28', 2121250, 2121250, 0);
    await sign(M2, '2026-11-01', '2026-11-28', 0, 5000, 5000);
    await sign(M3, '2026-05-01', '2026-05-31', 100000, 100000, 0); await sign(M3, '2026-06-01', '2026-06-30', 100000, 100000, 700); await sign(M3, '2026-10-01', '2026-10-31', 100000, 100000, 35432);

    await kase('BZ1', 'a real statement figure is still said: statement 2121250, books 2121250, unexplained 0, apart 0', async () => {
      const l = await tbLine(M1, '2026-11-28');
      expect(l && l.statement_minor === 2121250 && l.books_signed_minor === 2121250 && Number(l.unexplained_minor) === 0 && !l.apart_minor, JSON.stringify(l));
    });
    await kase('BZ2', 'a statement that really closes at 0 says 0 (never null): books 5000, unexplained 5000', async () => {
      const l = await tbLine(M2, '2026-11-28');
      expect(l && l.statement_minor === 0 && l.books_signed_minor === 5000 && Number(l.unexplained_minor) === 5000, JSON.stringify(l));
    });
    await kase('BZ3', 'May, June signed, Jul-Sep hole, Oct signed: as of 31 Oct the line is the run to 30 June, never October', async () => {
      const l = await tbLine(M3, '2026-10-31');
      expect(l && l.state === 'earlier' && String(l.period_to).slice(0, 10) === '2026-06-30', JSON.stringify(l));
    });
    await kase('BZ4', 'G-6 on the reader: no closing_bank_minor says null, a real 0 says 0, apart of the null row is null', async () => {
      const S = require(path.join(API, 'lib', 'bank-status.js'));
      expect(S.statementMinor({ closing_books_minor: 2121250 }) === null && S.statementMinor({ closing_bank_minor: '' }) === null, 'a missing closing read as a number');
      expect(S.statementMinor({ closing_bank_minor: 0 }) === 0 && S.statementMinor({ closing_bank_minor: '0' }) === 0, 'a real 0 lost');
      expect(S.booksSignedMinor({}) === null && S.booksSignedMinor({ closing_books_minor: 2121250 }) === 2121250, 'books figure');
      const Log = require(path.join(API, 'lib', 'bank-rec-log.js'));
      const line = Log.tbBankOf([{ account_id: M1.bank, currency: 'AUD', period_to: '2026-11-28', difference_minor: 0, closing_books_minor: 2121250 }], [], '2026-11-28', [], [{ account_id: M1.bank, code: '1500', name: 'Bank' }], 'AUD')[0];
      expect(line.statement_minor === null, 'a null closing is said as ' + line.statement_minor);
    });
    await kase('BZ5', 'B-1: a mark made before a sign-off is hidden while it is live, waiting again once re-opened', async () => {
      const Log = require(path.join(API, 'lib', 'bank-rec-log.js'));
      await withEntity(M5.id, (h) => h.query("INSERT INTO bank_rec_log (entity_id, account_id, kind, line_key, act, note) VALUES ($1, $2, 'mark', 'work:1', 'note', 'work before the sign-off')", [M5.id, M5.bank]));
      const seq = await sign(M5, '2026-10-01', '2026-10-31', 100000, 100000, 0);
      const live = await withEntity(M5.id, (h) => Log.unsigned(h, M5.id));
      expect(live === null, 'a live sign-off after the mark: nothing waiting, got ' + JSON.stringify(live));
      await withEntity(M5.id, (h) => h.query("INSERT INTO bank_rec_log (entity_id, account_id, kind, line_key, act, note) VALUES ($1, $2, 'mark', $3, 'note', 'owner re-opened it')", [M5.id, M5.bank, 'reopen:' + seq]));
      const after = await withEntity(M5.id, (h) => Log.unsigned(h, M5.id));
      expect(after && /work before the sign-off/.test(JSON.stringify(after)), 'once re-opened the earlier mark waits again, got ' + JSON.stringify(after));
    });
  } finally { await new Promise((r) => server.close(r)); }
  console.log('\nbiz-bank-1590: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('FAIL ' + e.stack); process.exit(1); });
