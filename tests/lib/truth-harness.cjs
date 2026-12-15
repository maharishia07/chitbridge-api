'use strict';
/**
 * tests/lib/truth-harness.cjs — THE ONE HARNESS every `tests/<box>-truth.realstack.cjs` shares (K-TRUTH-1, 2026-10-19).
 *
 * owns: the local-only guard · the doors (j/ok) · the case runner with the `gap:` marker · expect/near · a fresh test shop.
 * called by: tests/stock-truth.realstack.cjs, tests/rail-truth.realstack.cjs (and each later box file: one file per box).
 * Lifted out of stock-truth (widen, never copy). A case whose expected result is the PRINCIPLE (not today's code) carries
 * `gap:` — a FAIL there is a RECORDED finding (RAIL-BACKLOG / toolset/known-failing.json), never a quiet fix inside the test.
 *
 * ⚠️ LOCAL OR A NAMED SIT BOX ONLY (tests/lib/run-target.cjs, the one allow-list): refuses production always, and any api/database not local or the named box's own. Writes go
 * through routes; the database is read with SELECT (a case that must ARM a precondition says so in its own words).
 * CARD 01-rail-core-the-chit/README
 */
const API = (process.env.API_BASE || 'http://127.0.0.1:3100').replace(/\/$/, '');
const DB = process.env.TRUTH_DB || process.env.STOCK_DB || 'postgres://postgres:cblocal@127.0.0.1:55432/cb_local';
const TARGET = require('./run-target.cjs').assertTarget(API, DB, 'truth-harness');   /* the ONE allow-list: local, or a named SIT box the runner is ON; production never */

const ENTITY_OTP = TARGET.entityOtp, CUSTOMER_OTP = TARGET.customerOtp;   /* local: lib/dev-otp.js fixed codes; SIT box: today's tester code */
const DEVICE = process.env.CB_TEST_DEVICE || (process.env.CB_TEST_DEVICE = 'truth-harness-' + crypto.randomUUID().slice(0, 12));   /* one id for the whole process, shared with scripts/seed-local.cjs */   /* SEC-113: a sign-in without a device id is refused NO_DEVICE; every call of a session carries X-Device-Id (lib/person-session) */
const results = [];
const LOG = require('./call-log.cjs');   /* what the run sent, for the SIT junit's endpoint rows */

/** the doors (the seed's own j()); an unsigned write is a public door, each call its own attempt with its own Idempotency-Key (API-3 S36) */
async function jOnce(path, { method = 'GET', token, body } = {}) {
  const once = method !== 'GET' ? { 'idempotency-key': crypto.randomUUID() } : {}; /* FIN-63: every write is one attempt with its own key (the books money doors require it) */
  const r = await fetch(API + path, { method, headers: Object.assign({ 'content-type': 'application/json', 'x-device-id': DEVICE }, token ? { authorization: 'Bearer ' + token } : {}, once), body: body ? JSON.stringify(body) : undefined });
  LOG.record(method, path, r.status);
  let b = null; try { b = await r.json(); } catch (_) { /* a reply with no JSON body (bytes, 204) is read as {} */ }
  return { status: r.status, b: b || {} };
}
/** W-28: the books switch on only when the pack's own answers are given. The ONE place a test answers them: a switch-on refused COUNTRY_SETUP_PENDING gets its missing
 *  answers from the shop's own profile (zone: the first the pack names; tax registration: not registered; each required ask: the pack's first takeable option) and is sent once more. */
