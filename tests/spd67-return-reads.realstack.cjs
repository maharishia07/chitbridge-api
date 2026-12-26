'use strict';
/**
 * SPD-67 · the lines a tax return is made from are the same rows after the reads changed. A REAL Postgres as cb_app (RLS on), through the real doors: an India shop (regular) types purchases, takes one back,
 * types one late and moves one, then the three reads of the books' lines are compared with the database's own plain answer and GSTR-3B is read; an Australian cash shop does the same for its BAS. Throwaway database only.
 * HAND-COMPUTED, 18% included, supplier of another state (IGST):  A 1,180.00 on 12 Oct, reversed 15 Nov (IGST 180) · B 590.00 dated 5 Oct, typed last (90) · C 236.00 on 20 Oct, taken back the same day and
 *   typed again on 3 Nov (36).  4 net IGST: October 180 + 90 = 270.00 · November 36 - 180 = -144.00.
 * With SPD67_OLD=<a module with the reads as they were> the old and the new reads are compared row for row and the return box for box (a one-off proof; the old module is never committed).
 * CARD      14-accounting/gst-returns
 */
const url = process.env.DATABASE_URL || '', ownerUrl = process.env.CB_OWNER_DB_URL || '';
const at = /^postgres(?:ql)?:\/\/([^:@/]+):[^@]*@([^:/]+)/.exec(url);
if (!at || at[1] !== 'cb_app' || !/^(localhost|127\.0\.0\.1|db|sit-[a-z]+(\.[a-z0-9.-]+)?)$/.test(at[2]) || !ownerUrl) { console.error('REFUSED: throwaway database only'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'spd67_secret_at_least_32_characters_padding';
const path = require('path'), crypto = require('crypto'), express = require('express'), assert = require('node:assert');
const { Client } = require('pg');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = async (req, res, next) => { if (!req.identity) req.identity = JSON.parse(String(req.headers['x-test-as'])); return next(); };
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
fakeAuth.requireScope = () => (req, res, next) => next(); /* routes/tax.js asks for it when it loads */
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));
const store = require(path.join(API, 'lib', 'books-store.js'));
const old = process.env.SPD67_OLD ? require(process.env.SPD67_OLD) : null;
const RUN = 'rr' + (Date.now() % 1e10).toString(36);

/** a GSTIN: state + PAN-shaped 10 + 1Z + the standard mod-36 check character */
function gstin(state, pan) {
  const set = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', body = state + pan + '1Z';
  const sum = body.split('').reduce((total, ch, i) => { const v = set.indexOf(ch) * (i % 2 ? 2 : 1); return total + Math.floor(v / 36) + (v % 36); }, 0);
  return body + set[(36 - (sum % 36)) % 36];
}
/* the database's own plain answer: every line of every entry, with the first entry that points back at it */
const TRUTH = `SELECT h.entry_id, l.line_no, l.dr_minor, l.cr_minor, l.party_id,
    (SELECT x.entry_no FROM journal_entry x WHERE x.entity_id = h.entity_id AND x.reverses_entry_id = h.entry_id ORDER BY x.created_at LIMIT 1) AS reversed_by
  FROM journal_entry h JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = h.entity_id
 WHERE h.entity_id = $1 ORDER BY h.posting_date, h.entry_no, l.line_no`;
const said = (rows, withName) => JSON.stringify(rows.map((r) => [r.entry_id, r.line_no, String(r.dr_minor), String(r.cr_minor), withName ? r.reversed_by || null : Boolean(r.reversed_by || r.reversed_by_id)]));

