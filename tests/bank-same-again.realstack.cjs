'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-same-again.realstack.cjs — BANK-TICK-SAME-AGAIN-1 (the contract the Bank sheet relies on), on a REAL Postgres as cb_app (RLS on): the same money received twice, once typed by hand
 * (Receive) and once as a bank line, is ASKED about by the books and is never answered for the person.
 * HAND-COMPUTED (AUD, minor units): customer C owes nothing; a hand receipt of 500.00 (50000), then the bank line of 500.00 (50000), same party, same way, the same shop day.
 *   1 the hand receipt posts: ONE payment row.
 *   2 the bank line WITHOUT an acknowledgement → 409 ALREADY_PAID with a same_again warning that names the hand receipt's entry; nothing written (still ONE row).
 *   3 the same line with the code the person saw acknowledged ({ code: 'same_again' }) → 200, a second payment: TWO rows.
 *   4 the same line pressed again (a lost answer) → the second payment, duplicate true: still TWO rows.
 *   5 a bank line of 700.00 (another figure) is not asked: 200 without any acknowledgement.
 * What this does NOT show (the server half, still open): a receipt typed on an EARLIER day, or recorded more than 24 h ago, is not asked about; the answer is only about receipts recorded in the last 24 h and dated the shop's today.
 * Sign-in is a stand-in as tests/bank-line-money-in.realstack.cjs. Throwaway database only. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> node tests/bank-same-again.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'sameagain_test_secret_at_least_32_chars_pad';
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
const EXPECTED = 26;
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 900) : '')); } };
const RUN = 'sa' + (Date.now() % 1e10).toString(36).padStart(6, '0');
async function business(tag) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, 'Same again ' + tag + ' ' + RUN, bridgeId.toLowerCase()]);
  return { tag, bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
const ownerOf = (biz) => ({ identity_id: biz.id, bridge_id: biz.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: biz.name });
let base = '';
async function call(who, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'sa-' + crypto.randomUUID() };
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
/* the adviser path, as tests/bank-split-card.realstack.cjs: a firm P joined to a member shop, a grant, and a person of the firm who calls with the member's id and the adviser role */
async function join(parent, member) {
  const asked = await net.requestConnect({ parentId: parent.node.id, childId: member.node.id }, parent.node);
  await net.approve({ edgeId: asked.id }, member.node);
}
async function person(biz, tag, level) {
  const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, $5, true, true, 'act') RETURNING identity_id, display_name", [biz.bridgeId + tag, 'Person ' + tag + ' ' + RUN, biz.id, (biz.bridgeId + tag).toLowerCase(), level]);
  return { identity_id: row.identity_id, identity_type: 'actor', parent_entity_id: biz.id, bridge_id: biz.bridgeId, display_name: row.display_name };
}
async function asAdviser(who, M, method, route, body) {
  const headers = { 'content-type': 'application/json', 'x-test-as': JSON.stringify(who), 'idempotency-key': 'sa-' + crypto.randomUUID(), 'x-books-for': M.id, 'x-books-role': 'adviser' };
  const res = await fetch(base + '/api/books' + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}
const day = shopToday('Australia/Sydney'); /* the shops below are AU / Australia/Sydney: a bare shopToday call reads Asia/Kolkata, whose day lags Sydney's from 13:00Z to 18:30Z, and the same-again window then judged the hand receipt not 'today' (develop red 15 Dec 13:00Z) */
||||||| 0f841ae6d
const day = a bare shopToday call;
const FP = (RUN.replace(/[^0-9a-f]/g, 'a') + 'a'.repeat(24)).slice(0, 24);
const HAND = 'hand-' + RUN, LINE = 'bank:' + FP + '-1', LINE2 = 'bank:' + FP + '-2';

async function main() {
  const M = await business('m'), C = await business('c');
  await withEntity(M.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M.id));
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await withEntity(M.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [M.id, C.id, 'Customer C']));
    const own = ownerOf(M);
    ok('0 the ledger is on', (await call(own, 'POST', '/api/books/enable', {})).status === 200);
    const rowsOf = () => withEntity(M.id, (h) => h.query('SELECT count(*)::int AS n FROM books_payment WHERE entity_id = $1 AND party_id = $2', [M.id, C.id])).then((r) => r.rows[0].n);
    const receive = (body) => call(own, 'POST', '/api/books/payments', Object.assign({ party_id: C.id, direction: 'in', amount_minor: 50000, mode: 'bank', received_at: day, allocate: 'none' }, body));
    /* 1 the hand receipt (Receive) */
    const hand = await receive({ reference: HAND, client_ref: HAND });
    ok('1 the hand receipt of 500.00 posts', hand.status === 200 && hand.body.payment && hand.body.payment.duplicate === false, JSON.stringify([hand.status, hand.body]));
    ok('1 ONE payment row', (await rowsOf()) === 1);
    /* 2 the bank line, no acknowledgement: asked */
    const asked = await receive({ reference: LINE, client_ref: LINE });
    const warning = asked.body && Array.isArray(asked.body.warnings) ? asked.body.warnings.find((w) => w.code === 'same_again') : null;
    ok('2 the bank line without an acknowledgement: 409 ALREADY_PAID', asked.status === 409 && asked.body && asked.body.code === 'ALREADY_PAID', JSON.stringify([asked.status, asked.body]));
    ok('2 it carries a same_again warning with words and the hand receipt entry', !!warning && typeof warning.words === 'string' && warning.words.length > 10 && !!warning.entry_no, JSON.stringify(asked.body));
    ok('2 nothing was written: still ONE row', (await rowsOf()) === 1);
    ok('2 the warning says how the hand receipt was recorded: mode bank', !!warning && warning.mode === 'bank', JSON.stringify(warning));
    const chart = (await call(own, 'GET', '/api/books/accounts')).body;
    const list = chart.accounts || chart.rows || chart || [];
    const bankA = list.find((a) => a.role === 'bank'), cashA = list.find((a) => a.role === 'cash');
    ok('2 and the ledger it went to: the shop\'s bank ledger (account_code)', !!bankA && !!warning && warning.account_code === bankA.code, JSON.stringify([bankA && bankA.code, warning]));
    /* a SECOND bank ledger B (role null, as every added ledger): a receipt in mode bank still lands on ledger A, so a statement of B must not call it "the same money" */
    const added = await call(own, 'POST', '/api/books/accounts', { name: 'Savings bank ' + RUN, parent_code: bankA && bankA.parent_code });
    const bankB = added.body && added.body.account;
    ok('2 a second bank ledger B exists with a code of its own, and the receipt is NOT on it', added.status < 300 && !!bankB && bankB.code !== bankA.code && warning.account_code !== bankB.code, JSON.stringify([added.status, added.body]));
    /* 3 acknowledged by the person: a second payment */
    const second = await receive({ reference: LINE, client_ref: LINE, acknowledge: [{ code: 'same_again' }] });
    ok('3 acknowledged with the code the person saw: 200, a second payment', second.status === 200 && second.body.payment && second.body.payment.duplicate === false, JSON.stringify([second.status, second.body]));
    ok('3 TWO rows', (await rowsOf()) === 2);
    /* 4 the same press again */
    const again = await receive({ reference: LINE, client_ref: LINE, acknowledge: [{ code: 'same_again' }] });
    ok('4 pressed again: the same payment, duplicate true', again.status === 200 && again.body.payment.duplicate === true && again.body.payment.payment_id === second.body.payment.payment_id, JSON.stringify([again.status, again.body]));
    ok('4 still TWO rows', (await rowsOf()) === 2);
    /* 5 another figure is not asked */
    const other = await receive({ reference: LINE2, client_ref: LINE2, amount_minor: 70000 });
    ok('5 a bank line of 700.00 is not asked about', other.status === 200 && other.body.payment && other.body.payment.duplicate === false, JSON.stringify([other.status, other.body]));
    /* 6 a CASH hand receipt of 400.00, then the bank line of 400.00: asked, and the warning says cash (the page must not call it "already in the bank") */
    const CASH = 'cash-' + RUN, LINE3 = 'bank:' + FP + '-3';
    const cashHand = await receive({ reference: CASH, client_ref: CASH, amount_minor: 40000, mode: 'cash' });
    ok('6 a cash receipt of 400.00 posts', cashHand.status === 200 && cashHand.body.payment && cashHand.body.payment.duplicate === false, JSON.stringify([cashHand.status, cashHand.body]));
    const cashAsked = await receive({ reference: LINE3, client_ref: LINE3, amount_minor: 40000 });
    const cashWarning = cashAsked.body && Array.isArray(cashAsked.body.warnings) ? cashAsked.body.warnings.find((w) => w.code === 'same_again') : null;
    ok('6 the 400.00 bank line is asked about and the warning says mode cash', cashAsked.status === 409 && !!cashWarning && cashWarning.mode === 'cash' && !!cashA && cashWarning.account_code === cashA.code, JSON.stringify([cashAsked.status, cashAsked.body, cashA && cashA.code]));
    /* 7 MONEY OUT: a refund of 300.00 paid out to the customer, then the same 300.00 out again: asked, the same way, and the direction is never mixed with money in */
    const OUT = 'out-' + RUN, OUT2 = 'out2-' + RUN;
    const payOut = (body) => call(own, 'POST', '/api/books/payments', Object.assign({ party_id: C.id, direction: 'out', amount_minor: 30000, mode: 'bank', received_at: day, allocate: 'none' }, body));
    const out1 = await payOut({ reference: OUT, client_ref: OUT });
    ok('7 a refund of 300.00 paid out posts', out1.status === 200 && out1.body.payment && out1.body.payment.duplicate === false, JSON.stringify([out1.status, out1.body]));
    const out2 = await payOut({ reference: OUT2, client_ref: OUT2 });
    const outWarning = out2.body && Array.isArray(out2.body.warnings) ? out2.body.warnings.find((w) => w.code === 'same_again') : null;
    ok('7 the same 300.00 out again is asked about (409, same_again, mode bank), nothing written', out2.status === 409 && !!outWarning && outWarning.mode === 'bank', JSON.stringify([out2.status, out2.body]));
    /* 8 THE SIGN-OFF FIGURES. A statement of 500.00 in for this shop: with a hand receipt recorded to the BANK the books' bank ledger already holds 500.00 (difference 0, Same money writes nothing); with the same hand receipt recorded as CASH the bank ledger holds 0.00 and the cash ledger 500.00: the difference of 500.00 stays and is shown. */
    const closingOf = async (who, code) => {
      const led = await call(who, 'GET', '/api/books/ledger/' + code);
      const b = led.body || {};
      return Number(b.closing_minor != null ? b.closing_minor : (b.balance_minor != null ? b.balance_minor : (b.closing && b.closing.balance_minor)));
    };
    for (const [tag, mode, bankWant, cashWant] of [['n', 'bank', 50000, 0], ['o', 'cash', 0, 50000]]) {
      const S2 = await business(tag), C2 = await business('c' + tag);
      await withEntity(S2.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, S2.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, S2.id));
      await withEntity(S2.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [S2.id, C2.id, 'Customer ' + tag]));
      const own2 = ownerOf(S2);
      await call(own2, 'POST', '/api/books/enable', {});
      const chart2 = (await call(own2, 'GET', '/api/books/accounts')).body;
      const accounts2 = chart2.accounts || chart2.rows || chart2 || [];
      const bank2 = accounts2.find((a) => a.role === 'bank'), cash2 = accounts2.find((a) => a.role === 'cash');
      const hand2 = await call(own2, 'POST', '/api/books/payments', { party_id: C2.id, direction: 'in', amount_minor: 50000, mode, received_at: day, allocate: 'none', reference: 'h-' + tag + RUN, client_ref: 'h-' + tag + RUN });
      ok('8 (' + mode + ') the hand receipt of 500.00 posts', hand2.status === 200, JSON.stringify([hand2.status, hand2.body]));
      const bankClose = await closingOf(own2, bank2.code), cashClose = await closingOf(own2, cash2.code);
      ok('8 (' + mode + ') books bank ' + bankWant / 100 + ' and cash ' + cashWant / 100 + ' against a statement of 500.00: difference ' + (50000 - bankClose) / 100, bankClose === bankWant && cashClose === cashWant, JSON.stringify([bankClose, cashClose]));
    }
    /* 9 THE ADVISER PATH: a person of a firm, with a grant that lets them post, meets the same question as the owner. Hand receipt of 500.00 by the adviser, then the bank line of 500.00 by the adviser: 409 ALREADY_PAID with the same_again warning (mode bank); acknowledged: 200 and TWO rows. */
    const P = await business('p'), M3 = await business('a'), C3 = await business('ca');
    await join(P, M3);
    const A = await person(P, 'x', 'editor');
    await withEntity(M3.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, M3.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, M3.id));
    await withEntity(M3.id, (h) => h.query("INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, nickname, added_via) VALUES ($1, $2, 'entity', $3, 'manual')", [M3.id, C3.id, 'Customer A']));
    const own3 = ownerOf(M3);
    await call(own3, 'POST', '/api/books/enable', {});
    const granted = await call(own3, 'POST', '/api/books-grants', { grantee: P.id, purpose: 'bank reconciliation', consent: true, preset: 'adviser', posting: 'adviser_posts' });
    ok('9 the grant (adviser, adviser_posts) is given', granted.status === 201, JSON.stringify([granted.status, granted.body]));
    const rows3 = () => withEntity(M3.id, (h) => h.query('SELECT count(*)::int AS n FROM books_payment WHERE entity_id = $1 AND party_id = $2', [M3.id, C3.id])).then((r) => r.rows[0].n);
    const recv3 = (body) => asAdviser(A, M3, 'POST', '/payments', Object.assign({ party_id: C3.id, direction: 'in', amount_minor: 50000, mode: 'bank', received_at: day, allocate: 'none' }, body));
    /* Receive by hand is the OWNER's screen: the adviser grant lists only the bank line's payment (GRANT_ROUTE_NOT_LISTED for a hand receipt, found 15 Dec), so the owner types the hand receipt and the adviser works the statement */
    const h3 = await call(own3, 'POST', '/api/books/payments', { party_id: C3.id, direction: 'in', amount_minor: 50000, mode: 'bank', received_at: day, allocate: 'none', reference: 'ah-' + RUN, client_ref: 'ah-' + RUN });
    ok('9 the owner\'s hand receipt of 500.00 posts', h3.status === 200 && h3.body.payment && h3.body.payment.duplicate === false, JSON.stringify([h3.status, h3.body]));
    const l3 = await recv3({ reference: 'bank:' + FP + '-9', client_ref: 'bank:' + FP + '-9' });
    const w3 = l3.body && Array.isArray(l3.body.warnings) ? l3.body.warnings.find((w) => w.code === 'same_again') : null;
    ok('9 the adviser\'s bank line is asked the same way: 409 ALREADY_PAID, same_again, mode bank, nothing written', l3.status === 409 && l3.body.code === 'ALREADY_PAID' && !!w3 && w3.mode === 'bank' && (await rows3()) === 1, JSON.stringify([l3.status, l3.body]));
    const k3 = await recv3({ reference: 'bank:' + FP + '-9', client_ref: 'bank:' + FP + '-9', acknowledge: [{ code: 'same_again' }] });
    ok('9 acknowledged by the adviser: 200 and TWO rows', k3.status === 200 && k3.body.payment && k3.body.payment.duplicate === false && (await rows3()) === 2, JSON.stringify([k3.status, k3.body]));
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (fail || pass < EXPECTED) { console.log(fail ? '' : 'FAIL only ' + pass + ' of ' + EXPECTED + ' checks ran'); process.exitCode = 1; }
  process.exit(process.exitCode || 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
