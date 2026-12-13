// @guard
/**
 * tests/rail-chit-line-total.test.cjs - CT-1211 (rail, 11 Dec 2026): THE LINE TOTAL KEPT ON A CHIT IS THE SERVER'S.
 * The header total was always the engine's; the stored per-line `total` was the screen's (and offers-live and the rewards read it). lib/line-total re-stamps it before sendOffers:
 * a client total that disagrees is replaced and the line id named in the answer (`corrected`); a missing one is filled; a counter bill is only filled, never overwritten. Nothing is refused (stage 1).
 * Hand: 3 x 10.00 = 30.00 (the screen said 25.00) - 3 x 3.335 = 10.005 -> 10.01 half up - list_price 12 over price 10, 3 units = 30.00 (owed is the sold price) -
 * price 10, offer.off 2, 3 units = 28.00 - 2 x 11.00 (tax-inclusive AU shelf price) = 22.00 - JPY 3 x 33.5 = 100.5 -> 101.
 */
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
let pass = 0,
  fail = 0;
const ok = (name, cond, why) => {
  if (cond) {
    pass++;
    console.log('   ok   ' + name);
  } else {
    fail++;
    console.log('   FAIL ' + name + (why ? '\n          ' + why : ''));
  }
};
const J = (x) => JSON.stringify(x);
const SHOP = '11111111-1111-4111-8111-111111111111';
const shopRow = { status: 'active', identity_type: 'entity', identity_id: SHOP, bridge_id: 'CB-SHOP', display_name: 'Test Shop', country: 'IN', gstn: '33AABCK1234F1Z6', policy_flags: { price_includes_tax: 'no' } };
function rowsFor(sql, params) {
  const s = String(sql);
  if (/to_regprocedure\('chit_deliver/.test(s)) return [{ ok: true }];
  if (/business_json->>'client_ref' = \$2/.test(s)) return [];
  if (/SELECT self_copy_pref/.test(s)) return [{ self_copy_pref: null }];
  if (/FROM identities/.test(s) && /identity_id = ANY/.test(s)) return (params[0] || []).map((id) => (id === SHOP ? shopRow : null)).filter(Boolean);
  if (/FROM identities/.test(s) && /identity_id = \$1/.test(s)) return params && params[0] === SHOP ? [shopRow] : [];
  return [];
}
const bound = require('./support/bound-db.cjs').boundDb(rowsFor);
const dbPath = require.resolve(path.join(API, 'db'));
const tx = { query: async (s, p) => ({ rows: rowsFor(s, p) }) };
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    query: async (s, p) => ({ rows: rowsFor(s, p) }),
    queryAs: bound.queryAs, queryFor: bound.queryFor, /* SEC-75: a bound read; blank id or another shop's predicate sees no row */
    withEntity: async (id, fn) => fn(tx),
    withTransaction: async (fn) => fn(tx),
    trySavepoint: async (db, fn, fb) => {
      try {
        return await fn(db);
      } catch (_) {
        return fb;
      }
    },
    onEntity: async (id, db, fn) => fn(tx)
  }
};
const authPath = require.resolve(path.join(API, 'middleware', 'auth'));
require.cache[authPath] = {
  id: authPath,
  filename: authPath,
  loaded: true,
  exports: Object.assign(
    (req, res, next) => {
      const holder = require(path.join(API, 'lib', 'holder')).holderOf;
      req.identity = { identity_id: SHOP, identity_type: 'entity', bridge_id: 'CB-X', display_name: 'Caller' };
      req.api_key = { scopes: ['till'] };
      req.till = holder({ kind: 'api_key', jti: 'k1', scopes: ['till'] }, { till: { id: 'C1' } });
      next();
    },
    { entityOf: (req) => req.identity.identity_id, requireScope: () => (q, s, n) => n(), userOf: (req) => req.identity, forgetKey: () => {}, keyAlive: async () => true }
  )
};
const mint = require(path.join(API, 'lib', 'mint'));
let COPIES = null;
mint.deliver = async (sender, chit_id, copies) => {
  COPIES = copies;
  return { ok: true };
};
try {
  require(path.join(API, 'lib', 'books-hooks')).afterChit = () => Promise.resolve({});
  require(path.join(API, 'lib', 'meter')).meter = async () => {};
  require(path.join(API, 'lib', 'stock-from-chit')).postFor = async () => ({ failed: [], skipped: [] });
} catch (_) {
  /* a hook that is not loaded in this harness needs no stub */
}
require(path.join(API, 'lib', 'tax-shelf')).readShelf = async () => null;
/** the ONE service-ticket path (lib/raiseticket) — captured, never sent */
const TICKETS = [];
const FILED = new Set(); /* the real raiseticket dedupes on client_ref: the same key twice is ONE ticket */
require(path.join(API, 'lib', 'raiseticket')).raise = async (from, who, t) => {
  if (t.client_ref && FILED.has(t.client_ref)) return { raised: false, duplicate: true };
  FILED.add(t.client_ref);
  TICKETS.push({ from, who, t });
  return { raised: true, chit_id: 'ticket-' + TICKETS.length };
};
require(path.join(API, 'lib', 'notify')).sendSupportAlert = async () => ({ ok: true });
const taxLines = require(path.join(API, 'lib', 'tax-lines'));
const express = require('express');
const app = express();
app.use(express.json());
app.use('/api/chits', require(path.join(API, 'routes', 'chits')));

