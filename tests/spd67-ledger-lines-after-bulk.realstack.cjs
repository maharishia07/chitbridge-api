'use strict';
/**
 * SPD-67: right after a large add the database's counts are old (it was last counted when the shop was small), and the ledger-lines question joined the account before the line: it threw away
 * millions of joined rows and the trial balance ran past the 15 s limit. Real Postgres as cb_app (RLS on), throwaway database only.
 *  - the counts are taken while OTHER shops have lines and this shop has none, then held (autovacuum off); this new shop takes 2,000 lines, then 11,000: every books screen read answers 200 inside its limit;
 *  - ledgerLines answers exactly what the old statement answered, row for row;
 *  - the plan's thrown-away rows are printed.
 * Fails on the statement with `JOIN ledger_account`.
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
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const { shopToday } = require('./lib/shop-day.cjs');
const books = require(path.join(API, 'lib', 'books.js'));
const store = require(path.join(API, 'lib', 'books-store.js'));
const { postEventsBatch } = require(path.join(API, 'lib', 'books-events-batch.js'));
const RUN = 'sp' + (Date.now() % 1e10).toString(36);
const day = shopToday();
let made = 0;
const eventsOf = (n) => Array.from({ length: n }, () => { made++; return { kind: 'expense', class: 'rent', paid_from: 'bank', date: day, amount_minor: 1100, client_ref: 'bank:' + RUN + ':' + made }; });
/* the statement as it was before SPD-67, kept here only to compare answers */
const OLD = `SELECT h.entry_id, h.entry_no, h.posting_date, h.fiscal_year, h.period, h.is_opening, h.source_ref, h.narration,
  h.source_chit_id, h.event_type, h.reverses_entry_id, l.line_no, a.code, l.party_id, l.dr_minor, l.cr_minor, l.currency, rv.entry_no AS reversed_by, rv.narration AS reversed_narration
  FROM (SELECT h.* FROM journal_entry h WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date OFFSET 0) h
  JOIN journal_line l ON l.entry_id = h.entry_id AND l.entity_id = $1 JOIN ledger_account a ON a.account_id = l.account_id
  LEFT JOIN (SELECT DISTINCT ON (x.reverses_entry_id) x.reverses_entry_id, x.entry_no, x.entry_id, x.narration FROM journal_entry x
    WHERE x.entity_id = $1 AND x.reverses_entry_id IS NOT NULL ORDER BY x.reverses_entry_id, x.created_at) rv ON rv.reverses_entry_id = h.entry_id
  WHERE ($4::uuid IS NULL OR l.party_id = $4) ORDER BY h.posting_date, h.entry_no, l.line_no`;

