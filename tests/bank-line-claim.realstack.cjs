'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-line-claim.realstack.cjs — FIN-207 slice 2: THE DATABASE HOLDS ONE BANK LINE ONCE (b971), on a REAL Postgres as cb_app (RLS on), through the real routes and writer.
 * Figures (AUD, minor units): each line is 44.00 out (4400). Needs b971 on the database (without it the file says so and fails: slice 1's own file covers that state).
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-line-claim.realstack.cjs
 * CARD      14-accounting/books-posting
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankclaim_test_secret_at_least_32_chars_pad';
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

const EXPECTED = 24; /* the checks below, counted: fewer ran = a failure */
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 500);
const RUN = 'bc' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();
const FP = (RUN.replace(/[^0-9a-f]/g, 'c') + 'c'.repeat(24)).slice(0, 24);
const lineRef = (n) => 'bank:' + FP + '-' + n;
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bc-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
async function shopOf(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Bank claim ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const biz = { id: identity.identity_id, bridgeId, name: identity.display_name };
  await withEntity(biz.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, biz.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, biz.id));
  biz.own = { identity_id: biz.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name };
  const on = await call(biz.own, 'POST', '/api/books/enable', {});
  if (on.status !== 200) throw new Error('enable ' + said(on));
  return biz;
}
const claims = (M, ref) => withEntity(M.id, (h) => h.query('SELECT entry_id, payment_id, chit_id FROM books_bank_line WHERE entity_id = $1 AND bank_line = $2', [M.id, ref])).then((r) => r.rows);
const entries = (M) => withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1', [M.id])).then((r) => r.rows[0].n);
const claimAs = (M, ref, holder, self) => withEntity(M.id, (h) => require(path.join(API, 'lib', 'bank-line-claim.js')).claim(h, M.id, ref, holder, self));

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const there = await query("SELECT to_regclass('public.books_bank_line') IS NOT NULL AS there");
  if (!there.rows[0].there) throw new Error('b971 is not on this database: run migrations/b971_bank_line_claim.sql first');
  const M = await shopOf('m'), N = await shopOf('n');
  try {
    const event = (biz, ref) => call(biz.own, 'POST', '/api/books/events', { kind: 'drawings', amount_minor: 4400, date: day, paid_from: 'bank', client_ref: ref, narration: 'Line ' + ref.slice(-3) });

    /* 1 — a posting claims its line; a reversal releases it; it can be booked again */
    const first = await event(M, lineRef(1));
    const held = await claims(M, lineRef(1));
    ok('a posting claims its line for its own entry', first.status === 200 && held.length === 1 && held[0].entry_id === first.body.entry_id, said(first) + JSON.stringify(held));
    const replay = await event(M, lineRef(1));
    ok('the same press again is the same entry, not a refusal', replay.status === 200 && (await claims(M, lineRef(1))).length === 1, said(replay));
    const back = await call(M.own, 'POST', '/api/books/entries/' + first.body.entry_id + '/reverse', { reason: 'test reversal' });
    ok('a reversal releases the claim (the database does it)', back.status === 200 && (await claims(M, lineRef(1))).length === 0, said(back));
    const manual = await call(M.own, 'POST', '/api/books/contra', { from: 'bank', to: 'cash', amount_minor: 4400, date: day, client_ref: lineRef(1) });
    ok('and the line can be booked again, claimed anew', manual.status === 200 && (await claims(M, lineRef(1))).length === 1, said(manual));

    /* 2 — the database refuses even where the look sees nothing: another holder the look cannot read */
    const ghost = crypto.randomUUID();
    ok('a free line is claimed', (await claimAs(M, lineRef(2), { entry_id: ghost }, {})) === null);
    const before = await entries(M);
    const refused = await event(M, lineRef(2));
    ok('a held line is refused 409 EVENT_REF_REUSED', refused.status === 409 && refused.body.code === 'EVENT_REF_REUSED', said(refused));
    ok('and nothing of that posting is kept', (await entries(M)) === before, before + ' -> ' + (await entries(M)));

    /* 3 — a waiting bank sale holds its line against a books door, and its own posting may pass */
    const sale = crypto.randomUUID();
    await withEntity(M.id, (h) => h.query("INSERT INTO chit_header (chit_id, entity_id, sender_entity_id, sender_entity_bridge_id, sender_entity_display_name, direction, role, business_json) VALUES ($1, $2, $2, $3, $4, 'sent', 'Act', $5::jsonb)", [sale, M.id, M.bridgeId, M.name, JSON.stringify({ bank_line: lineRef(3), client_ref: 'k-' + RUN, till: { id: 'BANK' } })])); /* the bill the send writes with the claim: its own key is how a replay is known */
    ok('a sale claims at send', (await claimAs(M, lineRef(3), { chit_id: sale }, { client_ref: 'k-' + RUN })) === null);
    const blocked = await event(M, lineRef(3));
    ok('a books door sees the waiting sale and says so', blocked.status === 409 && /sale of yours waiting/.test(JSON.stringify(blocked.body)), said(blocked));
    ok('the sale’s own posting is not a conflict, and writes no second claim', (await claimAs(M, lineRef(3), { entry_id: crypto.randomUUID() }, { source_ref: 'chit:' + sale })) === null && (await claims(M, lineRef(3)))[0].chit_id === sale);
    ok('the sale’s replay under its own key passes', (await claimAs(M, lineRef(3), { chit_id: crypto.randomUUID() }, { client_ref: 'k-' + RUN })) === null);
    await withEntity(M.id, (h) => h.query("INSERT INTO chit_status (chit_id, entity_id, current_status, direction) VALUES ($1, $2, 'cancelled', 'sent')", [sale, M.id]));
    const freed = await event(M, lineRef(3));
    ok('the sale cancelled with nothing posted: its claim is given up to the next asker', freed.status === 200 && (await claims(M, lineRef(3)))[0].entry_id === freed.body.entry_id, said(freed));

    /* 4— two rows of one transaction are one claim; another shop's line is another line */
    const both = await withEntity(M.id, async (h) => {
      const claim = require(path.join(API, 'lib', 'bank-line-claim.js')).claim;
      return [await claim(h, M.id, lineRef(4), { entry_id: crypto.randomUUID() }, {}), await claim(h, M.id, lineRef(4), { entry_id: crypto.randomUUID() }, {})];
    });
    ok('one transaction, two rows: one claim, no conflict', both[0] === null && both[1] === null && (await claims(M, lineRef(4))).length === 1, JSON.stringify(both));
    const other = await event(N, lineRef(2));
    ok('the same line of another shop is free', other.status === 200 && (await claims(N, lineRef(2))).length === 1, said(other));
    const edit = await withEntity(M.id, (h) => h.query('UPDATE books_bank_line SET made_at = now() WHERE entity_id = $1', [M.id])).then(() => 'edited').catch((e) => e.code);
    ok('the app cannot edit a claim', edit === '42501', edit);

    /* 5 — the release trigger's other two branches: the reversed entry came from a sale's chit, or from a payment */
    const reverse = (entryId) => call(M.own, 'POST', '/api/books/entries/' + entryId + '/reverse', { reason: 'test reversal' });
    const chart = await withEntity(M.id, (h) => h.query("SELECT code, role FROM ledger_account WHERE entity_id = $1 AND role IN ('bank', 'cash')", [M.id])).then((r) => r.rows);
    const codeOf = (role) => chart.find((row) => row.role === role).code;
    const soldChit = crypto.randomUUID();
    await claimAs(M, lineRef(5), { chit_id: soldChit }, {});
    const sold = await require(path.join(API, 'lib', 'books.js')).postEntry(null, M.id, { type: 'manual', owner: true, date: day, currency: 'AUD', narration: 'The sale as posted', lines: [{ account: codeOf('bank'), dr: 44 }, { account: codeOf('cash'), cr: 44 }], source_ref: 'chit:' + soldChit, bank_ref: lineRef(5) });
    ok('the sale posts on its own claim', !!sold && sold.ok !== false && (await claims(M, lineRef(5)))[0].chit_id === soldChit, JSON.stringify(sold));
    const unsold = await reverse(sold.entry_id);
    ok('reversing an entry that came from a chit releases the sale’s claim', unsold.status === 200 && (await claims(M, lineRef(5))).length === 0, said(unsold));
    const party = await withEntity(M.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3) RETURNING supplier_entity_id', [M.id, N.id, 'Supplier N'])).then((r) => r.rows[0].supplier_entity_id);
    const paid = await call(M.own, 'POST', '/api/books/payments', { party_id: party, direction: 'out', amount_minor: 4400, mode: 'bank', received_at: day, reference: lineRef(6), client_ref: lineRef(6), allocate: 'none' });
    /* a claim held by the payment itself, as b971's backfill writes one for a payment with no entry */
    await withEntity(M.id, async (h) => {
      await h.query('DELETE FROM books_bank_line WHERE entity_id = $1 AND bank_line = $2', [M.id, lineRef(6)]);
      await h.query('INSERT INTO books_bank_line (entity_id, bank_line, payment_id) VALUES ($1, $2, $3)', [M.id, lineRef(6), paid.body.payment.payment_id]);
    });
    const unpaid = await reverse(paid.body.posted.entry_id);
    ok('reversing a payment’s entry releases the payment’s claim', paid.status === 200 && unpaid.status === 200 && (await claims(M, lineRef(6))).length === 0, said(paid) + said(unpaid));

    /* 6 — a reversal is not itself reversed, and asking leaves the line's next claim alone */
    const next = await event(M, lineRef(6));
    const undo = await reverse(unpaid.body.entry_id);
    ok('a reversal of a reversal is refused', next.status === 200 && undo.status >= 400 && undo.status < 500, said(next) + said(undo));
    ok('and the line stays claimed by its new entry', (await claims(M, lineRef(6)))[0].entry_id === next.body.entry_id, JSON.stringify(await claims(M, lineRef(6))));

    /* 7 — b971's backfill: a cheque that bounced before it cleared holds nothing; one presented again, as a new payment, keeps its claim. The migration's own two statements are run, as the app, for this shop. */
    const cheque = (n, cheque_no, more) => call(M.own, 'POST', '/api/books/payments', Object.assign({ party_id: party, direction: 'out', amount_minor: 4400, mode: 'cheque', cheque_no, received_at: day, reference: lineRef(n), client_ref: lineRef(n), allocate: 'none' }, more));
    const step = (made, status) => call(M.own, 'POST', '/api/books/cheques/' + made.body.payment.payment_id + '/status', { status, date: day });
    const bouncedCheque = await cheque(9, '000801');
    await step(bouncedCheque, 'deposited');
    const bounce = await step(bouncedCheque, 'bounced');
    const again = await cheque(11, '000801', { acknowledge: ['same_again'] }); /* "Already paid?" answered yes, as the page does */
    const text = (file) => require('fs').readFileSync(path.join(API, 'migrations', file), 'utf8');
    const backfillOf = (sql) => sql.slice(sql.indexOf('CREATE TEMP TABLE _b971_holder AS'), sql.indexOf('DO $report$'));
    const backfill = backfillOf(text('b971_bank_line_claim.sql')), at = backfill.indexOf('INSERT INTO books_bank_line');
    ok('the RUN copy carries the same backfill', at > 0 && backfill === backfillOf(text('RUN-2026-12-26-b971-bank-line-claim.sql')));
    await withEntity(M.id, async (h) => {
      await h.query('DELETE FROM books_bank_line WHERE entity_id = $1 AND bank_line = ANY($2::text[])', [M.id, [lineRef(9), lineRef(11)]]); /* as before b971 */
      await h.query(backfill.slice(0, at));
      await h.query(backfill.slice(at));
      await h.query('DROP TABLE _b971_holder');
    });
    ok('a cheque bounced before clearing gets no claim from the backfill', bounce.status === 200 && (await claims(M, lineRef(9))).length === 0, said(bounce) + JSON.stringify(await claims(M, lineRef(9))));
    const booked = await event(M, lineRef(9));
    ok('and its line can be booked', booked.status === 200, said(booked));
    ok('the same cheque presented again from another line keeps its claim', again.status === 200 && ((await claims(M, lineRef(11)))[0] || {}).payment_id === again.body.payment.payment_id, said(again) + JSON.stringify(await claims(M, lineRef(11))));
  } finally {
    server.close();
  }
}
main().then(() => {
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  if (pass + fail !== EXPECTED) { console.error('  ran ' + (pass + fail) + ' of ' + EXPECTED + ' checks'); process.exit(1); }
  process.exit(fail ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
