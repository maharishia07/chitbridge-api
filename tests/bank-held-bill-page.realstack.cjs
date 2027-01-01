'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/bank-held-bill-page.realstack.cjs — a supplier bill the auditor holds, met by a bank line: the web's own Bank page controller and post adapter on a REAL Postgres
 * as cb_app (RLS on). An AU cash-basis shop. By hand (cents): each held bill 20570 (GST 1870); a part of 10000 carries 909 of its GST (10000 x 1870 / 20570 = 909.09).
 *   H1 a line of the bill's amount waits, nothing posts · H2 two bills of the amount, one held · H3 a hold lifted · H4 part payment · H5 one press over a held and a free bill
 *   H6 answered, then posted · H7 taken back: open again, asks again · H8 held after the statement was read · H9 Post all takes the free line and leaves the held one
 * The server is not changed by this: a hold is advisory there. Sign-in is a stand-in. Throwaway database only.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway db> CB_WEB_DIR=<web> node tests/bank-held-bill-page.realstack.cjs
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
const url = process.env.DATABASE_URL || '';
const ALLOWED_HOSTS = /^(localhost|127\.0\.0\.1|db|sit-[a-z0-9]+(\.[a-z0-9.-]+)?)$/;
const parts = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!parts || parts[1] !== 'cb_app' || !ALLOWED_HOSTS.test(parts[2])) { console.error('REFUSED: needs DATABASE_URL as cb_app on localhost, the compose db or a SIT host'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bankheld_test_secret_at_least_32_chars_padding';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const API = path.join(__dirname, '..');
const WEB = process.env.CB_WEB_DIR || path.join(API, '..', 'chitbridge-web');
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
const Books = require(path.join(API, 'lib', 'books.js'));

const pub = (rel) => path.join(WEB, 'public', rel);
const eng = (rel) => path.join(process.env.CB_ENGINES_DIR || path.join(API, '..', 'chitbridge-engines'), 'src', rel);
globalThis.CBMoney = require(eng('money.js'));
require(pub('app/shop-time.js'));
const Spread = fs.existsSync(pub('app/pay-spread.js')) ? require(pub('app/pay-spread.js')) : null; /* absent before the mend: the same cases then show what the page did */
const Preview = require(pub('app/bank-preview.js')), Post = require(pub('app/cap-bank-post.js'));
const ENGINE = { recon: require(eng('bank-recon.js')), project: require(eng('bank-project.js')), entry: require(eng('bank-entry.js')) };

const RUN = 'bh' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const day = shopToday();
let base = '', own = null, shop = null, firm = null, auditor = null, seq = 0, pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info === undefined ? '' : '\n         ' + String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 700))); } };
async function business(tag, name) {
  const bridgeId = 'CB' + RUN + tag;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id, display_name", [bridgeId, name, bridgeId.toLowerCase()]);
  return { bridgeId, id: identity.identity_id, name: identity.display_name, node: await net.nodeOf(identity.identity_id, { ensure: true }) };
}
async function call(method, route, body, as, extra) {
  const headers = Object.assign({ 'content-type': 'application/json', 'x-test-as': JSON.stringify(as || own), 'idempotency-key': 'bh-' + crypto.randomUUID() }, extra || {});
  const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let out = null;
  try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
}