let failed = 0;
const check = async (name, run) => { try { await run(); console.log('  ok    ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + ' :: ' + String(error.message).split('\n')[0].slice(0, 300)); } };

async function main() {
  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  const bridgeId = 'CB' + RUN;
  const { rows: [identity] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, 'Returns', 'entity', 'IN', 'INR', $2) RETURNING identity_id, display_name", [bridgeId, bridgeId.toLowerCase()]);
  const id = identity.identity_id;
  await net.nodeOf(id, { ensure: true });
  const app = express();
  app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  app.use('/api/tax', require(path.join(API, 'routes', 'tax.js')));
  app.use('/api/attachments', require(path.join(API, 'routes', 'attachments.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const seat = { identity_id: id, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: identity.display_name };
  const call = async (method, route, body) => {
    const res = await fetch(base + route, { method, headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(seat), 'idempotency-key': 'rr-' + crypto.randomUUID() }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  await withEntity(id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, id, { country: 'IN', particulars: { period: 'monthly' }, currency: 'INR', fy_start_month: 4, timezone: 'Asia/Kolkata', tax: { registered: true, number: gstin('29', 'AABCH4400A'), scheme: 'regular' }, source: { tax: 'typed' } }, id));
  assert.strictEqual((await call('POST', '/api/books/enable', {})).status, 200, 'books on');
  const buy = async (ref, date, amount) => {
    const out = await call('POST', '/api/books/events', { kind: 'expense', class: 'rent', date, amount_minor: amount, tax_rate: '18', supplier_gstin: gstin('27', 'AAPFU0939F'), supplier_name: 'Metro Trade Supplies', paid_from: 'bank', narration: 'case ' + ref, client_ref: 'rr:' + RUN + ':' + ref });
    assert.ok(out.status === 200 && out.body.entry_id, ref + ' not posted: ' + JSON.stringify(out).slice(0, 200));
    return out.body.entry_id;
  };
  const takeBack = async (entry, date) => { const out = await call('POST', '/api/books/entries/' + entry + '/reverse', { reason: 'case', date }); assert.strictEqual(out.status, 200, 'not reversed: ' + JSON.stringify(out.body).slice(0, 200)); };
  const a = await buy('a', '2026-10-12', 118000);
  const c = await buy('c', '2026-10-20', 23600);
  await takeBack(c, '2026-10-20');
  await buy('c-moved', '2026-11-03', 23600);
  await takeBack(a, '2026-11-15');
  await buy('b-late', '2026-10-05', 59000);

  const range = ['2026-04-01', '2027-03-31'];
  const events = (await owner.query('SELECT DISTINCT event_type FROM journal_entry WHERE entity_id = $1', [id])).rows.map((r) => r.event_type);
  const bank = (await owner.query("SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = 'bank' LIMIT 1", [id])).rows[0].account_id;
  const reads = [['ledgerLines', (S, h) => S.ledgerLines(h, id, ...range, null), false], ['entryLines', (S, h) => S.entryLines(h, id, ...range, null, null), false],
    ['entryLinesOfEvents', (S, h) => S.entryLinesOfEvents(h, id, ...range, events), false], ['entryLines of the bank account', (S, h) => S.entryLines(h, id, ...range, bank, null), true]];
  const truth = (await owner.query(TRUTH, [id])).rows;
  for (const [name, read, partOnly] of reads) {
    const rows = await withEntity(id, (h) => read(store, h));
    if (!partOnly) await check(name + ': every line, in order, with what was reversed (' + rows.length + ' rows)', () => assert.strictEqual(said(rows, false), said(truth, false)));
    if (old) {
      const before = await withEntity(id, (h) => read(old, h));
      await check(name + ': the old read and the new read answer the same rows (' + before.length + ')', () => { assert.ok(before.length > 0); assert.strictEqual(JSON.stringify(rows), JSON.stringify(before)); });
    }
  }
  const returns = async () => Promise.all(['2026-10', '2026-11', '2026-12'].map((month) => call('GET', '/api/tax/gstr?month=' + month + '&form=gstr3b')));
  const now = await returns();
  await check('GSTR-3B, 4 net IGST: October 270.00, November -144.00', () => assert.deepStrictEqual([now[0].body.itc_elg.itc_net.iamt, now[1].body.itc_elg.itc_net.iamt], [270, -144]));
  const fresh = { ledgerLines: store.ledgerLines, entryLines: store.entryLines, entryPage: store.entryPage, entryLinesOfEvents: store.entryLinesOfEvents };
  if (old) {
    for (const key of Object.keys(fresh)) store[key] = old[key];
    const before = await returns();
    const boxes = (list) => JSON.stringify(list.map((r) => [r.status, r.body.sup_details, r.body.itc_elg, r.body.inter_sup, r.body.inward_sup, r.body._cb && r.body._cb.payment]));
    await check('GSTR-3B October to December: the same boxes from the old reads and the new', () => assert.strictEqual(boxes(now), boxes(before)));
  }
  if (old) for (const key of Object.keys(fresh)) store[key] = fresh[key];

  /* AUSTRALIA, cash basis: the only return that reads the lines by kind of entry ("tax waiting for a tax invoice", lib/books-credit-waits.js). Over A$82.50 with no invoice the GST waits:
   *   D1 330.00 on 12 Oct (30.00) no invoice · D2 220.00 on 14 Oct (20.00) invoice attached later · D3 110.00 on 16 Oct (10.00) reversed 10 Nov · D4 440.00 dated 28 Sep (40.00), typed last, no invoice.
   *   At 30 November D1 and D4 wait: 70.00 in 2. */
  const { rows: [au] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, 'Returns AU', 'entity', 'AU', 'AUD', $2) RETURNING identity_id, display_name", [bridgeId + 'a', bridgeId.toLowerCase() + 'a']);
  await net.nodeOf(au.identity_id, { ensure: true });
  Object.assign(seat, { identity_id: au.identity_id, bridge_id: bridgeId + 'a', display_name: au.display_name });
  const abn = '12345679016';
  await withEntity(au.identity_id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, au.identity_id, { country: 'AU', particulars: { basis: 'cash', period: 'monthly' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: abn, scheme: 'regular' }, source: { tax: 'typed' } }, au.identity_id));
  assert.strictEqual((await call('POST', '/api/books/enable', {})).status, 200, 'books on (AU)');
  const typed = async (tag, date, price) => {
    const out = await call('POST', '/api/books/events', { kind: 'expense', class: 'sundry_expense', date, paid_from: 'bank', client_ref: 'rr:' + RUN + ':' + tag, narration: 'case ' + tag, bill: { supplier_gstin: '98765432122', my_gstin: abn, price_includes_tax: false, lines: [{ name: 'Purchase ' + tag, qty: 1, unit_price: price, gst_rate: 10 }] } });
    assert.ok(out.status === 200 && out.body.entry_id, tag + ' not posted: ' + JSON.stringify(out).slice(0, 200));
    return out.body.entry_id;
  };
  await typed('d1', '2026-10-12', 300);
  const d2 = await typed('d2', '2026-10-14', 200);
  const d3 = await typed('d3', '2026-10-16', 100);
  await takeBack(d3, '2026-11-10');
  await typed('d4', '2026-09-28', 400);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
  const sent = await call('POST', '/api/attachments', { entry_id: d2, name: 'tax-invoice.png', mime: 'image/png', data_base64: png.toString('base64') });
  await check('AU: the tax invoice of D2 is attached', () => assert.ok(sent.status < 300, JSON.stringify(sent).slice(0, 200)));
  const listed = await call('GET', '/api/books/returns?frequency=monthly&on=2026-10-15');
  const periods = ['2026-09-15', '2026-10-15', '2026-11-15'].map((day) => ((listed.body && listed.body.periods) || []).find((p) => p.start <= day && day <= p.end));
  await check('AU: the monthly periods are listed', () => assert.ok(periods.every(Boolean), JSON.stringify(listed).slice(0, 200)));
  let asked = 0;
  const counted = store.entryLinesOfEvents;
  store.entryLinesOfEvents = (...args) => { asked++; return counted(...args); };
  const bas = async () => { const out = []; for (const p of periods.filter(Boolean)) out.push(await call('GET', '/api/books/returns?frequency=monthly&period=' + encodeURIComponent(p.period))); return out; };
  const auNow = await bas();
  store.entryLinesOfEvents = counted;
  const waiting = (auNow[2] && auNow[2].body.credit_waiting) || {};
  await check('AU BAS November: 70.00 waits for a tax invoice in 2 entries, read through entryLinesOfEvents (' + asked + ' reads)', () => { assert.deepStrictEqual([waiting.tax_minor, waiting.count], [7000, 2], JSON.stringify(auNow.map((r) => [r.status, r.body.credit_waiting && [r.body.credit_waiting.tax_minor, r.body.credit_waiting.count]]))); assert.ok(asked > 0, 'the read was not used'); });
  const auEvents = (await owner.query('SELECT DISTINCT event_type FROM journal_entry WHERE entity_id = $1', [au.identity_id])).rows.map((r) => r.event_type);
  const ofEvents = (S) => withEntity(au.identity_id, (h) => S.entryLinesOfEvents(h, au.identity_id, ...range, auEvents));
  const auRows = await ofEvents(store), auTruth = (await owner.query(TRUTH, [au.identity_id])).rows;
  await check('AU entryLinesOfEvents: every line, in order, with what was reversed (' + auRows.length + ' rows)', () => assert.strictEqual(said(auRows, false), said(auTruth, false)));
  if (old) {
    const before = await ofEvents(old);
    await check('AU entryLinesOfEvents: the old read and the new read answer the same rows (' + before.length + ')', () => { assert.ok(before.length > 0); assert.strictEqual(JSON.stringify(auRows), JSON.stringify(before)); });
    for (const key of Object.keys(fresh)) store[key] = old[key];
    const auBefore = await bas();
    const boxes = (list) => JSON.stringify(list.map((r) => [r.status, r.body.boxes, r.body.credit_waiting, r.body.payable_minor, r.body.refund_minor, r.body.notes]));
    await check('AU BAS September to November: the same boxes and the same waiting lines from the old reads and the new', () => assert.strictEqual(boxes(auNow), boxes(auBefore)));
    for (const key of Object.keys(fresh)) store[key] = fresh[key];
  }
  server.close();
  await owner.end();
  console.log(failed ? failed + ' failed' : 'all passed');
  process.exit(failed ? 1 : 0);
}
main().catch((failure) => { console.error(failure); process.exit(1); });