let PORT = 0;
let N = 0;
async function send(body, keep) {
  COPIES = null;
  if (!keep) {
    TICKETS.length = 0;
    FILED.clear();
  }
  const res = await fetch(`http://127.0.0.1:${PORT}/api/chits/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: J(Object.assign({ client_ref: 'c211-' + ++N }, body)) });
  return { status: res.status, answer: await res.json().catch(() => ({})), copies: COPIES, tickets: TICKETS.slice() };
}
const lineTotal = require(path.join(API, 'lib', 'line-total'));
const mkLine = (extra) => Object.assign({ particulars: 'Item', name: 'Item', quantity: 3, price: 10, unit: 'each', gst_rate: 18 }, extra);
const orderBody = (lines, extra) => ({ purpose: 'order', subject: 'Order', recipients: [{ self: true, name: 'self' }], line_items: lines, business_json: Object.assign({ customer: { name: 'Walk-in' } }, extra || {}) });
const counterBody = (lines) => orderBody(lines, { bill_no: 'C1-0002', till: { id: 'C1' }, billed_at: '2026-12-11T05:00:00Z' });
const keptOf = (r) => ((r.copies && (r.copies.find((c) => c.direction === 'sent') || r.copies[0])) || {}).line_items || [];

(async () => {
  /* the helper itself, both directions, no route */
  ok('3 x 10.00 = 30.00', lineTotal.lineTotalOf(mkLine(), 'INR') === 30);
  ok('3 x 3.335 = 10.01 (half up on the decimal, not 10.00)', lineTotal.lineTotalOf(mkLine({ price: 3.335 }), 'INR') === 10.01);
  ok('list_price 12 over price 10, 3 units: owed is the sold price, 30.00', lineTotal.lineTotalOf(mkLine({ list_price: 12 }), 'INR') === 30);
  ok('offer.off 2 and no discount key: 28.00 (the engine reads offer.off as the discount)', lineTotal.lineTotalOf(mkLine({ offer: { off: 2 } }), 'INR') === 28);
  ok('discount 2: 28.00', lineTotal.lineTotalOf(mkLine({ discount: 2 }), 'INR') === 28);
  ok('AU tax-inclusive shelf price 2 x 11.00 = 22.00', lineTotal.lineTotalOf(mkLine({ quantity: 2, price: 11, gst_rate: 10 }), 'AUD') === 22);
  ok('JPY 3 x 33.5 = 100.5 -> 101 (no decimals)', lineTotal.lineTotalOf(mkLine({ price: 33.5 }), 'JPY') === 101);
  const chitsSource = require(path.join(API, 'tools', 'chits-files.cjs')).read(API); /* the chits route's code through the one list (a split keeps this pin honest) */
  const stepList = (chitsSource.match(/const SEND_STEPS = \[([\s\S]*?)\n\];/) || [])[1] || '';
  ok('route pin: sendLineTotals runs before sendOffers in SEND_STEPS (the offers read the server total)', stepList.includes('sendLineTotals') && stepList.indexOf('sendLineTotals') < stepList.indexOf('sendOffers'));
  ok('route pin: the send answer carries lineTotal.answerOf(sendState.corrected)', /lineTotal\.answerOf\(sendState\.corrected\)/.test(chitsSource));
  const sendShape = JSON.parse(fs.readFileSync(path.join(API, 'docs', 'contracts', 'api-output-shapes.json'), 'utf8')).routes['POST /api/chits/send'].schema;
  ok('contract pin: the send 200 schema lists `corrected` (a closed allow-list would drop the key the screen reads)', !!(sendShape.properties && sendShape.properties.corrected && sendShape.properties.corrected.type === 'array'));
  ok('qty / unit_price names are read as the engine reads them',lineTotal.lineTotalOf({ qty: 3, unit_price: 10 }, 'INR') === 30);
  const r1 = lineTotal.restamp([mkLine({ line_id: 'a', total: 25 }), mkLine({ line_id: 'b', total: 30 }), mkLine({ line_id: 'c' }), mkLine({ line_id: 'd', removed: true, total: 1 })], { currency: 'INR' });
  ok('restamp: a (25) corrected to 30, b (30) untouched, c (none) filled, d removed left alone', J(r1.corrected) === '["a"]' && J(r1.filled) === '["c"]' && r1.lines.map((x) => x.total).join() === '30,30,30,1', J(r1));
  const r2 = lineTotal.restamp([mkLine({ line_id: 'a', total: 25 }), mkLine({ line_id: 'c' })], { currency: 'INR', counterBill: true });
  ok('restamp, counter bill: the till total 25 is NEVER overwritten, a missing one is filled', r2.corrected.length === 0 && r2.lines[0].total === 25 && r2.lines[1].total === 30 && J(r2.filled) === '["c"]', J(r2));
  ok('answerOf: absent when nothing was corrected, the ids when something was', J(lineTotal.answerOf([])) === '{}' && J(lineTotal.answerOf(['a'])) === '{"corrected":["a"]}');

  const server = app.listen(0);
  PORT = server.address().port;
  try {
    const t1 = await send(orderBody([mkLine({ total: 25 })]));
    const k1 = keptOf(t1);
    ok('TAMPER: 3 x 10.00 sent as total 25.00 -> 200, STORED 30.00, answer says corrected [the line]', t1.status === 200 && k1.length === 1 && k1[0].total === 30 && Array.isArray(t1.answer.corrected) && t1.answer.corrected.length === 1 && t1.answer.corrected[0] === k1[0].line_id, J([t1.status, t1.answer, k1]));
    const t2 = await send(orderBody([mkLine({ price: 3.335, total: 10 })]));
    ok('ROUNDING: 3 x 3.335 sent as 10.00 -> stored 10.01, corrected', t2.status === 200 && keptOf(t2)[0] && keptOf(t2)[0].total === 10.01 && (t2.answer.corrected || []).length === 1, J([t2.status, t2.answer, keptOf(t2)]));
    const t3 = await send(orderBody([mkLine({ total: 30 })]));
    ok('a correct total: stored as sent, the answer carries no `corrected`', t3.status === 200 && keptOf(t3)[0].total === 30 && t3.answer.corrected === undefined, J([t3.status, t3.answer]));
    const t4 = await send(orderBody([mkLine()]));
    ok('a missing total is filled (30.00), nothing named corrected', t4.status === 200 && keptOf(t4)[0].total === 30 && t4.answer.corrected === undefined, J([t4.status, t4.answer, keptOf(t4)]));
    const t5 = await send(orderBody([mkLine({ total: 25 }), mkLine({ price: 5, quantity: 2, total: 10 })]));
    ok('two lines: only the wrong one is named', t5.status === 200 && (t5.answer.corrected || []).length === 1 && keptOf(t5).map((x) => x.total).join() === '30,10', J([t5.status, t5.answer, keptOf(t5)]));
    const c1 = await send(counterBody([mkLine({ total: 25 })]));
    ok('COUNTER BILL: the till total 25.00 is kept (never overwritten), not named corrected', c1.status === 200 && keptOf(c1)[0] && keptOf(c1)[0].total === 25 && c1.answer.corrected === undefined, J([c1.status, c1.answer, keptOf(c1)]));
  } finally {
    server.close();
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})();
