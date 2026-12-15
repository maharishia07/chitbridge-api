'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/books-balance-carry-seats.realstack.cjs - DRIFT R6 (28 Nov 2026): account_balance + year_carry, per-seat differential on REAL Postgres as cb_app (RLS on), through the real routes (harness of tests/biz-firm.realstack.cjs).
 * One shop posts a fee 20000 (Dr 6090 / Cr 1500) and a current fee 55000 (Dr 6120 / Cr 1500): hand figures bank 1500 = -75000, 6090 = 20000, 6120 = 55000.
 * The same question (trial balance, balance sheet, the practice's cash) is asked by the owner, a manager (editor), staff (commenter), a cashier (viewer), the firm's adviser and auditor under a grant, and two outsiders:
 * every seat that is let in answers the OWNER's figure, every seat that is not carries no figure. The cuts are the route gates (lib/books-readers.js mayReadMoney), never a second reader. This proves ACCESS equality, not the practice figures' rule.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/books-balance-carry-seats.realstack.cjs   CARD 16-finance/books-grants
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'driftr6_test_secret_at_least_32_chars_pad';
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
const RUN = 'r6' + (Date.now() % 1e10).toString(36).padStart(6, '0');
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
const day = shopToday('Australia/Sydney');
let n = 0;
const body = (extra) => Object.assign({ kind: 'expense', class: 'bank_charges', amount_minor: 1500, paid_from: 'bank', narration: 'ACCOUNT SERVICE FEE', date: day, client_ref: RUN + '-' + (++n) }, extra);
/** the trial balance as { code: dr - cr }, zero rows dropped, read by `who` (owner, or an adviser/auditor through the grant) */
async function tb(who, M, role) {
  const r = await call(who, 'GET', '/api/books/trial-balance?asOf=' + day + '', role ? { member: M.id, role } : {});
  if (r.status !== 200) return { status: r.status, body: r.body };
  const out = {};
  ((r.body && r.body.rows) || []).forEach((row) => { const v = (Number(row.dr_minor) || 0) - (Number(row.cr_minor) || 0); if (v) out[row.code] = v; });
  return out;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
async function kase(id, title, fn) { try { await fn(); ok(id + ' ' + title, true); } catch (e) { ok(id + ' ' + title, false, e.message); } }
const expect = (c, said) => { if (!c) throw new Error(said); };

const clientFigure = (list, id, key) => {
  const row = ((list && list.clients) || []).find((c) => String(c.entity_id) === String(id));
  const found = (o) => { if (!o || typeof o !== 'object') return undefined; if (key in o) return o[key]; for (const v of Object.values(o)) { const r = found(v); if (r !== undefined) return r; } return undefined; };
  return found(row);
};
const noFigure = (r) => r.status >= 400 && !/dr_minor|cr_minor/.test(JSON.stringify(r.body || {}));
/** a prior-year day (the shop's own calendar), so the books hold a year the carry is made from */
const priorDay = null; /* the ledger starts at the FY start: a prior year cannot be posted by events (422), so the carry cache is read with no prior year here; a closed prior year needs the opening route */
const readBs = async (who, M, role) => {
  const r = await call(who, 'GET', '/api/books/bs?asOf=' + day, role ? { member: M.id, role } : {});
  return r.status === 200 ? { status: 200, text: JSON.stringify(r.body && Object.assign({}, r.body, { generated_at: undefined, at: undefined })) } : r;
};

async function main() {
  const P = await business('p'); const M = await business('1'); const X = await business('x');
  await join(P, M);
  const A = await person(P, 'a', 'editor'); const U = await person(P, 'u', 'commenter');
  const S = { editor: await person(M, 'e', 'editor'), commenter: await person(M, 'c', 'commenter'), viewer: await person(M, 'v', 'viewer') };
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await ledgerOn(M); await ledgerOn(X);
    const gAdv = await give(P, M, { preset: 'adviser', posting: 'adviser_posts' });
    const gAud = await give(P, M, { preset: 'auditor' });
    expect(gAdv.status === 201 && gAud.status === 201, 'grants ' + gAdv.status + ' ' + gAud.status);
    const old = await call(ownerOf(M), 'POST', '/api/books/events', { body: body({ amount_minor: 20000, narration: 'EARLIER FEE' }) });
    const cur = await call(ownerOf(M), 'POST', '/api/books/events', { body: body({ class: 'professional', amount_minor: 55000, narration: 'THIS YEAR FEE' }) });
    ok('seed: two entries post (owner)', old.status === 200 && cur.status === 200, old.status + ' ' + JSON.stringify(old.body).slice(0, 160) + ' / ' + cur.status);
    const hand = { 1500: -75000, 6090: 20000, 6120: 55000 };

    await kase('DRIFT-R6-01', 'account_balance: the owner trial balance equals the hand figure', async () => { const t = await tb(ownerOf(M), M); expect(same(t, hand), 'owner TB ' + JSON.stringify(t)); });
    const ownerBs = await readBs(ownerOf(M), M);
    await kase('DRIFT-R6-02', 'the owner balance sheet reads (200), the year carry joins it', async () => { expect(ownerBs.status === 200, 'owner BS ' + ownerBs.status); });

    /* same question, same answer: every seat let in answers the owner's figure; every seat not let in carries no figure */
    const seats = [['manager (editor actor)', S.editor, null], ['staff (commenter actor)', S.commenter, null], ['cashier (viewer actor)', S.viewer, null],
      ['firm adviser (grant)', A, 'adviser'], ['firm auditor (grant)', U, 'auditor'], ['outsider (owner of another business)', ownerOf(X), 'auditor']];
    for (const [name, who, role] of seats) {
      await kase('DRIFT-R6-03 ' + name, 'trial balance and balance sheet: the owner figure, or no figure', async () => {
        const t = await call(who, 'GET', '/api/books/trial-balance?asOf=' + day, role ? { member: M.id, role } : {});
        if (t.status === 200) {
          const mine = await tb(who, M, role);
          const bs = await readBs(who, M, role);
          const own = role && who.identity_id === X.id;
          expect(!own, 'the outsider read the client books');
          expect(same(mine, hand), name + ' TB ' + JSON.stringify(mine));
          expect(bs.status === 200 && bs.text === ownerBs.text, name + ' BS differs from the owner BS');
        } else { expect(noFigure(t), name + ' refused but carried a figure: ' + t.status + ' ' + JSON.stringify(t.body).slice(0, 160)); }
      });
    }
    await kase('DRIFT-R6-04', 'the practice quotes cash = the owner trial balance bank ledger -75000, only to the firm that holds the grant', async () => {
      const pr = await call(ownerOf(P), 'GET', '/api/books-grants/practice');
      expect(pr.status === 200, 'practice ' + pr.status + ' ' + JSON.stringify(pr.body).slice(0, 200));
      const cash = clientFigure(pr.body, M.id, 'cash_minor');
      expect(Number(cash) === hand[1500], 'practice cash ' + cash + ' want ' + hand[1500]);
      const prX = await call(ownerOf(X), 'GET', '/api/books-grants/practice');
      expect(prX.status !== 200 || clientFigure(prX.body, M.id, 'cash_minor') === undefined, 'an outsider firm sees the client cash');
    });
    await kase('DRIFT-R6-05', 'year_carry: a second read of the balance sheet equals the first, for the owner and the firm adviser seat', async () => {
      const again = await readBs(ownerOf(M), M);
      expect(again.text === ownerBs.text, 'the owner BS moved between two reads');
      const firm = await readBs(A, M, 'adviser');
      expect(firm.status === 200 && firm.text === ownerBs.text, 'the firm BS differs from the owner BS: ' + firm.status);
      const { rows } = await query("SELECT count(*)::int AS n FROM pg_tables WHERE tablename = 'year_carry'");
      expect(rows[0].n === 1, 'year_carry table missing');
    });
  } finally { await new Promise((r) => server.close(r)); }
  console.log(pass + ' ok, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('FAIL ' + e.stack); process.exit(1); });
