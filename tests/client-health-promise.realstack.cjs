'use strict';
/**
 * tests/client-health-promise.realstack.cjs — FIN-251: the firm's client list says the shop's cash shortage as it is NOW, after a promise is taken, changed and removed.
 * REAL Postgres as cb_app (RLS on), real routes, the real stored list; only the sign-in is a stand-in.
 * OWNER     cb-finance
 * OWNS      the promise → stored client health proof (migration b995)
 * HAND (AUD) cash 100.00, 500.00 to pay on day 5, 1,000.00 overdue: 400.00 short on day 5, the list says 5 days.
 *            promised 500.00 on day 3: nothing short. changed to 300.00: 100.00 short again. A promise marked done or deleted: 400.00 short again.
 */
const url = process.env.DATABASE_URL || '';
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.CB_JOURNALS = 'on';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'fin251_test_secret_at_least_32_chars_pad';
const path = require('path');
const express = require('express');
const { shopDayAt } = require('./lib/shop-day.cjs');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const db = require(path.join(API, 'db'));
const { query, withEntity } = db;
const fakeAuth = async (req, res, next) => {
  if (req.identity) return next();
  try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); }
  return next();
};
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));
const grants = require(path.join(API, 'lib', 'books-grant'));
const practice = require(path.join(API, 'lib', 'books-practice'));
const stored = require(path.join(API, 'lib', 'practice-rollup-read'));
const refresh = require(path.join(API, 'lib', 'practice-rollup-refresh'));
const shopClock = require(path.join(API, 'lib', 'shop-clock'));

let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + JSON.stringify(info).slice(0, 600))); } };
const RUN = 'hp' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const ZONE = 'Australia/Sydney';
const day = (back) => shopDayAt(-back, ZONE);
let base = '', n = 0, seq = 0;

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Proof ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  const made = { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
  made.own = { identity_id: made.id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: made.name };
  return made;
}
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': RUN + Math.random().toString(36).slice(2) };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const must = (what, r) => { if (r.status >= 300) throw new Error(what + ': ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 300)); return r.body; };
async function party(M, kind) {
  const other = await business('x' + ++n);
  await withEntity(M.id, (h) => h.query(kind === 'customer' ? "INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', 'Late', 'manual')" : "INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, 'Due')", [M.id, other.id]));
  return other.id;
}
async function bill(M, type, who, amount, back) {
  const id = '00000000-0000-4000-8000-' + String(Date.now() % 1e6).padStart(6, '0') + String(++seq).padStart(6, '0');
  const r = await require(path.join(API, 'lib', 'books')).postEntry(null, M.id, { type, date: day(back), currency: 'AUD', party: who, source_chit_id: id, by_rate: [{ rate: 0, taxable: amount }], paid: {}, round_off: 0, source_ref: 'chit:' + id });
  if (!r || r.refused || r.error) throw new Error(type + ': ' + JSON.stringify(r).slice(0, 200));
}

