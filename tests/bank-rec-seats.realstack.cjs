'use strict';
/**
 * tests/bank-rec-seats.realstack.cjs - DRIFT R8 (29 Nov 2026): bank_rec_log, per-seat differential on REAL Postgres as cb_app (RLS on), through the real routes (harness of tests/books-balance-carry-seats.realstack.cjs).
 * HAND-COMPUTED  shop M1 signs May (difference 0), June (700) and, after an unsigned July-September hole, October (35432), all AUD: the unbroken run ends 30 June, so EVERY reader says 700 to 2026-06-30, never October's 35432.
 *   shop M2 signs October alone (35432, no hole before it): every reader says 35432 to 2026-10-31. Two sign-offs of the same period_to (M3: 100 then 250): the newest wins, 250.
 * The same question (trial balance bank line as of the day, the practice list, the To do) is asked by the owner, an editor and a viewer (each before and after the owner gives access), a commenter with the Auditor seat, the firm's adviser and auditor under a grant, and an outsider:
 * every seat that is let in answers the OWNER's figure, every seat that is not carries no figure; a revoked grant carries none. The cuts are the route gates, never a second reader.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-rec-seats.realstack.cjs   CARD 16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'driftr8_test_secret_at_least_32_chars_pad';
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

const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'r8' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const code = (r) => r.body && r.body.code;

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Card split ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function join(parent, member) {
  const asked = await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node);
  await net.approve({ edgeId: asked.id }, member.node);
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
async function person(biz, tag, level) {
  const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, $5, true, true, 'act') RETURNING identity_id, display_name", [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), level]);
  return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: row.display_name };
}
let base = '';
async function call(who, method, route, opts) {
  const o = opts || {};
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'bs-' + crypto.randomUUID() };
  if (o.member) headers['x-books-for'] = o.member;
  if (o.role) headers['x-books-role'] = o.role;
  const res = await fetch(base + route, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  let body = null;
  try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}
const give = (P, M, extra) => call(ownerOf(M), 'POST', '/api/books-grants', { body: Object.assign({ grantee: P.id, purpose: 'bank reconciliation', consent: true }, extra) });
const adv = (who, M, method, route, body) => call(who, method, '/api/books' + route, { member: M.id, role: 'adviser', body });

async function ledgerOn(M) {
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const on = await call(ownerOf(M), 'POST', '/api/books/enable', { body: {} });
  ok('the ledger of ' + M.tag + ' is on', on.status === 200, JSON.stringify(on));
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function kase(id, title, fn) { try { await fn(); ok(id + ' ' + title, true); } catch (e) { ok(id + ' ' + title, false, e.message); } }
const expect = (c, said) => { if (!c) throw new Error(said); };
const noFigure = (r) => r.status >= 400 && !/unexplained_minor|difference_minor/.test(JSON.stringify(r.body || {}));
/** the bank account of a shop (role bank) and a signed statement row, as the Bank page's POST would store it (insert-only) */
const bankIdOf = async (M) => (await withEntity(M.id, (h) => h.query("SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = 'bank' LIMIT 1", [M.id]))).rows[0].account_id;
async function sign(M, acct, from, to, diff) {
  await withEntity(M.id, (h) => h.query("INSERT INTO bank_rec_log (entity_id, account_id, kind, period_from, period_to, opening_minor, closing_bank_minor, closing_books_minor, difference_minor, currency, tied) VALUES ($1, $2, 'statement', $3, $4, 0, 100000, 100000, $5, 'AUD', $6)", [M.id, acct, from, to, diff, diff === 0]));
}
/** the bank line of the trial balance as of a day, as read by `who`: { state, period_to, unexplained_minor } or a refusal */
async function tbBank(who, M, asOf, role) {
  const r = await call(who, 'GET', '/api/books/trial-balance?asOf=' + asOf, role ? { member: M.id, role } : {});
  if (r.status !== 200) return { status: r.status, body: r.body };
  const b = ((r.body && r.body.bank) || [])[0];
  return b ? { state: b.state, period_to: b.period_to, unexplained_minor: b.unexplained_minor } : { state: 'none' };
}
const todoBank = async (who, M, role) => {
  const r = await call(who, 'GET', '/api/books/todo', role ? { member: M.id, role } : {});
  if (r.status !== 200) return { status: r.status, body: r.body };
  const said = JSON.stringify(r.body), m = /bank_unexplained[\s\S]{0,900}?"unexplained_minor":(\d+)/.exec(said);
  return { unexplained_minor: m ? Number(m[1]) : null, row: said.includes('bank_unexplained'), carries: /unexplained_minor|difference_minor/.test(said) };
};
const practiceBank = (body, id) => { const c = ((body && body.clients) || []).find((x) => String(x.entity_id) === String(id)); return c && c.bank ? { reconciled_to: c.bank.reconciled_to, unexplained_minor: c.bank.unexplained_minor } : null; };

