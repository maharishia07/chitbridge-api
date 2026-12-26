'use strict';
/**
 * tests/books-page-after-bulk.realstack.cjs - a books page read RIGHT AFTER A BULK ADD, ON REAL POSTGRES, the api running as cb_app, RLS on.
 * THE FAULT (26 Dec 2026): the planner's figures still said the new shop had about one entry, and lib/books-store-page pageSql's "entry_id IN (SELECT ... LIMIT n)" ran that sub-select once for every row:
 * 450 entries took 6 s, more went past the 15 s statement limit and the bank ledger answered 500. The ids are now read once ("= ANY(ARRAY(SELECT ...))").
 *   PB-1  figures made for the other shops only, autovacuum held off, then SIZE entries added in one transaction and NOT analysed: the ledger page, its next page and the Day book page each answer within BUDGET_MS
 *   PB-2  the same rows in the same order as the old statement, for: limit, after=, newest first, newest first after=, one party, a date range, the opening period left out, page 2, and no rows at all
 * Rows: one sale posted through the books' own door, then copied by the database's owner (dates spread over 40 days, every 5th with a party, the first 3 in period 0). The copies are for reading only.
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-page-after-bulk.realstack.cjs
 *   MEASURE=1  also prints the milliseconds of the old and the new statement at 450, 2,000 and 10,000 entries (not part of CI).
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, ok, j, kase, expect, finish } = H;
const { RUN, newShop, sale, same } = require('./lib/books-realdb.cjs');
const Store = require('../lib/books-store');
const { withEntity } = require('../db');

const SIZE = Number(process.env.BULK || 2000), BUDGET_MS = 4000;
const DAY = '2026-11-30', FROM = '2026-10-01', TO = '2026-11-30';
const TABLES = ['journal_entry', 'journal_line'];

/** an IN list whose sub-select is cut to a page by a parameter (a fixed "LIMIT 1" is not a page) */
const PAGED_IN = /\bIN \(\s*SELECT\b(?:(?!\bIN \()[^`]){0,600}?\bLIMIT \$\$?\{?/;
/** the statement as it was: the same text with the page's ids as an IN list */
const asItWas = (sql) => sql.replace('h.entry_id = ANY(ARRAY(SELECT p.entry_id', 'h.entry_id IN (SELECT p.entry_id').replace(/(LIMIT \$\d+)\)\)/, '$1)');

/** the same statement with the joined lines limited to the page's ids as well */
const byLines = (sql) => { const ids = /h\.entry_id = ANY\((ARRAY\(SELECT p\.entry_id[\s\S]*?LIMIT \$\d+\))\)/.exec(sql); return ids ? sql.replace(ids[0], ids[0] + ' AND l.entry_id = ANY(' + ids[1] + ')') : sql; };

/** `count` copies of the shop's one entry, in one transaction, by the database's owner */
async function copies(pg, entity, from, count) {
  await pg.query('BEGIN');
  await pg.query(`CREATE TEMP TABLE bulk_ids ON COMMIT DROP AS SELECT n, gen_random_uuid() AS id FROM generate_series($1::int, $2::int) n`, [from + 1, from + count]);
  await pg.query(
    `INSERT INTO journal_entry SELECT (jsonb_populate_record(NULL::journal_entry, to_jsonb(h) || jsonb_build_object('entry_id', b.id, 'entry_no', 'CL/' || lpad(b.n::text, 6, '0'),
        'posting_date', (DATE '${DAY}' - (b.n % 40))::text, 'period', CASE WHEN b.n <= 3 THEN 0 ELSE h.period END, 'source_ref', 'copy:' || b.id, 'source_chit_id', NULL))).*
       FROM (SELECT * FROM journal_entry WHERE entity_id = $1 ORDER BY created_at LIMIT 1) h CROSS JOIN bulk_ids b`,
    [entity]
  );
  await pg.query(
    `INSERT INTO journal_line SELECT (jsonb_populate_record(NULL::journal_line, to_jsonb(l) || jsonb_build_object('entry_id', b.id, 'party_id', CASE WHEN b.n % 5 = 0 THEN $1::uuid ELSE NULL END)
        || CASE WHEN to_jsonb(l) ? 'line_id' THEN jsonb_build_object('line_id', gen_random_uuid()) ELSE '{}'::jsonb END)).*
       FROM journal_line l JOIN (SELECT entry_id FROM journal_entry WHERE entity_id = $1 ORDER BY created_at LIMIT 1) one ON one.entry_id = l.entry_id CROSS JOIN bulk_ids b WHERE l.entity_id = $1`,
    [entity]
  );
  await pg.query('COMMIT');
}

/** a shop with `size` entries whose figures the planner has not seen */
async function bulkShop(pg, tag, size) {
  const shop = await newShop(tag);
  await sale(shop, DAY, 100);
  for (const table of TABLES) await pg.query('ANALYZE ' + table);
  await copies(pg, shop.entity, 0, size - 1);
  return shop;
}

/** the store's own page read, its statement caught: { sql, args, rows } */
async function caught(handle, entity, account, party, pg, from, to) {
  let first = null;
  const spy = { query: async (sql, args) => { const out = await handle.query(sql, args); if (!first) first = { sql, args, rows: out.rows }; return out; } };
  await Store.entryLines(spy, entity, from || FROM, to || TO, account, party, pg);
  return first;
}

(async () => {
  console.log('\n-- a books page right after a bulk add, on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  try {
    await kase('PB-0', 'no statement in lib/ or routes/ takes a page of ids as "IN (SELECT ... LIMIT $n)": write = ANY(ARRAY(SELECT ...))', async () => {
      const root = path.join(__dirname, '..'), found = [];
      for (const folder of ['lib', 'routes']) {
        for (const name of fs.readdirSync(path.join(root, folder))) {
          if (!name.endsWith('.js')) continue;
          if (PAGED_IN.test(fs.readFileSync(path.join(root, folder, name), 'utf8'))) found.push(folder + '/' + name);
        }
      }
      expect(PAGED_IN.test('AND x.id IN (SELECT id FROM t WHERE a = $1 ORDER BY id LIMIT $2)') && !found.length, 'found in: ' + found.join(', '));
    });
    for (const table of TABLES) await pg.query('ALTER TABLE ' + table + ' SET (autovacuum_enabled = false)');
    const shop = await bulkShop(pg, 'pb', SIZE);
    const read = async (path) => { const at = Date.now(), answer = await j(path, { token: shop.token }); return { ms: Date.now() - at, status: answer.status, body: answer.b }; };
    const range = '?from=' + FROM + '&to=' + TO + '&limit=100';
    await kase('PB-1', SIZE + ' entries added and not analysed: the ledger page, the next page and the Day book answer within ' + BUDGET_MS + ' ms', async () => {
      const one = await read('/api/books/ledger/cash' + range);
      expect(one.status === 200 && one.body.next, 'ledger page: ' + one.status + ' in ' + one.ms + ' ms');
      const two = await read('/api/books/ledger/cash' + range + '&after=' + encodeURIComponent(one.body.next));
      const day = await read('/api/books/daybook' + range);
      const newest = await read('/api/books/ledger/cash' + range + '&order=desc');
      console.log('       time: ledger ' + one.ms + ' ms · next page ' + two.ms + ' ms · newest first ' + newest.ms + ' ms · day book ' + day.ms + ' ms');
      expect(two.status === 200 && day.status === 200 && newest.status === 200, 'next page ' + two.status + ', newest first ' + newest.status + ', day book ' + day.status);
      expect(Math.max(one.ms, two.ms, newest.ms, day.ms) <= BUDGET_MS, 'too slow: ' + [one.ms, two.ms, newest.ms, day.ms].join(' · ') + ' ms');
    });
    for (const table of TABLES) await pg.query('ANALYZE ' + table); /* the old statement is only quick enough to compare once the planner knows the shop */
    await kase('PB-2', 'the same rows in the same order as the old statement: limit · after · newest first · party · date range · opening left out · page · none', async () => {
      const cash = (await pg.query(`SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = 'cash' LIMIT 1`, [shop.entity])).rows[0].account_id;
      const after = { date: '2026-11-10', no: 'CL/000100' };
      const asks = {
        'limit': [cash, null, { limit: 100 }], 'after': [cash, null, { limit: 100, after }], 'newest first': [cash, null, { limit: 50, desc: true }], 'newest first, after': [cash, null, { limit: 50, desc: true, after }],
        'one party': [cash, shop.entity, { limit: 100 }], 'one party, newest first': [cash, shop.entity, { limit: 100, desc: true }], 'one party, after': [cash, shop.entity, { limit: 100, after }], 'one party, newest first, after, opening left out': [cash, shop.entity, { limit: 100, desc: true, after, noOpening: true }],
        'a party and no account': [null, shop.entity, { limit: 100 }], 'no account, newest first': [null, null, { limit: 100, desc: true }],
'a date range': [cash, null, { limit: 100 }, '2026-11-01', '2026-11-05'], 'opening left out': [cash, null, { limit: 100, noOpening: true }],
        'no account (the Day book)': [null, null, { limit: 100 }], 'no rows': [cash, null, { limit: 100 }, '2026-12-01', '2026-12-31']
      };
      const said = [];
      for (const [name, [account, party, page, from, to]] of Object.entries(asks)) {
        await withEntity(shop.entity, async (handle) => {
          const now = await caught(handle, shop.entity, account, party, page, from, to);
          const was = asItWas(now.sql);
          expect(was !== now.sql, name + ': the old text was not made from the new one');
          const old = (await handle.query(was, now.args)).rows;
          said.push(name + ' ' + now.rows.length);
          expect(same(now.rows, old), name + ': ' + now.rows.length + ' rows now, ' + old.length + ' before, or another order');
          expect(name === 'no rows' ? now.rows.length === 0 : now.rows.length > 0, name + ': ' + now.rows.length + ' rows');
        });
      }
      console.log('       rows: ' + said.join(' · '));
    });
    if (process.env.MEASURE || process.argv.includes('--measure')) {
      for (const size of [450, 2000, 10000]) {
        const big = await bulkShop(pg, 'm' + size, size);
        const account = (await pg.query(`SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = 'cash' LIMIT 1`, [big.entity])).rows[0].account_id;
        const late = { date: '2026-11-29', no: 'CL/999999' }; /* after every entry of the day before the last: the end of the account */
        const asks = [['ledger, first page', account, { limit: 100 }], ['ledger, late page', account, { limit: 100, after: late }], ['ledger, newest first', account, { limit: 100, desc: true }], ['day book, first page', null, { limit: 100 }]];
        for (const [name, acct, page] of asks) {
          const times = [];
          let asked = null;
          for (const how of ['new', 'lines by id too', 'old']) {
            await withEntity(big.entity, async (handle) => {
              await handle.query("SET LOCAL statement_timeout = '20s'");
              const spy = { query: async (sql, args) => { if (how === 'new') asked = { sql, args }; const text = how === 'old' ? asItWas(sql) : how === 'new' ? sql : byLines(sql); const at = Date.now(); const out = await handle.query(text, args); times.push(how + ' ' + (Date.now() - at) + ' ms, ' + out.rows.length + ' rows'); return out; } };
              await Store.entryLines(spy, big.entity, FROM, TO, acct, null, page);
            }).catch((failure) => times.push(how + ' over 20 s (' + String(failure.code || failure.message).slice(0, 30) + ')'));
          }
          console.log('MEASURE ' + size + ' entries, ' + name + ', not analysed: ' + times.join(' · '));
          if (size === 10000 && name === 'ledger, first page') {
            await withEntity(big.entity, async (handle) => {
              const plan = (await handle.query('EXPLAIN (ANALYZE, BUFFERS) ' + asked.sql, asked.args)).rows.map((row) => row['QUERY PLAN']);
              plan.filter((line, at) => at < 3 || /journal_line|loops=\d{3,}|Rows Removed|Execution Time/.test(line)).slice(0, 30).forEach((line) => console.log('PLAN ' + line.slice(0, 200)));
            });
          }
        }
      }
    }
  } finally {
    for (const table of TABLES) await pg.query('ALTER TABLE ' + table + ' RESET (autovacuum_enabled)').catch((failure) => console.log('  reset ' + table + ': ' + failure.message));
    await pg.end();
  }
  finish('books-page-after-bulk', process.env.PB_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
