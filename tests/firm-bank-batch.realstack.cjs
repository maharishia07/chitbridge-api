'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/firm-bank-batch.realstack.cjs — FIN-206 business run on a REAL Postgres as cb_app (RLS on): a posting firm adds 150 bank lines in two calls (100 + 50) through the real grant front and routes; only the
 * sign-in is a stand-in (as tests/adviser-bank.realstack.cjs). The API runs in a CHILD PROCESS so it can be killed in the middle of a batch.
 * HAND-COMPUTED (AUD, minor): line n (1..150) is a bank fee of 1000 + n, GST-free. Sum = 150 x 1000 + 150 x 151 / 2 = 150000 + 11325 = 161325 (A$1,613.25): the bank ledger is that much lower, 150 live entries.
 *   decoy (a good line's fields on top, a journal inside events) and 99 lines + 1 journal: 403, nothing. Posting firm: ONE 'firm adds lines' record. Proposing firm: a batch of 3 = 202, 0 entries, 0 records.
 *   the same two calls again: 0 new entries. Two windows at once: still 150. The API killed with SIGKILL in the middle of the first call, restarted, both calls sent again: 150, 161325.
 *   three lines saying "I hold a tax invoice": posted, the word kept for 3 under the accountant's name and firm. Auditor and a revoked grant: refused, nothing.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/firm-bank-batch.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'firmbatch_test_secret_at_least_32_chars_pad';
const path = require('path');
const crypto = require('crypto');
const { fork } = require('child_process');
const express = require('express');
const API = path.join(__dirname, '..');

const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  let who;
  try { who = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  if (who.identity_type === 'actor' && /^[0-9a-f-]{36}$/i.test(String(who.identity_id))) {
    const row = (await query('SELECT break_status, access_level, whole_entity, can_see_costs FROM identities WHERE identity_id = $1', [who.identity_id])).rows[0];
    if (!row || ['removed', 'deactivated'].includes(row.break_status)) return res.status(401).json({ code: 'ACCESS_REVOKED' });
    Object.assign(who, { access_level: row.access_level, whole_entity: row.whole_entity === true, can_see_costs: row.can_see_costs === true });
  }
  req.identity = who;
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

function serve() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/books', require(path.join(API, 'routes', 'books.js'))); /* server.js order: its router carries the grant front */
  app.use('/api/books', require(path.join(API, 'routes', 'books-events-batch.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}
function startApi() {
  const child = fork(__filename, [], { env: Object.assign({}, process.env, { FIRM_BATCH_SERVE: '1' }), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  return new Promise((resolve) => child.once('message', (m) => resolve({ child, base: 'http://127.0.0.1:' + m.port })));
}

async function main() {
  const net = require(path.join(API, 'src', 'services', 'network'));
  let pass = 0, fail = 0;
  const EXPECTED = 14;
  const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
  const said = (r) => JSON.stringify([r.status, r.body]).slice(0, 400);
  const RUN = 'fb' + (Date.now() % 1e10).toString(36).padStart(6, '0');
  const day = shopToday();
  const FP = (RUN.replace(/[^0-9a-f]/g, 'c') + 'c'.repeat(24)).slice(0, 24);
  const business = async (tag) => {
    const bridgeId = 'CB' + RUN + tag;
    const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'FirmBatch ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
    return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
  };
  const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
  const person = async (biz, tag, level) => {
    const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, $5, true, true, 'act') RETURNING identity_id, display_name", [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), level]);
    return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: row.display_name };
  };
  let api = await startApi();
  const call = async (who, method, route, body, member, role) => {
    const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'fb-' + crypto.randomUUID() };
    if (member) { headers['x-books-for'] = member; headers['x-books-role'] = role || 'adviser'; }
    const res = await fetch(api.base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    let out = null;
    try { out = await res.json(); } catch (_) { out = null; }
    return { status: res.status, body: out };
  };
  const P = await business('p');
  const shop = async (tag, posting) => {
    const M = await business(tag);
    const asked = await net.requestConnect({ parentId: P.node.id, childId: M.node.id }, P.node);
    await net.approve({ edgeId: asked.id }, M.node);
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
    const on = await call(ownerOf(M), 'POST', '/api/books/enable', {});
    const g = await call(ownerOf(M), 'POST', '/api/books-grants', { grantee: P.id, purpose: 'bank lines', consent: true, preset: 'adviser', posting });
    if (on.status !== 200 || g.status !== 201) throw new Error('setup ' + said(on) + said(g));
    return Object.assign(M, { grant: g.body.grant_id });
  };
  const A = await person(P, 'a', 'editor'), U = await person(P, 'u', 'commenter');
  const lineOf = (n, extra) => Object.assign({ kind: 'expense', class: 'bank_charges', date: day, amount_minor: 1000 + n, narration: 'Fee ' + n, paid_from: 'bank', client_ref: 'bank:' + FP + '-' + n }, extra);
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => lineOf(from + i));
  const send = (M, events, who) => call(who || A, 'POST', '/api/books/events/batch', { events }, who && who.parent_entity_id === null ? null : M.id);
  const live = (M) => withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND source_ref LIKE 'ev:%' AND reverses_entry_id IS NULL", [M.id])).then((r) => r.rows[0].n);
  const bank = (M) => withEntity(M.id, (h) => h.query("SELECT COALESCE(SUM(l.cr_minor - l.dr_minor), 0)::bigint AS n FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.role = 'bank'", [M.id])).then((r) => Number(r.rows[0].n));
  const notices = (M) => withEntity(M.id, (h) => h.query("SELECT count(*)::int AS n FROM access_events WHERE entity_id = $1 AND action = 'books_delegated_first'", [M.id])).then((r) => r.rows[0].n);
  const whole = async (M) => (await live(M)) === 150 && (await bank(M)) === 161325;
  try {
    const M1 = await shop('1', 'adviser_posts');
    const journal = { kind: 'journal', client_ref: 'bank:' + FP + '-999', date: day, lines: [] };
    const decoy = await call(A, 'POST', '/api/books/events/batch', Object.assign(lineOf(1), { events: [journal] }), M1.id);
    const mixed = await send(M1, range(1, 99).concat(journal));
    const over = await send(M1, range(1, 101));
    ok('1 the decoy, 99 lines + a journal and 101 lines are 403, nothing posted', [decoy, mixed, over].every((r) => r.status === 403) && (await live(M1)) === 0, said(decoy) + said(mixed) + said(over));
    let at = Date.now();
    const a = await send(M1, range(1, 100));
    const first = Date.now() - at;
    at = Date.now();
    const b = await send(M1, range(101, 150));
    console.log('  time: 100 lines ' + first + ' ms, 50 lines ' + (Date.now() - at) + ' ms');
    ok('2 two calls: 200, 150 posted, none failed', a.status === 200 && b.status === 200 && a.body.posted === 100 && b.body.posted === 50 && a.body.failed + b.body.failed === 0, said(a) + said(b));
    ok('3 150 live entries and the bank 1,613.25 lower', await whole(M1), JSON.stringify([await live(M1), await bank(M1)]));
    const stamped = await withEntity(M1.id, (h) => h.query('SELECT count(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND grant_id = $2 AND by_firm = $3', [M1.id, M1.grant, P.name])).then((r) => r.rows[0].n);
    ok('4 every entry carries the grant and the firm', stamped === 150, stamped);
    ok('5 ONE record that the firm started to add lines', (await notices(M1)) === 1, await notices(M1));
    const again = [await send(M1, range(1, 100)), await send(M1, range(101, 150))];
    ok('6 the same two calls again: every line duplicate, nothing new', again.every((r) => r.status === 200 && r.body.written === 0) && (await whole(M1)), said(again[0]));

    const M2 = await shop('2', 'adviser_posts');
    const both = await Promise.all([send(M2, range(1, 100)), send(M2, range(1, 100))]);
    await Promise.all([send(M2, range(101, 150)), send(M2, range(101, 150))]);
    ok('7 two windows at once: 150 entries, 1,613.25', (await whole(M2)) && both.every((r) => r.status === 200 && r.body.failed === 0), JSON.stringify([await live(M2), await bank(M2)]));

    const M3 = await shop('3', 'adviser_posts');
    const cut = send(M3, range(1, 100)).then((r) => r.status, () => 'cut');
    while ((await live(M3)) < 20) await new Promise((r) => setTimeout(r, 25));
    api.child.kill('SIGKILL');
    const how = await cut;
    await new Promise((r) => setTimeout(r, 1500));
    const left = await live(M3);
    api = await startApi();
    ok('8 the API killed in the middle: the call is cut, part of the lines are in', how === 'cut' && left >= 20 && left < 100, how + ' ' + left);
    const redo = [await send(M3, range(1, 100)), await send(M3, range(101, 150))];
    ok('9 both calls sent again: 150 entries, 1,613.25, none twice', redo.every((r) => r.status === 200 && r.body.failed === 0) && (await whole(M3)), JSON.stringify([await live(M3), await bank(M3)]));

    const M4 = await shop('4', 'owner_approves');
    const prop = await send(M4, range(1, 3));
    ok('10 a proposing firm: 202, nothing posted, no adds-lines record', prop.status === 202 && (await live(M4)) === 0 && (await notices(M4)) === 0, said(prop) + (await notices(M4)));

    const M5 = await shop('5', 'adviser_posts');
    const held = await send(M5, range(1, 3).map((line) => Object.assign(line, { tax_invoice: 'held', input_tax_minor: 91 })));
    /* the owner, 27 Dec 17:55: an outside accountant who posts in these books may confirm it, with their name on it */
    const marks = await withEntity(M5.id, (h) => h.query("SELECT by_name, by_entity_name, via_kind, kind FROM review_mark WHERE entity_id = $1 AND adopter = 'acc.tax_invoice'", [M5.id])).then((r) => r.rows);
    ok('11 three lines saying "I hold a tax invoice": posted and kept for 3, under the outside accountant\'s name and firm', held.status === 200 && held.body.posted === 3 && !held.body.note && marks.length === 3 && marks.every((mark) => mark.kind === 'held' && mark.via_kind === 'grant' && mark.by_name === A.display_name && mark.by_entity_name === P.name), said(held) + JSON.stringify(marks));
    await call(ownerOf(M5), 'POST', '/api/books-grants', { grantee: P.id, purpose: 'audit', consent: true, preset: 'auditor' });
    const aud = await call(U, 'POST', '/api/books/events/batch', { events: range(4, 5) }, M5.id, 'auditor');
    ok('12 the auditor: refused, nothing posted', aud.status === 403 && (await live(M5)) === 3, said(aud));
    const rv = await call(ownerOf(M5), 'POST', '/api/books-grants/' + M5.grant + '/revoke', {});
    const after = await send(M5, range(6, 7));
    ok('13 the right taken away between two batches: refused, the first stays', rv.status === 200 && after.status === 403 && (await live(M5)) === 3, said(after));
    const own = await call(ownerOf(M5), 'POST', '/api/books/events/batch', { events: range(8, 9) });
    ok('14 the owner\'s own batch is as before: 2 posted', own.status === 200 && own.body.posted === 2, said(own));
  } finally {
    api.child.kill('SIGKILL');
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail || pass < EXPECTED ? 1 : 0);
}
if (process.env.FIRM_BATCH_SERVE === '1') serve().then((s) => process.send({ port: s.address().port }));
else main().catch((err) => { console.error('ERROR', (err && err.stack) || err); process.exit(2); });