/** the answer a harness shop gives to a setup question: the first takeable option, except the tax basis, which is ACCRUAL (the books' default and what the older tests were written on; cash is chosen explicitly via o.particulars) */
const takeable = (ask) => (ask.key === 'basis' ? 'accrual' : (ask.options.find((option) => !option.coming) || ask.options[0]).value);
async function answerSetup(token, missing) {
  const profile = ok(await jOnce('/api/governance/country-setup', { token }), 'country profile').b;
  const owed = new Set((missing || []).map((item) => item.field));
  const particulars = Object.assign({}, profile.asked || {});
  for (const ask of profile.asks || []) if (owed.has(ask.key)) particulars[ask.key] = takeable(ask);
  const tax = owed.has('tax_registration') ? Object.assign({}, profile.tax, { registered: false }) : profile.tax;
  const timezone = owed.has('timezone') ? (profile.zones || [])[0] : profile.timezone;
  const save = { country: profile.country.code, currency: profile.currency, fy_start_month: profile.fy_start_month, timezone, tax, particulars };
  ok(await jOnce('/api/governance/country-setup', { method: 'PUT', token, body: save }), 'country answers');
}
async function j(path, opts) {
  const reply = await jOnce(path, opts);
  const o = opts || {};
  if (path !== '/api/books/enable' || o.method !== 'POST' || !o.token || reply.status !== 422 || reply.b.code !== 'COUNTRY_SETUP_PENDING') return reply;
  await answerSetup(o.token, reply.b.missing);
  return jOnce(path, opts);
}
/** a call the JSON door `j` cannot make (multipart, bytes): the same device id rides it, as the web's fetch wrapper (public/app/device-id.js) stamps every real call (SEC-113) */
function raw(path, token, init) { const o = init || {}; return fetch(API + path, Object.assign({}, o, { headers: Object.assign({ 'x-device-id': DEVICE }, token ? { authorization: 'Bearer ' + token } : {}, o.headers || {}) })); }
function ok(reply, what) { if (reply.status >= 300) throw new Error(what + ': HTTP ' + reply.status + ' ' + JSON.stringify(reply.b).slice(0, 240)); return reply; }
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** the case runner: an expectation that fails is recorded with what was seen */
async function kase(id, title, fn, gap) {
  const from = LOG.calls.length; LOG.state.current = id;   /* the requests this case sends ride on its result (calls: METHOD + path + status), for the SIT junit's endpoint rows */
  const before = results.length;   /* a case that called skip() for its OWN id is a skip: it is not also an ok, and it does not count as a pass (L1-SKIP-NOT-OK) */
  try { const seen = await fn(); if (results.slice(before).some((r) => r.skip && r.id === id)) return; results.push({ id, title, pass: true, seen: seen || '', gap, calls: LOG.since(from) }); console.log('  ok   ' + id + ' ' + title); }
  catch (e) { results.push({ id, title, pass: false, seen: e.message, gap, calls: LOG.since(from) }); console.log('  FAIL ' + id + ' ' + title + (gap ? '  [gap: ' + gap + ']' : '') + '\n         ' + e.message); }
  finally { LOG.state.current = null; }
}
function expect(cond, said) { if (!cond) throw new Error(said); }
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-6;

