'use strict';
/**
 * SPD-67 · the lines a tax return is made from are the same rows after the reads changed. A REAL Postgres as cb_app (RLS on), through the real doors: an India shop (regular) types purchases, takes one back,
 * types one late and moves one, then the three reads of the books' lines are compared with the database's own plain answer and GSTR-3B is read. Throwaway database only.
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
  if (old) {
    for (const key of ['ledgerLines', 'entryLines', 'entryPage', 'entryLinesOfEvents']) store[key] = old[key];
    const before = await returns();
    const boxes = (list) => JSON.stringify(list.map((r) => [r.status, r.body.sup_details, r.body.itc_elg, r.body.inter_sup, r.body.inward_sup, r.body._cb && r.body._cb.payment]));
    await check('GSTR-3B October to December: the same boxes from the old reads and the new', () => assert.strictEqual(boxes(now), boxes(before)));
  }
  server.close();
  await owner.end();
  console.log(failed ? failed + ' failed' : 'all passed');
  process.exit(failed ? 1 : 0);
}
main().catch((failure) => { console.error(failure); process.exit(1); });
