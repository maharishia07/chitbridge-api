'use strict';
/**
 * tests/bank-signoff-net.realstack.cjs - lane BNK-new-4: the REAL SQL of the sign-off's listed-items proof (outstandingOf, previousOf) on real Postgres as cb_app (RLS on), through the real routes.
 * The offline file (tests/bank-signoff-net.test.cjs) swaps those two functions for fakes; this one runs them, so a SQL fault (the GROUP BY the first draft had) cannot hide.
 * Harness: the fake-auth + business/ledgerOn helpers of tests/bank-rec-seats.realstack.cjs and tests/adviser-bank.realstack.cjs (copied small, not widened: they are file-local there).
 * TWO SCHEMAS: NET_SCHEMA=after (default: the b937 columns exist) or NET_SCHEMA=before (the three columns and four constraints are dropped IN THE THROWAWAY DATABASE ONLY). Both need
 *   ADMIN_DATABASE_URL (a postgres-role URL on the same throwaway db) to apply or drop b937; the file refuses any host that is not localhost, the compose db or a SIT box. Run the file twice: after, then before.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> ADMIN_DATABASE_URL=postgres://postgres:...@<same host>/<same db> NET_SCHEMA=after node tests/bank-signoff-net.realstack.cjs   CARD 16-finance/bank-reconciliation-and-bank-rail
 * HAND FIGURES (AUD minor units; shop F, bank account B; D = the shop's yesterday, T = today, N = the shop clock's tomorrow). Books closing on B at each sign-off is READ from the ledger's own reader (books-closing), never typed;
 * the bank closing is books + exceptions, exceptions = -(sum Dr-Cr of the listed entries).
 *   entries before S1 (all dated D): C1 cheque Cr 50000 · R Cr 30000 then reversed (net 0) · M Cr 20000 and ACCEPTED by a mark · X Cr 10000 (auto-matched on the page: no mark, never listed) · Z a journal between two other accounts.  Books at D = -80000.
 *   S1 (to D): items [C1], exceptions 50000, bank -30000 -> signs; the row keeps C1.
 *   refused before S1, each with nothing stored: r1 gap 500.00 with no list (items absent) -> "Update this page" · r2 items [] but exceptions 50000 · r3 items [C1] but exceptions 40000 · r4 the reversed R listed · r5 the marked M listed
 *     r6 Z listed (no line on this account) · r7 an entry of another shop · r8 C1 listed twice · r9 an id that is not an id.
 *   entries after S1: D1 deposit Dr 30000 (T) · C2 cheque Cr 20000 (T) · L a LATE entry dated D, Cr 15000, posted after S1.  Books at T = -85000.
 *   S2 (to T): items [C1, D1, C2, L] = -50000 + 30000 - 20000 - 15000 = -55000, exceptions 55000, bank -30000 -> signs (both signs; the cheque carried; the late entry passes the date rule). Refused first: X listed too (an old entry S1 did not list): after b937 = refused (older); before b937 = signs with "The date limit was not applied".
 *   S2 again (same period, other file hash) -> signs, its base is S1 (strictly earlier), never itself. S3 (to N): the same four items -> signs: the cheque C1 carried a third time.
 *   shop G: Dr bank 100000 dated D, nothing outstanding: items [] exceptions 0 -> signs, the list kept as [] (after). A kept file closing 900.00 signed at 1,000.00 with file_sha256 -> refused BANK_SIGNOFF_CLOSING_DIFFERS; a kept file closing 1,000.00 with the key -> signs, closing_source file;
 *   the older page (no key, 16-char file_hash, the first file kept) -> signs as today, closing_source null.
 *   after b937 only: the row constraints refuse a mark row carrying a list, a list without its net, and 501 items.
 * DATE TRAPS (named): if D and T fall either side of 1 July (the shop's FY start) the books closing at T is not -85000 and the run fails for that reason, once a year; S3 is skipped (printed, not counted) when the shop clock's tomorrow is not after T.
 * NOT COVERED (named): a chit-linked entry and a payment-linked entry (their LEFT JOINs run with no match here: the SQL is checked for syntax and grouping, not for those two matches); a reopened previous sign-off.
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const hostOk = (u) => { const p = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(u || ''); return p && ALLOWED_HOSTS.test(p[2]) ? p[1] : null; };
if (hostOk(url) !== 'cb_app') { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
const MODE = process.env.NET_SCHEMA === 'before' ? 'before' : 'after'; /* tests/bank-signoff-net-before.realstack.cjs sets the word for the second run */
const ADMIN = process.env.ADMIN_DATABASE_URL || process.env.CB_OWNER_DB_URL || ''; /* sit-realstack.sh gives the second name */
if (!hostOk(ADMIN)) { console.error('REFUSED: needs ADMIN_DATABASE_URL (postgres role, the same throwaway db) to set the schema for NET_SCHEMA=' + MODE); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bnknew4_test_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const express = require('express');
const API = path.join(__dirname, '..');
const { shopDayAt } = require('./lib/shop-day.cjs');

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

const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'bn4' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const D = shopDayAt(-1, ZONE), T = shopDayAt(0, ZONE);
const clockTomorrow = () => { const E = require(path.join(API, 'lib', 'books-engines')); return E.addDays(E.ymd(require(path.join(API, 'lib', 'shop-clock')).now()), 1); };
const N = clockTomorrow();
const NET_CODE = 'BANK_SIGNOFF_NET_UNPROVEN';

async function adminRun(sqls) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: ADMIN });
  await client.connect();
  try { for (const sql of sqls) await client.query(sql); } finally { await client.end(); }
}
async function setSchema() {
  const file = fs.readFileSync(path.join(API, 'migrations', 'b937_bank_rec_log_timing_items.sql'), 'utf8');
  if (MODE === 'after') return adminRun([file]); /* safe to repeat */
  await adminRun(['ALTER TABLE bank_rec_log DROP CONSTRAINT IF EXISTS bank_rec_log_timing_kind_chk, DROP CONSTRAINT IF EXISTS bank_rec_log_timing_all_or_none_chk, DROP CONSTRAINT IF EXISTS bank_rec_log_timing_items_chk, DROP CONSTRAINT IF EXISTS bank_rec_log_timing_source_chk, DROP COLUMN IF EXISTS timing_minor, DROP COLUMN IF EXISTS timing_items, DROP COLUMN IF EXISTS timing_source']);
}

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Net ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bn-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let parsed = null;
  try { parsed = await res.json(); } catch (_) { parsed = null; }
  return { status: res.status, body: parsed };
}
async function ledgerOn(M) {
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const on = await call(ownerOf(M), 'POST', '/api/books/enable', {});
  ok('the ledger of ' + M.tag + ' is on', on.status === 200, JSON.stringify(on));
  await require('./lib/shop-day.cjs').beganLongAgo(M);
}
async function accountsOf(M) {
  const rows = (await withEntity(M.id, (h) => h.query('SELECT account_id, code, role FROM ledger_account WHERE entity_id = $1 AND NOT is_group ORDER BY code', [M.id]))).rows;
  const bank = rows.find((r) => r.role === 'bank'), others = rows.filter((r) => r.role !== 'bank' && !/tax|gst|bas/i.test(String(r.role || '')));
  return { bank, k1: others.find((r) => r.role === 'sales') || others[0], k2: others[others.length - 1] };
}
/** post a journal entry: dr/cr on the shop's bank (or between k1 and k2 when `between`), by owner; → { entry_id, entry_no } */
async function post(M, A, tag, date, bankDr, bankCr, between) {
  const lines = between ? [{ code: A.k1.code, dr_minor: between }, { code: A.k2.code, cr_minor: between }] : bankDr ? [{ code: A.bank.code, dr_minor: bankDr }, { code: A.k1.code, cr_minor: bankDr }] : [{ code: A.k1.code, dr_minor: bankCr }, { code: A.bank.code, cr_minor: bankCr }];
  const ref = RUN + tag;
  const made = await call(ownerOf(M), 'POST', '/api/books/entries', { narration: 'net ' + tag, date, lines, client_ref: ref });
  if (made.status !== 200 && made.status !== 201) throw new Error('post ' + tag + ' ' + made.status + ' ' + JSON.stringify(made.body).slice(0, 300));
  const row = (await withEntity(M.id, (h) => h.query('SELECT entry_id::text AS entry_id, entry_no FROM journal_entry WHERE entity_id = $1 AND source_ref LIKE $2', [M.id, '%' + ref]))).rows[0];
  if (!row) throw new Error('entry not found ' + tag);
  return row;
}
const closing = async (M, A, day) => withEntity(M.id, (h) => require(path.join(API, 'lib', 'books-closing')).closingAsAt(h, M.id, A.bank, day, 'AUD'));
const hashOf = () => crypto.randomBytes(8).toString('hex'); /* the page's 16-char file_hash */
/** the sign-off body for a day: books read from the ledger; bank = books + exceptions */
async function body(M, A, from, to, items, exceptions, extra) {
  const books = await closing(M, A, to);
  const b = { account: A.bank.code, period_from: from, period_to: to, opening_minor: 0, closing_bank_minor: books + exceptions, closing_books_minor: books, difference_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: hashOf() };
  if (exceptions !== undefined) b.exceptions_minor = exceptions;
  if (items) b.timing_items = items.map((x) => ({ entry_id: x.entry_id }));
  return Object.assign(b, extra || {});
}
const signed = (M, b) => call(ownerOf(M), 'POST', '/api/books/bank/statements', b);
const rowsOf = async (M) => (await withEntity(M.id, (h) => h.query("SELECT seq, period_to::text AS period_to, closing_source, tied FROM bank_rec_log WHERE entity_id = $1 AND kind = 'statement' ORDER BY seq", [M.id]))).rows;
const timingRows = async (M) => (await withEntity(M.id, (h) => h.query("SELECT seq, timing_minor::text AS timing_minor, timing_items, timing_source FROM bank_rec_log WHERE entity_id = $1 AND kind = 'statement' ORDER BY seq", [M.id]))).rows;
const refusedWith = (r, code) => r.status === 409 && r.body && (r.body.code === code || JSON.stringify(r.body).includes(code));
async function kase(id, title, fn) { try { await fn(); ok(id + ' ' + title, true); } catch (e) { ok(id + ' ' + title, false, e.message); } }
const expect = (c, said) => { if (!c) throw new Error(said); };