const NAMES = ['Harbour', 'Ridge', 'Cedar', 'Quarry', 'Meadow', 'Lantern', 'Orchard', 'Pebble', 'Willow', 'Falcon', 'Amber', 'Basalt', 'Clover', 'Drift', 'Ember', 'Fern', 'Garnet', 'Hazel', 'Iris', 'Juniper', 'Kestrel', 'Linden', 'Maple', 'Nettle', 'Onyx', 'Poplar'];
async function supplier() {
  seq++;
  const name = NAMES[seq % NAMES.length] + ' ' + NAMES[(seq * 7 + 3) % NAMES.length] + ' Supplies';
  const biz = await business('s' + seq, name);
  await withEntity(shop.id, (h) => h.query('INSERT INTO supplier_list (owner_entity_id, supplier_entity_id, nickname) VALUES ($1, $2, $3)', [shop.id, biz.id, name]));
  return { id: biz.id, name, refs: {} };
}
/** a purchase bill of 205.70 (GST 18.70), its tax invoice confirmed */
async function bill(p, key) {
  const chit = crypto.randomUUID();
  const r = await withEntity(shop.id, (h) => Books.postEntry(h, shop.id, { type: 'purchase_bill', ref: key + seq + RUN, date: day, currency: 'AUD', party: p.id, source_chit_id: chit, source_ref: 'chit:' + chit, against_ref: chit, by_rate: [{ rate: 10, taxable: 187, gst: 18.70 }], paid: {}, round_off: 0 }));
  if (!r || !r.entry_id) throw new Error('bill not posted ' + JSON.stringify(r).slice(0, 300));
  const { rows } = await withEntity(shop.id, (h) => h.query("SELECT ref FROM party_item WHERE entity_id = $1 AND party_id = $2 AND ref_kind = 'bill'", [shop.id, p.id]));
  p.refs[key] = rows.map((x) => x.ref).find((ref) => !Object.values(p.refs).includes(ref));
  await call('POST', '/api/books/tax-invoice/confirm', { all: true, from: day, to: day });
}
async function setup(keys) { const p = await supplier(); for (const k of keys) await bill(p, k); return p; }
/** the auditor's own door: kind 'on_hold' puts the bill's entry on hold, 'removed' lifts it */
async function mark(p, key, kind) {
  const { rows: [row] } = await withEntity(shop.id, (h) => h.query("SELECT entry_id FROM party_item WHERE entity_id = $1 AND ref = $2 AND ref_kind = 'bill'", [shop.id, p.refs[key]]));
  const r = await call('POST', '/api/marks', { adopter: 'acc.audit', subject_id: row.entry_id, kind, note: kind === 'on_hold' ? 'check the goods' : undefined }, auditor, { 'x-books-for': shop.id, 'x-books-role': 'auditor' });
  if (r.status !== 201 && r.status !== 200) throw new Error('mark ' + kind + ' ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 300));
}

const openOf = (p) => withEntity(shop.id, async (h) => {
  const acct = await Books.controlOf(h, shop.id, 'supplier');
  const out = require(path.join(API, 'lib', 'books-engines.js')).receivables().outstanding(await Books.partyItems(h, shop.id, p.id, acct.account_id));
  return Object.keys(p.refs).map((k) => k + ' ' + ((out.by_ref[p.refs[k]] || {}).outstanding_minor || 0)).join(' · ');
});
const gst = async () => Number(((((await call('GET', '/api/books/returns')).body || {}).boxes || []).find((b) => b.code === '1B') || {}).amount_minor || 0);
let BANK_CODE = '';
const bankNow = async () => Number(((await call('GET', '/api/books/ledger/' + BANK_CODE)).body || {}).closing_minor);
const figures = async () => ({ gst: await gst(), bank: await bankNow() });
const moved = async (before) => ({ gst: (await gst()) - before.gst, bank: (await bankNow()) - before.bank });

/** the Bank page on a statement of these lines [{ p, amount }]: its controller, its adapter, the real routes */
async function page(lines) {
  const rail = (await call('GET', '/api/books/bank/rail?from=' + day + '&to=' + day)).body || {};
  const books = rail.books || { parties: [], open_items: [] };
  const rows = lines.map((one, i) => ({ date: day, narration: one.p.name + (lines.length > 1 ? ' ' + (i + 1) : ''), credit_minor: 0, debit_minor: one.amount }));
  const recon = Object.assign({}, ENGINE.recon, { parse: () => ({ ok: true, lines: rows, warnings: [], skipped: [], opening_minor: 0, closing_minor: -lines.reduce((t, one) => t + one.amount, 0) }) });
  const sent = [];
  const api = async (key, o) => {
    const route = { booksPayRecord: '/api/books/payments', booksPayPreview: '/api/books/payments/preview' }[key];
    if (!route) throw Object.assign(new Error('the run has no door for ' + key), { status: 0 });
    const r = await call('POST', route, o.body);
    if (key === 'booksPayRecord') sent.push({ body: o.body, r });
    if (r.status !== 200) throw Object.assign(new Error((r.body && (r.body.message || r.body.detail)) || 'refused'), { status: r.status, code: r.body && r.body.code, data: r.body });
    return r.body;
  };
  const ctl = Preview.create({ engine: { recon, project: ENGINE.project, entry: ENGINE.entry }, currency: 'AUD', statementCurrency: () => 'AUD', account: 'Bank ' + RUN, ledger: () => ({ lines: [], opening_minor: 0, posted_refs: [] }), post: Post.adapter({ api, who: { role: 'owner' } }), lockedMonth: () => null, taxRegistered: true,
    holds: Spread ? (partyId) => Spread.readBills(api, partyId, 'AUD') : undefined,
    suggestOpts: { country: 'AU', bank_sales: true, parties: books.parties || [], get open_items() { return books.open_items || []; } } });
  const loaded = ctl.load('ok', 'statement.csv');
  if (!loaded || !loaded.ok) throw new Error('load refused ' + JSON.stringify(loaded).slice(0, 300));
  const readHolds = async () => { if (ctl.readHolds) await ctl.readHolds(); };
  const item = (i) => ctl.view().items[i];
  const pick = (i, p, key) => ctl.pickBill(item(i).key, p.refs[key], (books.open_items || []).find((o) => o.ref === p.refs[key]));
  const says = (i) => { const it = item(i), res = ctl.view().results[it.key]; return { needs: it.needs || null, against: (it.against || []).map((a) => a.against_ref), result: res ? { ok: res.ok, needs: res.needs || null } : null }; };
  const post = async () => { await ctl.postReady(); };
  const answer = (i) => (ctl.matchHeld ? ctl.matchHeld(item(i).key) : { ok: false, why: 'the page has no such answer' });
  return { ctl, sent, readHolds, item, pick, says, post, answer };
}

async function main() {
  shop = await business('m', 'Bank Held ' + RUN);
  own = { identity_id: shop.id, bridge_id: shop.bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: shop.name };
  await withEntity(shop.id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, shop.id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }, shop.id));
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/books', require(path.join(API, 'routes', 'books-tax-invoice.js')));
  app.use('/api/books-grants', require(path.join(API, 'routes', 'books-grants.js')));
  app.use('/api/marks', require(path.join(API, 'routes', 'marks.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    await call('POST', '/api/books/enable', {});
    const accounts = (await call('GET', '/api/books/accounts')).body;
    const list = accounts.accounts || accounts.rows || accounts || [];
    BANK_CODE = (list.find((a) => a.role === 'bank') || {}).code;
    firm = await business('aud', 'Audit Firm ' + RUN);
    const edge = await net.requestConnect({ parentId: firm.node.id, childId: shop.node.id }, firm.node);
    await net.approve({ edgeId: edge.id }, shop.node);
    const grant = await call('POST', '/api/books-grants', { grantee: firm.id, purpose: 'audit of the books', consent: true });
    const { rows: [person] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, parent_entity_id, country, currency_code, user_id, access_level, whole_entity, can_see_costs, hat) VALUES ($1, $2, 'actor', $3, 'AU', 'AUD', $4, 'commenter', true, true, 'act') RETURNING identity_id, display_name", [firm.bridgeId + 'u', 'Auditor ' + RUN, firm.id, (firm.bridgeId + 'u').toLowerCase()]);
    auditor = { identity_id: person.identity_id, identity_type: 'actor', parent_entity_id: firm.id, bridge_id: firm.bridgeId, display_name: person.display_name, access_level: 'commenter', whole_entity: true, can_see_costs: true };
    ok('0 the auditor holds a grant on the shop', grant.status === 201, grant);

    console.log('\nH1 · H6 · H7 — a line of the held bill\'s amount');
    { const p = await setup(['B']); await mark(p, 'B', 'on_hold'); const before = await figures();
      const s = await page([{ p, amount: 20570 }]); await s.readHolds();
      ok('H1 the line waits (held_bill), it is not ready', s.says(0).needs === 'held_bill', s.says(0));
      await s.post();
      const m1 = await moved(before);
      ok('H1 the press sends nothing: B stays 20570, 1B +0, bank +0', s.sent.length === 0 && (await openOf(p)) === 'B 20570' && m1.gst === 0 && m1.bank === 0, [s.sent.length, await openOf(p), m1]);
      const said = s.answer(0); await s.post();
      const m2 = await moved(before);
      ok('H6 matched by hand, then posted: B 0, 1B +1870, bank -20570', said.ok && (await openOf(p)) === 'B 0' && m2.gst === 1870 && m2.bank === -20570, [said, await openOf(p), m2]);
      const entry = s.sent[0] && s.sent[0].r.body.posted && s.sent[0].r.body.posted.entry_id;
      const back = entry ? await call('POST', '/api/books/entries/' + entry + '/reverse', { reason: 'undone' }) : { status: 0 };
      const m3 = await moved(before);
      ok('H7 taken back: B 20570 again, 1B +0, bank +0', back.status === 200 && (await openOf(p)) === 'B 20570' && m3.gst === 0 && m3.bank === 0, [back.status, await openOf(p), m3]);
      const again = await page([{ p, amount: 20570 }]); await again.readHolds();
      ok('H7 read again, the line asks again', again.says(0).needs === 'held_bill', again.says(0)); }

    console.log('\nH2 — two bills of the same amount, one held');
    { const p = await setup(['B', 'C']); await mark(p, 'B', 'on_hold'); const before = await figures();
      const s = await page([{ p, amount: 20570 }]); await s.readHolds();
      s.pick(0, p, 'B');
      ok('H2 the held one picked: the line waits', s.says(0).needs === 'held_bill', s.says(0));
      s.pick(0, p, 'C');
      ok('H2 the free one picked: the line is ready', s.says(0).needs === null, s.says(0));
      await s.post();
      const m = await moved(before);
      ok('H2 posted on the free one: B 20570, C 0, 1B +1870', (await openOf(p)) === 'B 20570 · C 0' && m.gst === 1870 && m.bank === -20570, [await openOf(p), m]); }

    console.log('\nH3 — the hold lifted');
    { const p = await setup(['B']); await mark(p, 'B', 'on_hold'); await mark(p, 'B', 'removed'); const before = await figures();
      const s = await page([{ p, amount: 20570 }]); await s.readHolds();
      ok('H3 lifted before the statement is read: ready', s.says(0).needs === null, s.says(0));
      await s.post();
      const m = await moved(before);
      ok('H3 posted: B 0, 1B +1870', (await openOf(p)) === 'B 0' && m.gst === 1870, [await openOf(p), m]); }

    console.log('\nH4 — part of the held bill');
    { const p = await setup(['B']); await mark(p, 'B', 'on_hold'); const before = await figures();
      const s = await page([{ p, amount: 10000 }]); await s.readHolds();
      s.pick(0, p, 'B');
      ok('H4 a part of it picked: the line waits', s.says(0).needs === 'held_bill', s.says(0));
      const said = s.answer(0); await s.post();
      const m = await moved(before);
      ok('H4 matched and posted: B 10570, 1B +909, bank -10000', said.ok && (await openOf(p)) === 'B 10570' && m.gst === 909 && m.bank === -10000, [said, await openOf(p), m]); }

    console.log('\nH5 — one press over a held and a free bill');
    { const p = await setup(['B', 'C']); await mark(p, 'B', 'on_hold');
      const api = async (key, o) => (await call('POST', '/api/books/payments/preview', o.body)).body;
      const body = { party_id: p.id, direction: 'out', allocations: [{ against_ref: p.refs.B, amount_minor: 20570 }, { against_ref: p.refs.C, amount_minor: 20570 }] };
      const stop = Spread ? await Spread.stopHeld(api, { currency: 'AUD' }, body) : null;
      ok('H5 stopped, and only the held one is named', !!stop && stop.needs === 'held_bill' && stop.held.map((h) => h.against_ref).join() === p.refs.B, stop);
      const go = Spread ? await Spread.stopHeld(api, { currency: 'AUD', heldOk: [p.refs.B] }, body) : 'no mend';
      ok('H5 agreed: not stopped', go === null, go); }

    console.log('\nH8 — held after the statement was read');
    { const p = await setup(['B']); const before = await figures();
      const s = await page([{ p, amount: 20570 }]); await s.readHolds();
      ok('H8 ready while nothing is held', s.says(0).needs === null, s.says(0));
      await mark(p, 'B', 'on_hold');
      await s.post();
      const m = await moved(before);
      ok('H8 the press is stopped with the question, nothing posted', s.sent.length === 0 && (s.says(0).result || {}).needs === 'held_bill' && m.gst === 0 && m.bank === 0, [s.sent.length, s.says(0), m]);
      const said = s.answer(0); await s.post();
      ok('H8 matched, then posted: B 0', said.ok && (await openOf(p)) === 'B 0', [said, await openOf(p)]); }

    console.log('\nH9 — Post all with one held and one free');
    { const p = await setup(['B']), q = await setup(['B']); await mark(p, 'B', 'on_hold'); const before = await figures();
      const s = await page([{ p, amount: 20570 }, { p: q, amount: 20570 }]); await s.readHolds();
      await s.post();
      const m = await moved(before);
      ok('H9 the free line posts, the held one stays: held B 20570, free B 0, bank -20570', (await openOf(p)) === 'B 20570' && (await openOf(q)) === 'B 0' && m.bank === -20570 && m.gst === 1870, [await openOf(p), await openOf(q), m, s.says(0), s.says(1)]); }
  } finally {
    server.close();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail || !pass ? 1 : 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
