'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-supplier-line.realstack.cjs — bizbank-new-1 (fixbank500) on a REAL Postgres as cb_app (RLS on), through the real route (routes/books.js) and the real store: a bank line paid to a NAMED supplier
 * (POST /api/books/events kind bank_expense_supplier) was a 500 on every line, because lib/books-bank-tax.js handed the open-bill ask a null handle and books-store ran db.query on it. The stub-api unit
 * test (tests/books-supplier-bill-ask.test.cjs) could not see it. Only the sign-in is a stand-in (as tests/bank-split-card.realstack.cjs, whose harness this follows). Throwaway database only.
 * HAND-COMPUTED  AU shop (GST regular, AUD), supplier S on the shop's list.
 *   SL-1 a 110.00 bank line to S, no open bill: 200, ONE entry, Dr rent 11000 · Cr bank 11000, every line AUD, Dr = Cr.
 *   SL-2 S has an open credit bill of 220.00 (22000); a bank line of 220.00 to S is ASKED: 422 NEEDS_WHICH_BILL naming that bill, nothing posted (the ask runs the real open-bill finder).
 *   SL-3 the same line with not_this_bill:true posts (200), Dr rent 22000 · Cr bank 22000 on top of the bill.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-supplier-line.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'banksupp_test_secret_at_least_32_chars_pad';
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

const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 700) : '')); } };
const RUN = 'sl' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Supplier line ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'sl-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const day = shopToday('Australia/Sydney');
const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);
const ref = (n) => 'bank:' + FP + '-' + n;
const stored = (M, like) => withEntity(M.id, (h) => h.query(
  `SELECT e.entry_id, a.code, l.dr_minor::bigint AS dr, l.cr_minor::bigint AS cr, l.currency
     FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
    WHERE e.entity_id = $1 AND e.source_ref LIKE $2 ORDER BY e.entry_no, l.line_no`, [M.id, like])).then((r) => r.rows.map((x) => Object.assign(x, { dr: Number(x.dr), cr: Number(x.cr) })));
const sum = (rows, k) => rows.reduce((t, r) => t + r[k], 0);

async function main() {
  const M = await business('m'); const SUP = await business('s');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
    await withEntity(M.id, (h) => h.query("INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, 'Metro Trade Supplies')", [M.id, SUP.id]));
    const on = await call(ownerOf(M), 'POST', '/api/books/enable', {});
    ok('the ledger is on', on.status === 200, JSON.stringify(on));
    const own = (b) => call(ownerOf(M), 'POST', '/api/books/events', b);
    const line = (n, extra) => Object.assign({ kind: 'bank_expense_supplier', class: 'rent', supplier: SUP.id, paid_from: 'bank', date: day, amount_minor: 11000, narration: 'TFR METRO TRADE', client_ref: ref(n) }, extra);

    const a = await own(line(1));
    ok('SL-1 a bank line to a named supplier posts: 200 (it was 500)', a.status === 200 && a.body && a.body.ok !== false && a.body.entry_id, JSON.stringify([a.status, a.body]));
    const la = await stored(M, '%' + ref(1));
    ok('SL-1 ONE entry: Dr rent 11000 · Cr bank 11000, all AUD, Dr = Cr', la.length === 2 && sum(la, 'dr') === 11000 && sum(la, 'cr') === 11000 && la.every((r) => r.currency === 'AUD') && new Set(la.map((r) => r.entry_id)).size === 1, JSON.stringify(la));

    const bill = await own({ kind: 'expense', class: 'rent', supplier: SUP.id, date: day, amount_minor: 22000, narration: 'Metro bill', client_ref: ref(2) });
    ok('setup: a credit bill of 220.00 to the supplier posts', bill.status === 200 && bill.body.entry_id, JSON.stringify([bill.status, bill.body]));
    const before = (await stored(M, '%')).length;
    const asked = await own(line(3, { amount_minor: 22000 }));
    ok('SL-2 a bank line of 220.00 to the same supplier is asked: 422 NEEDS_WHICH_BILL naming the 22000 bill, nothing posted', asked.status === 422 && asked.body.code === 'NEEDS_WHICH_BILL' && asked.body.bill && asked.body.bill.open_minor === 22000 && (await stored(M, '%')).length === before, JSON.stringify([asked.status, asked.body]));
    const no = await own(line(3, { amount_minor: 22000, not_this_bill: true }));
    const ln = await stored(M, '%' + ref(3));
    ok('SL-3 not_this_bill:true posts: 200, Dr 22000 · Cr 22000', no.status === 200 && ln.length === 2 && sum(ln, 'dr') === 22000 && sum(ln, 'cr') === 22000, JSON.stringify([no.status, no.body, ln]));
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
