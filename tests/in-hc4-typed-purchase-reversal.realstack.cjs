'use strict';
/**
 * tests/in-hc4-typed-purchase-reversal.realstack.cjs - L1-HC4 (RED PROOF) on a REAL Postgres as cb_app (RLS on), through the real doors: an India shop (regular, GSTIN of state 29) types a purchase
 * into the books (POST /api/books/events kind expense, 18% included, supplier of state 27 -> IGST, NO chit) on 12 Oct 2026, reverses it on 15 Nov 2026 (POST /api/books/entries/:id/reverse with a
 * date), then reads GSTR-3B (GET /api/tax/gstr?form=gstr3b) and GET /api/tax/ledger for October, November and December. Only the sign-in is a stand-in (as tests/bank-supplier-line.realstack.cjs).
 * Throwaway database only. NOT RUN on the laptop (hook): run on a booked SIT box.
 * HAND-COMPUTED  1,180.00 paid, 18% included: taxable 1,000.00 + IGST 180.00 (inclusive: taxable = total - tax). Minor: 118000 = 100000 + 18000.
 *   HC-1 the books: Dr expense 100000 + Dr input_igst 18000 - Cr bank/payable 118000 (Dr = Cr); the reversal mirrors it (input_igst net 0 on 15 Nov).
 *   HC-2 October (read AFTER the reversal, as filed): 4(A)(5) OTH iamt 180.00, NO 4(B) row, ledger itc.igst 180.            GREEN today and after (a filed month is not rewritten)
 *   HC-3 November: 4(B)(2) OTH iamt 180.00, 4(A)(5) iamt 0, 4 net iamt -180.00, ledger itc.igst -180.                          RED today (nothing takes the credit back)
 *   HC-4 November 6.1 credit available igst 0.00 = the books' Input IGST at 30 Nov (0): the return and the books carry the SAME total (180 opening - 180 take-back). RED today (180.00)
 *   HC-5 December: 4(B) none, 4(A)(5) 0, credit available igst 0.00 (the carried credit reads the books, no second count). GREEN today and after
 *   HC-6 the books do not move: input_igst balance at 30 Nov is 0 and the journal holds exactly 2 entries for the purchase (original + reversal).
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/in-hc4-typed-purchase-reversal.realstack.cjs
 * CARD      14-accounting/gst-returns
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'hc4_test_secret_at_least_32_chars_padding';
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
fakeAuth.requireScope = () => (req, res, next) => next(); /* routes/tax.js asks for it when it loads */
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };

const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const RUN = 'hc' + (Date.now() % 1e10).toString(36).padStart(6, '0');

/** a GSTIN: 2-digit state + PAN-shaped 10 + entity 1 + Z + the check character (the standard mod-36 sum), so the door's own number check passes */
function gstin(state, pan) {
  const set = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', body = state + pan + '1Z';
  const sum = body.split('').reduce((total, ch, i) => { const v = set.indexOf(ch) * (i % 2 ? 2 : 1); return total + Math.floor(v / 36) + (v % 36); }, 0);
  return body + set[(36 - (sum % 36)) % 36];
}
const SHOP_GSTIN = gstin('29', 'AABCH4400A'), SUPPLIER_GSTIN = gstin('27', 'AAPFU0939F');

async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'IN', 'INR', $3) RETURNING identity_id, display_name", [bridgeId, 'HC4 shop ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'hc4-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const lines = (M, like) => withEntity(M.id, (h) => h.query(
  `SELECT e.entry_id, to_char(e.posting_date, 'YYYY-MM-DD') AS day, a.role, l.dr_minor::bigint AS dr, l.cr_minor::bigint AS cr
     FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
    WHERE e.entity_id = $1 AND e.source_ref LIKE $2 ORDER BY e.entry_no, l.line_no`, [M.id, like])).then((r) => r.rows.map((x) => Object.assign(x, { dr: Number(x.dr), cr: Number(x.cr) })));
/** the Input IGST account's balance (dr - cr) up to and including a day, minor units: the books' own answer */
const inputIgstAt = (M, day) => withEntity(M.id, (h) => h.query(
  `SELECT COALESCE(SUM(l.dr_minor - l.cr_minor), 0)::bigint AS minor
     FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id AND l.entity_id = e.entity_id JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id
    WHERE e.entity_id = $1 AND a.role = 'input_igst' AND to_char(e.posting_date, 'YYYY-MM-DD') <= $2`, [M.id, day])).then((r) => Number(r.rows[0].minor));
const rev = (r) => (r.itc_elg.itc_rev || []).find((x) => x.ty === 'OTH') || { iamt: 0 };