async function main() {
  const app = express();
  app.use(express.json());
  for (const name of ['books', 'books-grants', 'relationships', 'crm']) app.use('/api/' + name, require(path.join(API, 'routes', name + '.js')));
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    const firm = await business('f'), shop = await business('s');
    await withEntity(shop.id, (h) => require(path.join(API, 'lib', 'country-setup')).save(h, shop.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: ZONE, tax: { registered: false }, source: { tax: 'typed' } }, shop.id));
    must('books on', await call(shop.own, 'POST', '/api/books/enable', { start_date: day(160) }));
    for (const side of ['supplier', 'customer']) must('terms', await call(shop.own, 'POST', '/api/books/terms', { side, credit_days: 30 }));
    const late = await party(shop, 'customer'), cash = await party(shop, 'customer'), due = await party(shop, 'supplier');
    must('cash', await call(shop.own, 'POST', '/api/books/payments', { party_id: cash, direction: 'in', amount_minor: 10000, currency: 'AUD', mode: 'bank', received_at: day(1), client_ref: 'c:' + RUN }));
    await bill(shop, 'purchase_bill', due, 500, 25);
    await bill(shop, 'sale_bill', late, 1000, 40);
    const asked = await net.requestConnect({ parentId: firm.node.id, childId: shop.node.id }, firm.node);
    await net.approve({ edgeId: asked.id }, shop.node);
    must('grant', await call(shop.own, 'POST', '/api/books-grants', { grantee: firm.id, preset: 'adviser', posting: 'adviser_posts', consent: true, purpose: 'books review' }));

    const roles = [grants.ADVISER, grants.AUDITOR];
    const options = (extra) => Object.assign({ roles, seats: roles, actor: firm.id, actor_name: 'proof', owner: true, manager: false, query: { limit: '50' } }, extra || {});
    const rowOf = (answer) => answer.clients.find((row) => String(row.entity_id) === String(shop.id));
    const listed = async () => rowOf(await practice.practice(firm.id, options()));
    const live = async () => rowOf(await practice.practice(firm.id, options({ noStored: true })));
    const fromStore = async () => {
      const present = await require(path.join(API, 'lib', 'schema')).hasTables(['review_mark', 'bank_rec_log', require(path.join(API, 'lib', 'books-baseline')).TABLE]);
      const rows = await practice.readLiveClients(firm.id, options({ noLog: true, uncapped: true }), roles, present[require(path.join(API, 'lib', 'books-baseline')).TABLE]);
      return (await stored.splitFresh(firm.id, rows, {}, shopClock.today(rows.zone))).served.has(String(shop.id));
    };
    const short = async () => { const f = must('cash view', await call(shop.own, 'GET', '/api/books/cashflow?days=30')).shortfall || null; return f && f.short_minor; };
    /* the store is filled, then ONE act, then the list is read at once: it must say what the live computation says */
    async function after(what, act, shortMinor, days) {
      await refresh.refreshFirm(firm.id, new Set([String(shop.id)]));
      if (!(await fromStore())) throw new Error('before "' + what + '" the shop is not served from the store: this would prove nothing');
      await act();
      ok(what + ': the shop itself reads ' + (shortMinor === null ? 'nothing short' : shortMinor / 100 + ' short'), (await short()) === shortMinor, await short());
      const seen = await listed(), truth = await live();
      ok(what + ': the firm\'s list says ' + (days === null ? 'no shortage' : 'short in ' + days + ' days'), seen.health.cash_days === days, { list: seen.health.cash_days, live: truth.health.cash_days });
    }

    await refresh.refreshFirm(firm.id, new Set([String(shop.id)]));
    ok('at the start: 400.00 short, the list says 5 days', (await short()) === 40000 && (await listed()).health.cash_days === 5, { shop: must('cash view', await call(shop.own, 'GET', '/api/books/cashflow?days=30')).shortfall, list: (await live()).health });
    console.log('DBG ' + JSON.stringify(await live()));
    const promise = (amount) => async () => must('promise', await call(shop.own, 'POST', '/api/crm/parties/' + late + '/outcome', { outcome: 'will_pay', due_at: day(-3), amount_minor: amount }));
    const openPromise = async () => (await withEntity(shop.id, (h) => h.query('SELECT followup_id FROM party_followup WHERE owner_entity_id = $1 AND done_at IS NULL AND promise_minor IS NOT NULL', [shop.id]))).rows[0].followup_id;
    await after('a promise of 500.00 is taken', promise(50000), null, null);
    await after('the promise is changed to 300.00', promise(30000), 10000, 5);
    await after('500.00 again', promise(50000), null, null);
    await after('the promise is marked done', async () => must('done', await call(shop.own, 'PATCH', '/api/crm/followups/' + (await openPromise()), { done: true })), 40000, 5);
    await after('500.00 once more', promise(50000), null, null);
    await after('the promise is deleted', async () => must('delete', await call(shop.own, 'DELETE', '/api/crm/followups/' + (await openPromise()))), 40000, 5);

    /* a plain reminder moves no figure: it must not cost the firm a recompute */
    await refresh.refreshFirm(firm.id, new Set([String(shop.id)]));
    must('reminder', await call(shop.own, 'POST', '/api/crm/followups', { party_id: late, what: 'Remind about the overdue dues', due_at: day(-3), source: 'dues' }));
    ok('a reminder without a promise leaves the stored row in place', await fromStore());
  } catch (err) {
    fail++;
    console.log('  FAIL stopped: ' + String((err && err.stack) || err).slice(0, 700));
  } finally {
    server.close();
  }
  console.log(pass + ' passed, ' + fail + ' failed');
  await db.pool.end().catch((closing) => console.error('pool did not close', closing.message));
  process.exit(fail ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