async function main() {
  await setSchema();
  const F = await business('f'), G = await business('g'), Y = await business('y');
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const M of [F, G, Y]) await ledgerOn(M);
    const AF = await accountsOf(F), AG = await accountsOf(G), AY = await accountsOf(Y);
    ok('the schema is as asked: ' + MODE + ' b937', (await withEntity(F.id, (h) => h.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'bank_rec_log' AND column_name IN ('timing_minor','timing_items','timing_source')"))).rows[0].n === (MODE === 'after' ? 3 : 0));
    const C1 = await post(F, AF, 'c1', D, 0, 50000);
    const R = await post(F, AF, 'r', D, 0, 30000);
    const rev = await call(ownerOf(F), 'POST', '/api/books/entries/' + R.entry_id + '/reverse', { reason: 'net test reversal', date: D });
    expect(rev.status === 200 || rev.status === 201, 'reverse R ' + rev.status + JSON.stringify(rev.body).slice(0, 200));
    const M1 = await post(F, AF, 'm', D, 0, 20000);
    const FP = RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24);
    const mk = await call(ownerOf(F), 'POST', '/api/books/bank/marks', { account: AF.bank.code, file_hash: FP.slice(0, 24), marks: [{ act: 'accept', key: 'bank:' + FP.slice(0, 24) + '-1', how: 'matched', ledger: [String(M1.entry_no)] }] });
    expect(mk.status === 201, 'accept M ' + mk.status + JSON.stringify(mk.body).slice(0, 200));
    const X = await post(F, AF, 'x', D, 0, 10000);
    const Z = await post(F, AF, 'z', D, 0, 0, 1000);
    const Yentry = await post(Y, AY, 'y', D, 0, 40000);
    expect((await closing(F, AF, D)) === -80000, 'books at D are -80000, read ' + (await closing(F, AF, D)));

    const refuse = async (id, title, items, exceptions, want, words) => kase(id, title, async () => {
      const r = await signed(F, await body(F, AF, D, D, items, exceptions));
      expect(refusedWith(r, want), 'want 409 ' + want + ', got ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 300));
      if (words) expect(new RegExp(words).test(JSON.stringify(r.body)), 'words ' + words + ': ' + JSON.stringify(r.body).slice(0, 300));
    });
    await refuse('r1', 'a gap of 500.00 with no list: refused, "Update this page"', null, 50000, NET_CODE, 'Update this page');
    await refuse('r2', 'an empty list but exceptions 50000: refused', [], 50000, NET_CODE);
    await refuse('r3', 'C1 listed but exceptions 40000: refused', [C1], 40000, NET_CODE);
    await refuse('r4', 'the reversed R listed: refused', [R], 30000, NET_CODE);
    await refuse('r5', 'the marked M listed: refused', [M1], 20000, NET_CODE);
    await refuse('r6', 'Z (no line on this account) listed: refused', [Z], 0, NET_CODE);
    await refuse('r7', 'an entry of another shop listed: refused', [Yentry], 40000, NET_CODE);
    await refuse('r8', 'C1 listed twice: refused', [C1, C1], 100000, NET_CODE);
    await refuse('r9', 'an id that is not an id: refused', [{ entry_id: 'nope' }], 0, NET_CODE);
    await refuse('r10', 'a bank-only fee of 25.00 (no book entry; the page counts -2500, lists nothing): refused, naming statement lines not in your books', [], -2500, NET_CODE, 'not in your books');
    await refuse('r11', 'a true cheque C1 and a bank-only fee together (page 47500, listed 50000): refused', [C1], 47500, NET_CODE, 'not in your books');
    const markCount = async (key) => (await withEntity(F.id, (h) => h.query("SELECT count(*)::int AS n FROM bank_rec_log WHERE entity_id = $1 AND kind = 'mark' AND line_key = $2", [F.id, key]))).rows[0].n;
    const sendMark = (mark) => call(ownerOf(F), 'POST', '/api/books/bank/marks', { account: AF.bank.code, file_hash: FP.slice(0, 24), marks: [mark] });
    const kfp = (n) => 'bank:' + FP.slice(0, 24) + '-' + n;
    await kase('k1', 'the same accept sent again (a retry): 201, still ONE row, the same seq', async () => {
      const again = await sendMark({ act: 'accept', key: kfp(1), how: 'matched', ledger: [String(M1.entry_no)] });
      expect(again.status === 201 && String(again.body.marks[0].seq) === String(mk.body.marks[0].seq), 'answers the first row: ' + again.status + JSON.stringify(again.body).slice(0, 200));
      expect((await markCount(kfp(1))) === 1, 'one row, not ' + (await markCount(kfp(1))));
    });
    await kase('k2', 'the same note twice: one row; a different note on the line: a second row', async () => {
      const a = await sendMark({ act: 'note', key: kfp(3), text: 'chased the bank' }), b = await sendMark({ act: 'note', key: kfp(3), text: 'chased the bank' });
      expect(a.status === 201 && b.status === 201 && (await markCount(kfp(3))) === 1, 'one note row: ' + (await markCount(kfp(3))));
      await sendMark({ act: 'note', key: kfp(3), text: 'bank answered' });
      expect((await markCount(kfp(3))) === 2, 'a different note is a second row: ' + (await markCount(kfp(3))));
    });
    await kase('k3', 'a different accept on the same line is a new row (newest wins); the same two at once never error', async () => {
      await sendMark({ act: 'accept', key: kfp(2), how: 'matched', ledger: [String(Z.entry_no)] });
      const other = await sendMark({ act: 'accept', key: kfp(2), how: 'matched', ledger: [String(M1.entry_no)] }); /* never X: an accepted X is rightly refused at S2x */
      expect(other.status === 201 && (await markCount(kfp(2))) === 2, 'two rows: ' + (await markCount(kfp(2))));
      const both = await Promise.all([sendMark({ act: 'note', key: kfp(4), text: 'at once' }), sendMark({ act: 'note', key: kfp(4), text: 'at once' })]);
      expect(both.every((r) => r.status === 201) && (await markCount(kfp(4))) <= 2, 'both answered; at most two equal rows (the named limit): ' + (await markCount(kfp(4))));
    });
    await kase('s0', 'nothing was stored by the refusals', async () => expect((await rowsOf(F)).length === 0, 'rows ' + (await rowsOf(F)).length));

    let s1;
    await kase('S1', 'a true cheque of 500.00 (C1) listed, exceptions 50000, bank -30000: signs; an auto-matched X with no mark is not listed and does not matter', async () => {
      const b = await body(F, AF, D, D, [C1], 50000);
      expect(b.closing_bank_minor === -30000, 'bank -30000, built ' + b.closing_bank_minor);
      s1 = await signed(F, b);
      expect(s1.status === 201, 'signs: ' + s1.status + JSON.stringify(s1.body).slice(0, 300));
      const st = s1.body.statement;
      if (MODE === 'after') {
        expect(st.timing_source === 'page_list' && st.timing_minor === 50000 && st.timing_items.length === 1 && st.timing_items[0].entry_no === C1.entry_no && st.timing_items[0].net_minor === -50000, 'the answer carries the item: ' + JSON.stringify(st).slice(0, 400));
        expect(/not against the statement/.test(st.timing_words), 'words say where the list came from: ' + st.timing_words);
        const kept = (await timingRows(F))[0];
        expect(kept.timing_minor === '50000' && kept.timing_source === 'page_list' && kept.timing_items[0].entry_id === C1.entry_id, 'the row keeps it: ' + JSON.stringify(kept));
      } else {
        expect(st.timing_items === null && /not kept/.test(st.timing_words), 'before b937: checked, not kept, said so: ' + JSON.stringify(st).slice(0, 400));
      }
    });
    const D1 = await post(F, AF, 'd1', T, 30000, 0);
    const C2 = await post(F, AF, 'c2', T, 0, 20000);
    const L = await post(F, AF, 'l', D, 0, 15000); /* a LATE entry: dated D, posted after S1 */
    await kase('S2x', MODE === 'after' ? 'X (an old entry S1 did not list) listed at S2: refused, it is older than the last sign-off' : 'before b937 the last sign-off kept no list: X listed at S2 signs and says the date limit was not applied', async () => {
      const b = await body(F, AF, D, T, [C1, D1, C2, L, X], 65000);
      const r = await signed(F, b);
      if (MODE === 'after') expect(refusedWith(r, NET_CODE) && /older entry/.test(JSON.stringify(r.body)), 'refused older: ' + r.status + JSON.stringify(r.body).slice(0, 300));
      else expect(r.status === 201 && /date limit was not applied/.test(r.body.statement.timing_words), 'signs with the words: ' + r.status + JSON.stringify(r.body).slice(0, 300));
    });
    const keepFour = [C1, D1, C2, L];
    await kase('S2', 'both signs (deposit D1 + cheques C1, C2), the cheque carried, the late entry L: exceptions 55000, bank -30000: signs', async () => {
      const b = await body(F, AF, D, T, keepFour, 55000);
      expect(b.closing_books_minor === -85000, 'books at T -85000, read ' + b.closing_books_minor);
      const r = await signed(F, b);
      expect(r.status === 201, 'signs: ' + r.status + JSON.stringify(r.body).slice(0, 300));
      if (MODE === 'after') expect(r.body.statement.timing_items.length === 4, 'four items kept');
    });
    await kase('S2b', 're-sign of the same period (another file hash): signs, its base is S1 and never itself', async () => {
      const r = await signed(F, await body(F, AF, D, T, keepFour, 55000));
      expect(r.status === 201, 'signs: ' + r.status + JSON.stringify(r.body).slice(0, 300));
    });
    if (!(N > T)) console.log('  SKIP S3 (the shop clock day equals T: no third period today); the carried-three-times path is NOT covered in this run');
    else await kase('S3', 'a third month (to ' + N + '): C1 carried a third time: signs', async () => {
      const r = await signed(F, await body(F, AF, T, N, keepFour, 55000));
      expect(r.status === 201, 'signs: ' + r.status + JSON.stringify(r.body).slice(0, 300));
    });

    /* shop G: nothing outstanding; the kept file */
    await post(G, AG, 'g1', D, 100000, 0);
    const text1 = 'Date,Description,Amount,Balance\n' + D + ',deposit,1000.00,900.00\n', text2 = 'Date,Description,Amount,Balance\n' + D + ',deposit,1000.00,1000.00\n';
    const sha = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
    const keep = (text, closingMinor) => call(ownerOf(G), 'POST', '/api/books/bank/statement-files', { account: AG.bank.code, period_from: D, period_to: D, currency: 'AUD', sha256: sha(text), name: 'g-' + hashOf() + '.csv', text, closing_minor: closingMinor });
    await kase('G0', 'a month with nothing outstanding: items [] exceptions 0: signs' + (MODE === 'after' ? ', the list kept as []' : ''), async () => {
      const r = await signed(G, await body(G, AG, D, D, [], 0));
      expect(r.status === 201, 'signs: ' + r.status + JSON.stringify(r.body).slice(0, 300));
      if (MODE === 'after') { const k = (await timingRows(G))[0]; expect(Array.isArray(k.timing_items) && k.timing_items.length === 0 && k.timing_minor === '0', 'the empty list is kept: ' + JSON.stringify(k)); }
    });
    const k1 = await keep(text1, 90000), k2 = await keep(text2, 100000);
    expect(k1.status === 201 && k2.status === 201, 'both statement files kept: ' + k1.status + ' ' + k2.status + JSON.stringify([k1.body, k2.body]).slice(0, 300));
    await kase('G1', 'kept file closing 900.00, signed at 1,000.00, with file_sha256: refused BANK_SIGNOFF_CLOSING_DIFFERS', async () => {
      const r = await signed(G, await body(G, AG, D, D, [], 0, { file_hash: sha(text1).slice(0, 16), file_sha256: sha(text1), closing_typed: false }));
      expect(refusedWith(r, 'BANK_SIGNOFF_CLOSING_DIFFERS'), 'refused: ' + r.status + JSON.stringify(r.body).slice(0, 300));
    });
    await kase('G2', 'kept file closing 1,000.00, signed at 1,000.00, with file_sha256: signs, closing_source file', async () => {
      const r = await signed(G, await body(G, AG, D, D, [], 0, { file_hash: sha(text2).slice(0, 16), file_sha256: sha(text2), closing_typed: false }));
      expect(r.status === 201 && r.body.statement.closing_source === 'file', 'signs as file: ' + r.status + JSON.stringify(r.body).slice(0, 300));
    });
    /* errcode-bank-1217 (errcap 17 Dec): what every page sends today, the 16-char file_hash and no closing_typed, must meet the kept file by its start */
    await kase('G3', 'the page as it is (the 16-char file_hash only, no closing_typed): the kept file closes at 900.00, 1,000.00 signed: refused 409 BANK_SIGNOFF_CLOSING_DIFFERS', async () => {
      const r = await signed(G, await body(G, AG, D, D, [], 0, { file_hash: sha(text1).slice(0, 16) }));
      expect(refusedWith(r, 'BANK_SIGNOFF_CLOSING_DIFFERS') && r.status === 409, 'refused: ' + r.status + JSON.stringify(r.body).slice(0, 300));
    });
    const text3 = 'Date,Description,Amount,Balance\n' + D + ',deposit,1000.00,1000.00\n' + D + ',fee,0.00,1000.00\n';
    const k3 = await keep(text3, 100000);
    expect(k3.status === 201, 'third statement file kept: ' + k3.status + JSON.stringify(k3.body).slice(0, 200));
    await kase('G4', 'the page as it is, the kept file closes at the signed 1,000.00: signs, closing_source not recorded (the request did not say)', async () => {
      const r = await signed(G, await body(G, AG, D, D, [], 0, { file_hash: sha(text3).slice(0, 16) }));
      expect(r.status === 201 && r.body.statement.closing_source == null, 'signs, no source: ' + r.status + JSON.stringify(r.body).slice(0, 300));
    });
    if (MODE === 'after') {
      const bad = async (name, sql, args) => { try { await withEntity(G.id, (h) => h.query(sql, args)); return false; } catch (error) { return error.constraint === name || String(error.message).includes(name); } }; /* the NAMED constraint refused it, not another check */
      await kase('K1', 'the row constraints refuse a mark row carrying a list', async () => expect(await bad('bank_rec_log_timing_kind_chk', "INSERT INTO bank_rec_log (entity_id, account_id, kind, line_key, act, note, timing_minor, timing_items, timing_source) VALUES ($1, $2, 'mark', 'k', 'note', 'n', 0, '[]'::jsonb, 'page_list')", [G.id, AG.bank.account_id]), 'accepted a mark with a list'));
      await kase('K2', 'a list without its net is refused (all or none)', async () => expect(await bad('bank_rec_log_timing_all_or_none_chk', "INSERT INTO bank_rec_log (entity_id, account_id, kind, file_hash, period_from, period_to, opening_minor, closing_bank_minor, closing_books_minor, difference_minor, currency, tied, timing_items, timing_source) VALUES ($1, $2, 'statement', 'h', $3, $3, 0, 0, 0, 0, 'AUD', true, '[]'::jsonb, 'page_list')", [G.id, AG.bank.account_id, D]), 'accepted a list without a net'));
      await kase('K3', '501 items are refused', async () => expect(await bad('bank_rec_log_timing_items_chk', "INSERT INTO bank_rec_log (entity_id, account_id, kind, file_hash, period_from, period_to, opening_minor, closing_bank_minor, closing_books_minor, difference_minor, currency, tied, timing_minor, timing_items, timing_source) VALUES ($1, $2, 'statement', 'h2', $3, $3, 0, 0, 0, 0, 'AUD', true, 0, (SELECT jsonb_agg(i) FROM generate_series(1, 501) i), 'page_list')", [G.id, AG.bank.account_id, D]), 'accepted 501 items'));
    }
  } finally {
    server.close();
  }
  console.log('\nbank-signoff-net.realstack (' + MODE + ' b937): ' + pass + ' passed, ' + fail + ' failed · ' + (pass + fail) + ' checks');
  process.exit(fail ? 1 : 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