/** the chits a counter and goods-in send (shapes: seed-local demoBillChit / demoReceiptChit; till.html chitOfCN / chitOfDoc) */
const line = (p, qty, unit, price) => ({ particulars: p.name, quantity: qty, unit: unit || p.unit, price, total: qty * price });
function receipt(no, rows, at) {
  return { recipients: [{ self: true, name: 'self' }], purpose: 'receipt', subject: 'Goods received ' + no, manual_subject: 'Goods received ' + no, client_ref: no,
    business_json: { doc: 'receipt', doc_no: no, doc_at: at || new Date().toISOString(), party: { name: 'Stock truth supplier' } },
    line_items: rows.map(([p, qty, cost, unit]) => Object.assign(line(p, qty, unit, cost), { item_data: { item_id: p.id } })) };
}
/** the options a bill or a credit note may carry (LIFECYCLE-B3, widened never copied): a third argument that is a string stays `billedAt` for the older callers */
function billOpts(o) { return typeof o === 'string' ? { billedAt: o } : o || {}; }
/** a counter line: `discount` (the offer's saving, till.html `save`) lowers `total` and rides as `offer`; `gst_rate` and `hsn` travel when given (till chitOf) */
function billLine(row) {
  const [p, qty, discount] = row, l = Object.assign(line(p, qty, p.unit, p.price), { item_id: p.id });
  if (p.gst_rate !== undefined) l.gst_rate = p.gst_rate;
  if (p.hsn) l.hsn = p.hsn;
  if (discount) { l.total = qty * p.price - discount; l.offer = { off: discount, label: String(discount) + ' off' }; }
  return l;
}
/** the counter's bill chit (till.html chitOf). opts: parts · customer · invoice (the engine's determine(), carried unchanged) · terms · billedAt · till · cashRound · slip */
function bill(no, rows, optsOrBilledAt) {
  const o = billOpts(optsOrBilledAt), lines = rows.map(billLine);
  const total = o.invoice && o.invoice.ValDtls ? Number(o.invoice.ValDtls.TotInvVal) : lines.reduce((a, l) => a + l.total, 0);
  const parts = o.parts || [{ how: 'cash', amount: total }], paid = parts.reduce((a, x) => a + (Number(x.amount) || 0), 0);
  const till = Object.assign({ id: 'C1', name: 'Counter 1', host: 'browser' }, o.till || {});
  return { recipients: [{ self: true, name: 'self' }], purpose: 'order', subject: 'Counter sale ' + no, manual_subject: 'Counter sale ' + no, client_ref: no,
    business_json: Object.assign({ customer: o.customer || { name: 'Walk-in' }, till, bill_no: no, billed_at: o.billedAt || new Date().toISOString(),
      payment: { mode: parts.map((x) => x.how).join('+'), paid, change: 0, parts, cash_round: o.cashRound }, slip: o.slip || 'cash' },
    o.terms ? { terms: o.terms } : {}, o.invoice ? { invoice: o.invoice } : {}),
    line_items: lines };
}
/** the counter's credit note (till.html chitOfCN). opts: invoice (of what goes back, so the api never derives through the shop's price flag — services.js:201) · parts (the refund) · customer · till · againstId */
function creditNote(no, against, rows, opts) {
  const o = opts || {}, lines = rows.map(billLine);
  const total = o.invoice && o.invoice.ValDtls ? Number(o.invoice.ValDtls.TotInvVal) : lines.reduce((a, l) => a + l.total, 0);
  const parts = o.parts || [{ how: 'cash', amount: total }], till = Object.assign({ id: 'C1', name: 'Counter 1', host: 'browser' }, o.till || {});
  return { recipients: [{ self: true, name: 'self' }], purpose: 'credit_note', subject: 'Credit note ' + no, manual_subject: 'Credit note ' + no, client_ref: no,
    business_json: Object.assign({ customer: o.customer || { name: 'Walk-in' }, till, doc: 'credit_note', slip: 'credit_note', bill_no: no,
      billed_at: o.billedAt || new Date().toISOString(), against: Object.assign({ bill_no: against }, o.againstId ? { chit_id: o.againstId } : {}), reason: 'returned',
      refund: { parts, total } }, o.invoice ? { invoice: o.invoice } : {}),
    line_items: lines };
}
/** one partner row: [product, qty, price?] — the price is the SUPPLIER's rate when it differs from the product's own; `item_id` rides on the line (when the product has one) so the match and deliver-lines find it */
function partnerLine(row) {
  const [p, qty, price] = row, rate = price == null ? p.price : price;
  return Object.assign(line(p, qty, p.unit, rate), p.id ? { item_data: { item_id: p.id } } : {});
}
/* the send looks up by bridge id first, but its recipients rule (lib/chits-input namesNobody) wants an id or a name beside it: the name rides too */
const toRecipients = (to) => {
  const bridge = typeof to === 'object' ? to.bridge : to;
  return [{ bridge_id: bridge, display_name: (typeof to === 'object' && to.name) || bridge, kind: 'to' }];
};
/** a purchase order chit sent to a partner (P2P step 2: purpose 'order'). No side by default, as the app sends it: sideOf reads the direction, so the
 *  sender's copy is a buy and the partner's received copy a sell (its despatch task). A stated side is read on BOTH copies. opts: to (bridge id, or { bridge, name }) · side · note */
function order(no, rows, opts) {
  const o = opts || {};
  return { recipients: toRecipients(o.to), purpose: 'order', subject: 'Order ' + no, manual_subject: 'Order ' + no, client_ref: no,
    business_json: Object.assign(o.side ? { side: o.side } : {}, { order_no: no, note: o.note || 'lifecycle run' }), line_items: rows.map(partnerLine) };
}
/** an invoice chit sent to a partner (seed-local demoSupplierBill's shape). opts: to · invoice (the engine's determine(), carried unchanged) · against (the order chit id: written as against.chit_id AND order.from) · billedAt */
function invoice(no, rows, opts) {
  const o = opts || {};
  return { recipients: toRecipients(o.to), purpose: 'invoice', subject: 'Invoice ' + no, manual_subject: 'Invoice ' + no, client_ref: no,
    business_json: Object.assign({ bill_no: no, billed_at: o.billedAt || new Date().toISOString() },
      o.invoice ? { invoice: o.invoice } : {}, o.against ? { against: { chit_id: o.against }, order: { from: o.against } } : {}),   /* order.from is the link the match, the books and open-orders read (OPS-82); against stays for the receipt-side readers */
    line_items: rows.map(partnerLine) };
}
/** a fresh shop made for this run: register → verify with the dev code → country. `tag` keeps User IDs apart (≤ 20 chars).
 *  `opts.tax`: tax registration is NEVER assumed (DECISIONS 2026-10-29) — left out, the shop's tax stays UNKNOWN; a test that means "not registered"
 *  says so: freshShop(tag, label, { tax: { registered: false } }). (Today's route stores an absent tax as registered:false — SET-38, settings area.) */