async function main() {
  const P = await business('p'); const M1 = await business('1'); const M2 = await business('2'); const M3 = await business('3'); const M4 = await business('4'); const M5 = await business('5'); const X = await business('x');
  for (const M of [M1, M2, M3, M4, M5]) await join(P, M); /* M4 joins the firm's tree but never gives it a grant */
  const A = await person(P, 'a', 'editor'); const U = await person(P, 'u', 'commenter');
  const S = { editor: await person(M1, 'e', 'editor'), commenter: await person(M1, 'c', 'commenter'), viewer: await person(M1, 'v', 'viewer') };
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const M of [M1, M2, M3, M4, M5, X]) await ledgerOn(M);
    const grants = {};
    for (const M of [M1, M2, M3, M5]) { grants[M.tag + 'adv'] = await give(P, M, { preset: 'adviser', posting: 'adviser_posts' }); grants[M.tag + 'aud'] = await give(P, M, { preset: 'auditor' }); expect(grants[M.tag + 'adv'].status === 201 && grants[M.tag + 'aud'].status === 201, 'grants for ' + M.tag); }
    const b1 = await bankIdOf(M1), b2 = await bankIdOf(M2), b3 = await bankIdOf(M3), b4 = await bankIdOf(M4);
    await sign(M4, b4, '2026-10-01', '2026-10-31', 100);
    const b5 = await bankIdOf(M5); /* a b916 row whose statement ends 25 Oct while the period says 31 Oct: signed to = 25 Oct everywhere */
    await withEntity(M5.id, (h) => h.query("INSERT INTO bank_rec_log (entity_id, account_id, kind, period_from, period_to, statement_to, open_lines, opening_minor, closing_bank_minor, closing_books_minor, difference_minor, currency, tied) VALUES ($1, $2, 'statement', '2026-10-01', '2026-10-31', '2026-10-25', 0, 0, 100000, 100000, 900, 'AUD', false)", [M5.id, b5]));
    await sign(M1, b1, '2026-05-01', '2026-05-31', 0); await sign(M1, b1, '2026-06-01', '2026-06-30', 700); await sign(M1, b1, '2026-10-01', '2026-10-31', 35432); /* July-September unsigned: the hole */
    await sign(M2, b2, '2026-10-01', '2026-10-31', 35432);
    await sign(M3, b3, '2026-10-01', '2026-10-31', 100); await sign(M3, b3, '2026-10-01', '2026-10-31', 250); /* the same period signed twice: the newest wins */

    const want = { m1: { state: 'unexplained', period_to: '2026-06-30', unexplained_minor: 700 }, m2: { state: 'unexplained', period_to: '2026-10-31', unexplained_minor: 35432 }, m3: { state: 'unexplained', period_to: '2026-10-31', unexplained_minor: 250 } };
    await kase('DRIFT-R8-01', 'owner trial balance bank line: M1 = 700 to 30 June (the run, never October), M2 = 35432, M3 = 250 (newest of two)', async () => {
      const a = await tbBank(ownerOf(M1), M1, '2026-06-30'), b = await tbBank(ownerOf(M2), M2, '2026-10-31'), c = await tbBank(ownerOf(M3), M3, '2026-10-31');
      expect(same(a, want.m1) && same(b, want.m2) && same(c, want.m3), JSON.stringify([a, b, c]));
      const later = await tbBank(ownerOf(M1), M1, '2026-10-31');
      expect(later.state === 'earlier' && later.period_to === '2026-06-30', 'M1 as of October says ' + JSON.stringify(later));
    });
    const seats = [['staff (commenter actor)', S.commenter, null],
      ['firm adviser (grant)', A, 'adviser'], ['firm auditor (grant)', U, 'auditor'], ['outsider (owner of another business)', ownerOf(X), 'auditor']];
    const ownerTodo = await todoBank(ownerOf(M1), M1);
    await kase('DRIFT-R8-02', 'owner To do says the same 700', async () => { expect(ownerTodo.unexplained_minor === 700, JSON.stringify(ownerTodo)); });
    for (const [name, who, role] of seats) {
      await kase('DRIFT-R8-03 ' + name, 'trial balance bank line and To do: the owner figure, or no figure', async () => {
        const t = await tbBank(who, M1, '2026-06-30', role);
        const outsider = who.identity_id === X.id;
        if (t.status === undefined) { expect(!outsider, 'the outsider read the client bank line'); expect(same(t, want.m1), name + ' TB ' + JSON.stringify(t)); } else { expect(noFigure(t), name + ' refused but carried a figure: ' + JSON.stringify(t).slice(0, 200)); }
        const d = await todoBank(who, M1, role);
        if (d.status === undefined) { expect(!outsider, 'the outsider read the client To do'); expect(d.unexplained_minor === ownerTodo.unexplained_minor, name + ' To do ' + JSON.stringify(d)); } else { expect(noFigure(d), name + ' To do refused but carried a figure'); }
      });
    }
    /* requirement 21: the books are read by the owner, an accountant and whoever the owner gave access; sight of costs alone is not that. The same two people, before and after the owner gives it */
    const given = [['editor actor', S.editor, 'the manager mark (in-house accountant)', "UPDATE identities SET hat = 'manager' WHERE identity_id = $1", { hat: 'manager' }],
      ['viewer actor', S.viewer, 'the Auditor seat', "UPDATE identities SET access_level = 'commenter' WHERE identity_id = $1", {}]];
    for (const [name, who, what, sql, now] of given) {
      await kase('DRIFT-R8-03 ' + name + ' before ' + what, 'trial balance refused; To do answers without the bank row and without a figure', async () => {
        const t = await tbBank(who, M1, '2026-06-30', null);
        expect(t.status === 403 && noFigure(t), name + ' TB ' + JSON.stringify(t).slice(0, 200));
        const d = await todoBank(who, M1, null);
        expect(d.status === undefined && d.row === false && d.carries === false, name + ' To do ' + JSON.stringify(d));
      });
      await kase('DRIFT-R8-03 ' + name + ' after ' + what, 'trial balance bank line and To do: the owner figure', async () => {
        await query(sql, [who.identity_id]);
        const same_person = Object.assign({}, who, now);
        const t = await tbBank(same_person, M1, '2026-06-30', null), d = await todoBank(same_person, M1, null);
        expect(same(t, want.m1), name + ' TB ' + JSON.stringify(t));
        expect(d.unexplained_minor === ownerTodo.unexplained_minor, name + ' To do ' + JSON.stringify(d));
      });
    }
    await kase('DRIFT-R8-04','the practice list quotes the same figure per client, only to the firm that holds the grant', async () => {
      const pr = await call(ownerOf(P), 'GET', '/api/books-grants/practice');
      expect(pr.status === 200, 'practice ' + pr.status + ' ' + JSON.stringify(pr.body).slice(0, 200));
      const a = practiceBank(pr.body, M1.id), b = practiceBank(pr.body, M2.id), c = practiceBank(pr.body, M3.id);
      expect(a && a.reconciled_to === '2026-06-30' && a.unexplained_minor === 700, 'M1 ' + JSON.stringify(a));
      expect(b && b.reconciled_to === '2026-10-31' && b.unexplained_minor === 35432, 'M2 ' + JSON.stringify(b));
      expect(c && c.reconciled_to === '2026-10-31' && c.unexplained_minor === 250, 'M3 ' + JSON.stringify(c));
      const prX = await call(ownerOf(X), 'GET', '/api/books-grants/practice');
      expect(prX.status !== 200 || practiceBank(prX.body, M1.id) === null, 'an outsider firm sees the client bank figure');
    });
    await kase('DRIFT-R8-06', 'the Bank page own history (GET /bank/log) is the owner answer on every seat let in, no figure on the rest', async () => {
      const logOf = async (who, role) => call(who, 'GET', '/api/books/bank/log?account=' + b1, role ? { member: M1.id, role } : {});
      const own = await logOf(ownerOf(M1));
      expect(own.status === 200, 'owner log ' + own.status + ' ' + JSON.stringify(own.body).slice(0, 160));
      const sts = (own.body && own.body.statements) || [];
      expect(sts.some((s) => Number(s.difference_minor) === 700 && String(s.period_to).slice(0, 10) === '2026-06-30') && sts.some((s) => Number(s.difference_minor) === 35432), 'owner statements ' + JSON.stringify(sts).slice(0, 300));
      for (const [name, who, role] of seats) {
        if (who === A || who === U) continue; /* the firm seats are covered after the grant is revoked (-05) and by the guard of the grant */
        const r = await logOf(who, role);
        if (r.status === 200) { expect(who.identity_id !== X.id, 'the outsider read the client bank log'); expect(same(r.body.statements, own.body.statements), name + ' log differs from the owner log'); } else { expect(noFigure(r), name + ' log refused but carried a figure'); }
      }
    });
    await kase('DRIFT-R8-07', 'a client that never gave the firm a grant: the firm auditor reads no bank figure, and the practice list does not list it', async () => {
      const t = await tbBank(U, M4, '2026-10-31', 'auditor');
      expect(t.status !== undefined && noFigure(t), 'no-grant client answered ' + JSON.stringify(t).slice(0, 200));
      const pr = await call(ownerOf(P), 'GET', '/api/books-grants/practice');
      expect(pr.status === 200 && practiceBank(pr.body, M4.id) === null, 'practice lists the client without a grant ' + JSON.stringify(practiceBank(pr.body, M4.id)));
    });
    await kase('DRIFT-R8-08', 'an expired grant carries no figure: M4 auditor grant (given after the no-grant check) ended 1 s ago, the firm auditor is refused and the practice list drops M4', async () => {
      const short = await give(P, M4, { preset: 'auditor', expires_at: new Date(Date.now() + 2500).toISOString() }); /* the grant ends 2.5 s from now; the route has no past dates */
      expect(short.status === 201, 'short grant ' + short.status + ' ' + JSON.stringify(short.body).slice(0, 160));
      await new Promise((r) => setTimeout(r, 3500));
      const t = await tbBank(U, M4, '2026-10-31', 'auditor');
      expect(t.status !== undefined && noFigure(t), 'an expired auditor still read ' + JSON.stringify(t).slice(0, 200));
      const pr = await call(ownerOf(P), 'GET', '/api/books-grants/practice');
      const c = practiceBank(pr.body, M4.id);
      expect(pr.status === 200 && c === null, 'practice still lists the expired client ' + JSON.stringify(c));
    });
    await kase('DRIFT-R8-09', 'a sign-off whose statement ends 25 Oct (period says 31 Oct): the Bank page trial balance line, the practice list and the owner all say signed to 25 Oct', async () => {
      const tb = await call(ownerOf(M5), 'GET', '/api/books/trial-balance?asOf=2026-10-31');
      const line = tb.status === 200 && ((tb.body && tb.body.bank) || [])[0];
      expect(line && line.signed_to === '2026-10-25' && Number(line.unexplained_minor) === 900, 'trial balance bank line ' + JSON.stringify(line));
      const pr = await call(ownerOf(P), 'GET', '/api/books-grants/practice');
      const c = practiceBank(pr.body, M5.id);
      expect(pr.status === 200 && c && c.reconciled_to === '2026-10-25' && c.unexplained_minor === 900, 'practice ' + JSON.stringify(c));
    });
    await kase('DRIFT-R8-05', 'a revoked grant carries no figure: the firm auditor is refused after the owner revokes', async () => {
      const g = grants['1aud'].body || {}; const gid = g.grant_id || g.id || (g.grant && (g.grant.grant_id || g.grant.id));
      expect(gid, 'no grant id in ' + JSON.stringify(g).slice(0, 160));
      const rv = await call(ownerOf(M1), 'POST', '/api/books-grants/' + gid + '/revoke', { body: {} });
      expect(rv.status === 200 || rv.status === 204, 'revoke ' + rv.status + ' ' + JSON.stringify(rv.body).slice(0, 160));
      const t = await tbBank(U, M1, '2026-06-30', 'auditor');
      expect(t.status !== undefined && noFigure(t), 'a revoked auditor still read ' + JSON.stringify(t).slice(0, 200));
    });
  } finally { await new Promise((r) => server.close(r)); }
  console.log(pass + ' ok, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('FAIL ' + e.stack); process.exit(1); });