async function main() {
  const M = await business('m');
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/tax', require(path.join(API, 'routes', 'tax.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, timezone: 'Asia/Kolkata', tax: { registered: true, number: SHOP_GSTIN, scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
    const on = await call(ownerOf(M), 'POST', '/api/books/enable', {});
    ok('setup: the ledger is on for a registered India shop', on.status === 200, JSON.stringify(on));
    const own = (method, route, b) => call(ownerOf(M), method, route, b);

    const bought = await own('POST', '/api/books/events', { kind: 'expense', class: 'rent', date: '2026-10-12', amount_minor: 118000, tax_rate: '18', supplier_gstin: SUPPLIER_GSTIN, supplier_name: 'Metro Trade Supplies', paid_from: 'bank', narration: 'HC4 typed purchase', client_ref: 'hc4:' + RUN + ':buy' });
    ok('setup: the purchase posts on 12 Oct (200, an entry)', bought.status === 200 && bought.body && bought.body.entry_id, JSON.stringify([bought.status, bought.body]));
    const first = await lines(M, '%hc4:' + RUN + ':buy');
    const igst = first.filter((r) => r.role === 'input_igst');
    ok('HC-1 the books: Input IGST Dr 18000, whole entry Dr = Cr 118000', igst.length === 1 && igst[0].dr === 18000 && first.reduce((t, r) => t + r.dr, 0) === 118000 && first.reduce((t, r) => t + r.cr, 0) === 118000, JSON.stringify(first));

    const back = await own('POST', '/api/books/entries/' + bought.body.entry_id + '/reverse', { reason: 'HC4 returned to the supplier', date: '2026-11-15' });
    ok('setup: the reversal posts on 15 Nov (200)', back.status === 200 && back.body && back.body.ok !== false, JSON.stringify([back.status, back.body]));
    const all = await withEntity(M.id, (h) => h.query("SELECT to_char(posting_date, 'YYYY-MM-DD') AS day, reverses_entry_id FROM journal_entry WHERE entity_id = $1 AND (entry_id = $2 OR reverses_entry_id = $2) ORDER BY entry_no", [M.id, bought.body.entry_id]));
    ok('HC-6 the journal holds the original (12 Oct) and ONE reversal (15 Nov); Input IGST is 18000 at 31 Oct and 0 at 30 Nov', all.rows.length === 2 && all.rows[0].day === '2026-10-12' && all.rows[1].day === '2026-11-15' && (await inputIgstAt(M, '2026-10-31')) === 18000 && (await inputIgstAt(M, '2026-11-30')) === 0, JSON.stringify(all.rows));

    const three = (month) => own('GET', '/api/tax/gstr?month=' + month + '&form=gstr3b');
    const ledger = (month) => own('GET', '/api/tax/ledger?month=' + month);
    const oct = await three('2026-10'), octL = await ledger('2026-10');
    ok('HC-2 October as filed: 4(A)(5) iamt 180.00, no 4(B) row, ledger itc.igst 180', oct.status === 200 && oct.body.itc_elg.itc_avl[0].iamt === 180 && (oct.body.itc_elg.itc_rev || []).length === 0 && octL.body.itc.igst === 180, JSON.stringify([oct.status, oct.body && oct.body.itc_elg, octL.body && octL.body.itc]));

    const nov = await three('2026-11'), novL = await ledger('2026-11');
    ok('HC-3 November: 4(B)(2) Others iamt 180.00 (the credit comes back)', nov.status === 200 && rev(nov.body).iamt === 180, JSON.stringify([nov.status, nov.body && nov.body.itc_elg]));
    ok('HC-3 November: 4(A)(5) iamt 0 and 4 net iamt -180.00', nov.status === 200 && nov.body.itc_elg.itc_avl[0].iamt === 0 && nov.body.itc_elg.itc_net.iamt === -180, JSON.stringify(nov.body && nov.body.itc_elg));
    ok('HC-3 November: /api/tax/ledger itc.igst -180', novL.status === 200 && novL.body.itc.igst === -180, JSON.stringify(novL.body && novL.body.itc));
    const pay = (r) => (r.body && r.body._cb && r.body._cb.payment && r.body._cb.payment.itc_available) || {};
    ok('HC-4 November 6.1 credit available igst 0.00 = the books\' Input IGST at 30 Nov (0)', nov.status === 200 && pay(nov).igst === (await inputIgstAt(M, '2026-11-30')) / 100, JSON.stringify([pay(nov), nov.body && nov.body._cb && nov.body._cb.payment]));

    const dec = await three('2026-12');
    ok('HC-5 December: no 4(B) row, 4(A)(5) 0, credit available igst 0.00 (counted once, never twice)', dec.status === 200 && (dec.body.itc_elg.itc_rev || []).length === 0 && dec.body.itc_elg.itc_avl[0].iamt === 0 && pay(dec).igst === 0, JSON.stringify([dec.status, dec.body && dec.body.itc_elg, pay(dec)]));
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
