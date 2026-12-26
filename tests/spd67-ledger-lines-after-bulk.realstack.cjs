'use strict';
/**
 * SPD-67: a new shop's large add, before the database has counted it: it is believed to hold one row, and a join made from the shop's side is then walked row by row (books screens ran past the 15 s limit).
 * Real Postgres as cb_app (RLS on), throwaway database only. The counts are taken while OTHER shops have lines and this shop has none, then held; this shop takes 2,000 entries (200 are reversed after).
 *  - the unpaged ledger and day-book statements THROW AWAY few rows in their joins (a walk of lines x entries throws away millions). Rows are counted, never seconds, so CI cannot be flaky;
 *  - ledgerLines answers exactly what the old statement answered, row for row.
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
    const res = await fetch(base + '/api/books' + route, { method, headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(seat), 'idempotency-key': 'sp-' + crypto.randomUUID() }, body: method === 'POST' ? '{}' : undefined });
    await res.text();
    return { status: res.status };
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
  const reversed = await newShop(entity, mine);
  await reversed.add(2000);
  const ids = (await owner.query('SELECT entry_id FROM journal_entry WHERE entity_id = $1 ORDER BY entry_no', [entity])).rows.map((r) => r.entry_id);
  const reverse = (id) => withEntity(entity, (h) => books.reverseEntry(h, entity, id, { reason: 'case', by: entity }));

  /* rows the joins threw away, over the whole plan (per loop x loops). The ledger-account filter throws away a few dozen per line; a walk of the lines against the entries, the number of entries per line. */
  const thrownBy = (node) => (node['Rows Removed by Join Filter'] || 0) * node['Actual Loops'] + (node.Plans || []).reduce((sum, child) => sum + thrownBy(child), 0);
  const [{ n: lines }] = (await owner.query('SELECT count(*)::int AS n FROM journal_line WHERE entity_id = $1', [entity])).rows;
  const bankAccount = (await owner.query("SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = 'bank' LIMIT 1", [entity])).rows[0].account_id;
  const asked = [['the ledger lines of the range', (h) => store.ledgerLines(h, entity, '2000-01-01', '2099-01-01', null)], ['the day book of the range', (h) => store.entryLines(h, entity, '2000-01-01', '2099-01-01', null, null)],
    ['the bank account of the range', (h) => store.entryLines(h, entity, '2000-01-01', '2099-01-01', bankAccount, null)]];
  for (const [name, read] of asked) {
    await check('not counted, ' + name + ': the joins throw away under 100 rows a line (' + lines + ' lines)', async () => {
      let text = '', values = [];
      await withEntity(entity, (h) => read({ query: (q, v) => { if (/FROM ln l JOIN/.test(q)) { text = q; values = v; } return h.query(q, v); } }));
      assert.ok(text, 'the statement was seen');
      const thrown = thrownBy((await withEntity(entity, (h) => h.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + text, values))).rows[0]['QUERY PLAN'][0].Plan);
      console.log('MEASURE ' + name + ': ' + thrown + ' rows thrown away by joins');
      assert.ok(thrown < 100 * lines, thrown + ' rows thrown away');
    });
  }

  /* reversals come after the check above: with thousands of them on an uncounted shop the planner may take the shop-wide index for the two lookups (measured: a limit of the time before the count, not held here) */
  for (const id of ids.slice(0, 200)) await reverse(id);
  await reverse(ids[0]).catch((e) => console.log('MEASURE a second reversal refused: ' + String(e.message).slice(0, 80)));

  /* the old statement cannot finish on the uncounted shop (that was the fault): count first, the rows do not depend on it */
  for (const t of ['journal_entry', 'journal_line', 'ledger_account', 'account_balance']) await owner.query('ANALYZE ' + t);
  let sql = '', args = [];
  const rows = await withEntity(entity, (h) => store.ledgerLines({ query: (text, values) => { sql = text; args = values; return h.query(text, values); } }, entity, '2000-01-01', '2099-01-01', null));
  await check('ledgerLines answers row for row what the old statement answered, the first reversal kept (' + rows.length + ' rows)', async () => {
    const before = (await withEntity(entity, (h) => h.query(OLD, args))).rows;
    assert.strictEqual(before.length, rows.length);
    assert.strictEqual(JSON.stringify(rows), JSON.stringify(before));
  });

  for (const t of ['journal_entry', 'journal_line', 'ledger_account', 'account_balance']) await owner.query('ALTER TABLE ' + t + ' RESET (autovacuum_enabled)'); /* CI shares this database with the next step */
  server.close();
  await owner.end();
  console.log(failed ? failed + ' failed' : 'all passed');
  process.exit(failed ? 1 : 0);
}
main().catch((failure) => { console.error(failure); process.exit(1); });