let failed = 0;
const check = async (name, run) => { try { await run(); console.log('  ok    ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + ' :: ' + String(error.message).split('\n')[0]); } };

async function main() {
  const owner = new Client({ connectionString: ownerUrl });
  await owner.connect();
  for (const t of ['journal_entry', 'journal_line', 'ledger_account', 'account_balance']) await owner.query('ALTER TABLE ' + t + ' SET (autovacuum_enabled = false)');
  const bridgeId = 'CB' + RUN;
  const { rows: [who] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, 'Plan', 'entity', 'AU', 'AUD', $2) RETURNING identity_id, display_name", [bridgeId, bridgeId]);
  const entity = who.identity_id;
  const setUp = (id) => withEntity(id, (h) => require(path.join(API, 'lib', 'country-setup.js')).save(h, id, { country: 'AU', particulars: { period: 'quarterly', basis: 'cash' }, tax: { registered: false }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney' }));
  let seat = { identity_id: entity, bridge_id: bridgeId, identity_type: 'entity', parent_entity_id: null, display_name: who.display_name };
  const app = express();
  app.use(express.json({ limit: '8mb' }));
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (method, route) => {
    const t0 = Date.now();
    const res = await fetch(base + '/api/books' + route, { method, headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(seat), 'idempotency-key': 'sp-' + crypto.randomUUID() }, body: method === 'POST' ? '{}' : undefined });
    const text = await res.text();
    return { status: res.status, text, ms: Date.now() - t0 };
  };
  const enable = async (id) => {
    await setUp(id);
    assert.ok((await call('POST', '/enable')).status < 300, 'books enabled');
    const setting = await withEntity(id, (h) => books.settingOf(h, id));
    let lines = 0;
    return async (target) => { for (; lines < target; lines += 50) await postEventsBatch({ entity: id, books: setting, by: id, request_id: null, isHeld: async () => false, said: (e) => ({ status: e.status, code: e.code, detail: e.message }) }, eventsOf(50)); };
  };
  const mine = seat;
  for (let i = 1; i <= 4; i++) { /* the shops already on the server */
    const { rows: [other] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, 'Other', 'entity', 'AU', 'AUD', $2) RETURNING identity_id", [bridgeId + i, bridgeId + i]);
    seat = { identity_id: other.identity_id, bridge_id: bridgeId + i, identity_type: 'entity', parent_entity_id: null, display_name: 'Other' };
    await (await enable(other.identity_id))(1000);
  }
  for (const t of ['journal_entry', 'journal_line', 'ledger_account', 'account_balance']) await owner.query('ANALYZE ' + t);
  seat = mine;
  const newShop = async (id, shopSeat) => {
    seat = shopSeat;
    const add = await enable(id);
    const bank = (await owner.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND role = 'bank' ORDER BY code LIMIT 1", [id])).rows[0].code;
    return { id, seat: shopSeat, add, bank };
  };
  const another = async (tag) => {
    const { rows: [row] } = await query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, 'Plan', 'entity', 'AU', 'AUD', $2) RETURNING identity_id", [bridgeId + tag, bridgeId + tag]);
    return newShop(row.identity_id, { identity_id: row.identity_id, bridge_id: bridgeId + tag, identity_type: 'entity', parent_entity_id: null, display_name: 'Plan' });
  };
  const count = async () => { for (const t of ['journal_entry', 'journal_line', 'ledger_account', 'account_balance']) await owner.query('ANALYZE ' + t); };
  const screens = async (shop, label) => {
    seat = shop.seat;
    for (const path_ of ['/trial-balance', '/bs', '/pl', '/daybook', '/ledger/' + shop.bank, '/overview', '/cashflow', '/todo', '/attention', '/dues', '/risk', '/returns']) {
      const answer = await call('GET', path_);
      const name = label + ' ' + path_.replace(shop.bank, ':bank');
      console.log('MEASURE ' + name + ': ' + answer.status + ' in ' + answer.ms + ' ms' + (answer.status >= 300 ? ' ' + answer.text.slice(0, 80) : ''));
      await check(name + ' answers inside 2000 ms', () => { assert.ok(answer.status < 500, 'status ' + answer.status); assert.ok(answer.ms < 2000, answer.ms + ' ms'); });
    }
  };
  const reversed = await newShop(entity, mine);
  await reversed.add(2000);
  await screens(reversed, '2,000 lines, not counted:');
  const ids = (await owner.query('SELECT entry_id FROM journal_entry WHERE entity_id = $1 ORDER BY entry_no', [entity])).rows.map((r) => r.entry_id);
  const reverse = (id) => withEntity(entity, (h) => books.reverseEntry(h, entity, id, { reason: 'case', by: entity }));
  for (const id of ids) await reverse(id);
  await reverse(ids[0]).catch((e) => console.log('MEASURE a second reversal refused: ' + String(e.message).slice(0, 80)));
  await screens(reversed, '2,000 lines and their 2,000 reversals, not counted:');
  const big = await another('b');
  await big.add(11000);
  await screens(big, '11,000 lines, not counted:');
  const small = await another('c');
  await small.add(2000);
  await count();
  await screens(small, '2,000 lines, counted:');
  await screens(reversed, '2,000 lines and their 2,000 reversals, counted:');
  await screens(big, '11,000 lines, counted:');

  let sql = '', args = [];
  const rows = await withEntity(entity, (h) => store.ledgerLines({ query: (text, values) => { sql = text; args = values; return h.query(text, values); } }, entity, '2000-01-01', '2099-01-01', null));
  await check('ledgerLines answers row for row what the old statement answered, the first reversal kept (' + rows.length + ' rows)', async () => {
    const before = (await withEntity(entity, (h) => h.query(OLD, args))).rows;
    assert.strictEqual(before.length, rows.length);
    assert.strictEqual(JSON.stringify(rows), JSON.stringify(before));
  });
  const plan = (await withEntity(entity, (h) => h.query('EXPLAIN (ANALYZE, BUFFERS) ' + sql, args))).rows.map((r) => r['QUERY PLAN']);
  for (const line of plan.filter((l) => /Rows Removed by Join Filter|Execution Time/.test(l))) console.log('MEASURE plan: ' + line.trim());

  server.close();
  await owner.end();
  console.log(failed ? failed + ' failed' : 'all passed');
  process.exit(failed ? 1 : 0);
}
main().catch((failure) => { console.error(failure); process.exit(1); });
