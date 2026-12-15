'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-same-again-page.realstack.cjs — BANK-TICK-SAME-AGAIN-1, the PAGE's own code on the REAL books: the web's Bank sheet modules (bank-preview.js, cap-bank-post.js, as the browser loads them) are
 * driven in node with their api call answered by the real express routes on a real Postgres as cb_app (RLS on). No browser: the question, the two answers and the sign-off figure are what the person's click ends in.
 * NEEDS the web files beside this repo (../chitbridge-web/public): refused (FAIL, never a skip) when they are not there. The runner ships them with WEB_REF (see the PR).
 * HAND-COMPUTED (AUD, minor units): customer C owes nothing; the bank statement has ONE line, 500.00 in from C.
 *   A  a hand receipt of 500.00 to the BANK; the line is posted by the page: the books ask (nothing added, asking 1, no second row), onBank true. "Same money": nothing posted, books bank 500.00 = the statement, difference 0, ONE payment row.
 *   B  the same, then "A second payment": the page resends with the seen code and the same client_ref: ONE more row, TWO in all, books bank 1,000.00.
 *   K  the engine ties the line to the KNOWN customer (needs you): the page draws "Use this party", the press (resolveLine) takes it, the books ask for the BANK hand receipt of 500.00, "Same money" posts nothing, ONE row (BANK-KNOWN-PARTY-1, web #1223).
 *   C  a hand receipt of 500.00 as CASH: the page is asked, onBank false, "Same money" is refused, the line stays open; books bank 0.00, cash 500.00 (the difference of 500.00 stays and is shown).
 * Sign-in is a stand-in as tests/bank-same-again.realstack.cjs. Throwaway database only. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-same-again-page.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'sameagain_test_secret_at_least_32_chars_pad';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');
const WEB = path.join(process.env.CB_WEB_REPO ? path.resolve(process.env.CB_WEB_REPO) : path.join(API, '..', 'chitbridge-web'), 'public'); /* CI checks the web out inside the workspace (CB_WEB_REPO); a SIT box lays it beside the api */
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
const EXPECTED = 19;
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const RUN = 'sp' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Same page ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'sp-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const day = shopToday('Australia/Sydney'); /* the shop is AU / Australia/Sydney (see bank-same-again.realstack.cjs): a bare shopToday call is Asia/Kolkata's day */
||||||| 0f841ae6d
const day = a bare shopToday call;
const LINES = [{ date: day, narration: 'Customer C', credit_minor: 50000, debit_minor: 0 }];
const REFS = ['bank:' + 'b'.repeat(23) + '0-1'];
const money = (minor) => ({ amount_minor: minor, currency: 'AUD' });

async function main() {
  if (!fs.existsSync(path.join(WEB, 'app', 'bank-preview.js'))) { console.log('  FAIL the web files are not beside this repo: ' + WEB); process.exit(1); }
  const pub = (rel) => path.join(WEB, rel);
  require(pub('app/shop-time.js'));
  const PRE = require(pub('app/bank-preview.js')), POST = require(pub('app/cap-bank-post.js'));
  /* the page's own party box for one line (bank-preview-ui-parts.js), painted with stand-in globals for the browser's esc / tx */
  globalThis.esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  globalThis.tx = (s) => s;
  globalThis.CBBankPreview = { looksLike: () => '', sentenceOf: () => '', dateText: (d) => d, NEEDS_WORDS: {}, STATE_WORDS: {}, asWritten: () => 'Customer C' };
  const PARTS = require(pub('app/bank-preview-ui-parts.js'));
  const partyBoxOf = (ctl, item) => { const ctx = { cfg: { controller: () => ctl, currency: 'AUD' }, escapeHtml: globalThis.esc, dataKey: (k) => k, amountText: String, tag: (a, b) => b }; PARTS.build(ctx); return ctx.partyBox(item); };
  const closingOf = async (who, code) => {
    const b = (await call(who, 'GET', '/api/books/ledger/' + code)).body || {};
    return Number(b.closing_minor != null ? b.closing_minor : (b.balance_minor != null ? b.balance_minor : (b.closing && b.closing.balance_minor)));
  };
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const [tag, mode, known] of [['b', 'bank'], ['c', 'cash'], ['k', 'bank', true]]) {
      const M = await business(tag), C = await business('c' + tag);
      await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
      await withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [M.id, C.id, 'Customer C']));
      const own = ownerOf(M);
      await call(own, 'POST', '/api/books/enable', {});
      const accounts = (await call(own, 'GET', '/api/books/accounts')).body;
      const list = accounts.accounts || accounts.rows || accounts;
      const bankA = list.find((a) => a.role === 'bank'), cashA = list.find((a) => a.role === 'cash');
      const rowsOf = () => withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM books_payment WHERE entity_id = $1 AND party_id = $2', [M.id, C.id])).then((r) => r.rows[0].n);
      const hand = await call(own, 'POST', '/api/books/payments', { party_id: C.id, direction: 'in', amount_minor: 50000, mode, received_at: day, allocate: 'none', reference: 'h-' + RUN + tag, client_ref: 'h-' + RUN + tag });
      ok(tag + ' (' + mode + ') the hand receipt of 500.00 posts', hand.status === 200, JSON.stringify([hand.status, hand.body]));
      /* the page's api(key, { body }): only the payment door is used by this line (the party is the existing C) */
      const calls = [];
      const api = async (key, o) => {
        if (key !== 'booksPayRecord') throw new Error('unexpected api key ' + key);
        calls.push(JSON.parse(JSON.stringify(o.body)));
        const r = await call(own, 'POST', '/api/books/payments', o.body);
        if (r.status >= 300) { const failure = new Error((r.body && (r.body.message || r.body.error)) || 'refused'); failure.status = r.status; failure.data = r.body; throw failure; }
        return r.body;
      };
      let resolvedKnown = false; /* the KNOWN-party line: the engine already tied the line to the customer, so it needs you until the page's "Use this party" press (resolveLine) */
      const knownParty = { status: 'existing', id: C.id, name: 'Customer C', kind: 'customer' };
      const engine = {
        recon: {
          parse: () => ({ ok: true, lines: LINES, warnings: [], skipped: [], opening_minor: 0, closing_minor: 0 }),
          match: () => ({ matched: [], unmatched_stmt: LINES.map((l, i) => Object.assign({ i }, l)), unmatched_ledger: [] }),
          nearMatches: () => ({}),
          suggest: (line) => ({ event: { type: 'payment_received', date: line.date, amount: line.credit_minor / 100, party: C.id }, amount_minor: line.credit_minor, open_bills: [] })
        },
        entry: { resolve: (line) => (known ? ((resolvedKnown = true), { ok: true, event: { type: 'payment_received', date: line.date, amount: line.credit_minor / 100, party: C.id }, amount_minor: line.credit_minor, open_bills: [] }) : { ok: true }) },
        project: {
          refsOf: () => REFS,
          project: (lines) => ({ ok: true, currency: 'AUD', lines: lines.map((l, i) => ({ i, state: known && !resolvedKnown ? 'needs_you' : 'proposed', ready: !known || resolvedKnown, blockers: [], ref: REFS[i], entry: known && !resolvedKnown ? null : { lines: [] }, party: known ? knownParty : null, tax: null })), ledger: [], brs: null, totals: { entries: 1, in: money(50000), out: money(0), tax: money(0), from: day, to: day }, counts: { lines: 1, in_books: 0, proposed: 1, ready: 1, needs_you: 0 }, parties_to_create: [] })
        }
      };
      const open = () => {
        const ctl = PRE.create({ engine, currency: 'AUD', statementCurrency: () => 'AUD', account: 'Demo', ledger: () => ({ lines: [], opening_minor: 0 }), post: POST.adapter({ api, who: { role: 'owner' }, statementCode: () => bankA.code }), lockedMonth: null });
        ctl.load('ok', 'x.csv');
        return ctl;
      };
      const ctl = open();
      if (known) {
        const keyK = ctl.view().items[0].key;
        ok('k the line needs you and the page draws the "Use this party" door for the known customer', ctl.view().items[0].state === 'needs_you' && /data-act="resolve"[^>]*>Use this party</.test(partyBoxOf(ctl, ctl.view().items[0])), partyBoxOf(ctl, ctl.view().items[0]));
        ok('k the press (resolveLine, the same act) takes the line as the known customer', ctl.resolveLine(keyK).ok === true && ctl.view().items[0].state !== 'needs_you', JSON.stringify(ctl.view().items[0].state));
      }
      const done = await ctl.postReady();
      const key = ctl.view().items[0].key, asked = ctl.view().results[key];
      ok(tag + ' the page is asked: nothing added, asking 1, no second row', done.added === 0 && done.asking === 1 && (await rowsOf()) === 1, JSON.stringify([done, await rowsOf()]));
      ok(tag + ' the question says ' + (mode === 'bank' ? 'the hand receipt IS on this bank ledger (onBank true)' : 'the hand receipt is NOT on the bank (onBank false)'), asked && asked.needs === 'same_again' && asked.onBank === (mode === 'bank'), JSON.stringify(asked));
      if (known) {
        ok('k "Same money" posts nothing and names the entry, ONE row', ctl.sameMoney(key).ok === true && (await rowsOf()) === 1 && /Already recorded as/.test(String(ctl.view().results[key].why)), JSON.stringify(ctl.view().results[key]));
      } else if (mode === 'bank') {
        ok('b "Same money" posts nothing and names the entry', ctl.sameMoney(key).ok === true && (await rowsOf()) === 1 && /Already recorded as/.test(String(ctl.view().results[key].why)), JSON.stringify(ctl.view().results[key]));
        ok('b the sign-off: books bank 500.00 against a statement of 500.00, difference 0', (await closingOf(own, bankA.code)) === 50000, String(await closingOf(own, bankA.code)));
        const again = open();
        await again.postReady();
        const k2 = again.view().items[0].key;
        ok('b "A second payment" is offered and taken', again.secondPayment(k2).ok === true);
        const sent = calls.length;
        const second = await again.postReady();
        ok('b it resends with the seen code and the same client_ref: ONE more row, TWO in all', second.added === 1 && calls[calls.length - 1].client_ref === calls[sent - 1].client_ref && JSON.stringify(calls[calls.length - 1].acknowledge) === JSON.stringify(['same_again']) && (await rowsOf()) === 2, JSON.stringify([second, calls[calls.length - 1], await rowsOf()]));
        ok('b books bank 1,000.00 (two payments, the person said so)', (await closingOf(own, bankA.code)) === 100000, String(await closingOf(own, bankA.code)));
      } else {
        ok('c "Same money" is refused for a cash receipt and the line stays open', ctl.sameMoney(key).ok === false && ctl.view().results[key].needs === 'same_again' && (await rowsOf()) === 1);
        const bankClose = await closingOf(own, bankA.code), cashClose = await closingOf(own, cashA.code);
        ok('c the sign-off: books bank 0.00, cash 500.00, so the difference of 500.00 against the statement stays and is shown', bankClose === 0 && cashClose === 50000, JSON.stringify([bankClose, cashClose]));
      }
    }
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail || pass < EXPECTED) { console.log(fail ? '' : 'FAIL only ' + pass + ' of ' + EXPECTED + ' checks ran'); process.exitCode = 1; }
  process.exit(process.exitCode || 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