async function freshShop(tag, label, opts) {
  const o = opts || {}, email = tag + '@' + TARGET.emailDomain;
  ok(await j('/api/entities/register', { method: 'POST', body: { email, display_name: label + ' ' + tag, user_id: tag } }), 'register');
  const v = ok(await j('/api/entities/verify', { method: 'POST', body: { email, otp: ENTITY_OTP, device_id: DEVICE } }), 'verify (is DEV_OTP armed?)').b;
  const entity = (v.entity && (v.entity.identity_id || v.entity.entity_id)) || (v.identity && v.identity.identity_id);
  const shop = { token: v.token, bridge: v.entity.bridge_id, entity, name: label + ' ' + tag, products: {} };
  ok(await j('/api/entities/profile', { method: 'PATCH', token: shop.token, body: { catalogue_visibility: 'public' } }), 'publish');
  /* the country step as the Country setup screen sends it; `country · currency · fy_start_month · timezone` default to the IN shop, a multi-zone country (AU) must state its zone */
  const country = { country: o.country || 'IN', currency: o.currency || 'INR', fy_start_month: o.fy_start_month || 4 };
  if (o.timezone) country.timezone = o.timezone;
  const body = Object.assign(country, o.tax ? { tax: o.tax } : {});
  const first = ok(await j('/api/governance/country-setup', { method: 'PUT', token: shop.token, body }), 'country').b || {};
  /* W-28: the books switch on only when the pack's required asks are answered (AU: BAS period, GST basis): answer each with the pack's first takeable option unless the test says otherwise */
  const owed = (first.asks || []).filter((ask) => ask.required && !(first.asked || {})[ask.key]);
  if (owed.length) {
    const particulars = Object.assign({}, ...owed.map((ask) => ({ [ask.key]: takeable(ask) })), o.particulars || {});
    ok(await j('/api/governance/country-setup', { method: 'PUT', token: shop.token, body: Object.assign({}, body, { particulars }) }), 'country answers');
  }
  return shop;
}
/** a check the run cannot make yet (a later stage's ids): recorded as a skip, never a pass and never a red. opts.needed = true: the run proves nothing without it, so finish() turns the exit red */
function skip(id, title, why, opts) { results.push({ id, title, pass: true, skip: true, needed: !!(opts && opts.needed), seen: 'SKIP: ' + why, gap: undefined }); console.log('  skip ' + id + ' ' + title + ' (' + why + ')'); }

/** the exit code a finished run earns: a FAIL without a `gap:` marker is red (known gaps are recorded, not red); a skip marked `needed` is red; a run in which EVERY case skipped proved nothing and is red; any other skip stays green, as before */
function exitCodeOf(list) {
  if (list.some((r) => !r.pass && !r.gap) || list.some((r) => r.skip && r.needed)) return 1;
  return list.length > 0 && list.every((r) => r.skip) ? 1 : 0;
}

/** the closing line + optional JSON file (env var named by the caller); the line names the skipped cases (a needed one ends in !) */
function finish(label, jsonFile, extra) {
  const skipped = results.filter((r) => r.skip), skips = skipped.length, pass = results.filter((r) => r.pass && !r.skip).length, fail = results.length - pass - skips;
  console.log('\n── ' + results.length + ' cases · ' + pass + ' pass · ' + fail + ' fail (' + results.filter((r) => !r.pass && r.gap).length + ' of them known gaps)' + (skips ? ' · ' + skips + ' skip (' + skipped.map((r) => r.id + (r.needed ? '!' : '')).join(' ') + ')' : '') + ' ──');
  if (jsonFile) require('fs').writeFileSync(jsonFile, JSON.stringify(Object.assign({ label, results }, extra || {}), null, 2));
  process.exitCode = exitCodeOf(results);
}

module.exports = { exitCodeOf, API, DB, TARGET, ENTITY_OTP, CUSTOMER_OTP, results, j, raw, ok, pause, kase, skip, expect, near, line, receipt, bill, billLine, creditNote, order, invoice, freshShop, finish };
