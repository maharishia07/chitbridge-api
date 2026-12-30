'use strict';
/**
 * tests/books-page-after-bulk.realstack.cjs - a books page read RIGHT AFTER A BULK ADD, ON REAL POSTGRES, the api running as cb_app, RLS on. ACC-645.
 * THE FAULT (26 Dec 2026): the planner's figures still said the new shop had about one entry. A page's ids ("entry_id IN (SELECT ... LIMIT n)") were then read once for every row, the account filter (EXISTS over the
 * lines) read the whole account again for every entry passed, and so did the lines: 450 entries took 6 s, more went past the 15 s statement limit and GET /ledger answered 500.
 *   PB-1  figures made for the other shops only, autovacuum held off, then SIZE entries added in one transaction and NOT analysed: the page reads of the ledger (first, next, newest first, page 2, a late account) and
 *         of the Day book, through the store, answer within BUDGET_MS each; the same pages over HTTP answer 200. Why the store is timed: ACC-645 changed those reads. The HTTP answer also adds the page's sums,
 *         which are a separate request (their time is measured there)
 *   PB-2  the page's rows AND the unpaged rows of an account or a party are the rows of the whole-range read (no account, no party: that statement is unchanged), filtered here, in that order: limit, after=,
 *         newest first, a party, a date range, the opening left out, page numbers, a late account with three lines at the end, and no rows at all. Why the whole range: ACC-645 changed the filtered unpaged read
 *         too, so it can no longer be the reference answer
 * Rows: one sale posted through the books' own door, then copied by the database's owner (dates spread over 40 days, every 5th with a party, the first 3 in period 0, the last 3 on the bank account and on
 * the last day). The copies are for reading only.
 * Run (CI integration job): API_BASE=http://127.0.0.1:3000 TRUTH_DB=postgres://postgres:postgres@127.0.0.1:55432/cb_s41 DATABASE_URL=postgres://cb_app:cbapp@localhost:5432/cb_s41 node tests/books-page-after-bulk.realstack.cjs
 *   --measure (or MEASURE=1)  also prints the milliseconds at 450, 2,000 and 10,000 entries (not part of CI). Run on the parent commit it prints the old figures.
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, ok, j, kase, expect, finish } = H;
const { RUN, newShop, sale, same } = require('./lib/books-realdb.cjs');
const Store = require('../lib/books-store');
const { withEntity } = require('../db');

const SIZE = Number(process.env.BULK || 2000), BUDGET_MS = 4000;
const DAY = '2026-11-30', FROM = '2026-10-01', TO = '2026-11-30';
const TABLES = ['journal_entry', 'journal_line'];

const accountOf = async (pg, entity, role) => (await pg.query('SELECT account_id FROM ledger_account WHERE entity_id = $1 AND role = $2 LIMIT 1', [entity, role])).rows[0].account_id;

/** `count` copies of the shop's one entry, in one transaction, by the database's owner; the last three post to the bank account on the last day */
async function copies(pg, entity, count) {
  const bank = await accountOf(pg, entity, 'bank');
  /* the entry to copy, named ONCE before anything is written: the copies carry its created_at, so "the oldest entry" asked again may answer a copy, which has no lines (QA-256) */
  const one = (await pg.query('SELECT entry_id FROM journal_entry WHERE entity_id = $1 ORDER BY created_at LIMIT 1', [entity])).rows[0].entry_id;
  const lines = Number((await pg.query('SELECT count(*) AS n FROM journal_line WHERE entity_id = $1 AND entry_id = $2', [entity, one])).rows[0].n);
  await pg.query('BEGIN');
  await pg.query('CREATE TEMP TABLE bulk_ids ON COMMIT DROP AS SELECT n, gen_random_uuid() AS id FROM generate_series(1, ' + Number(count) + ') n');
  const entries = await pg.query(
    `INSERT INTO journal_entry SELECT (jsonb_populate_record(NULL::journal_entry, to_jsonb(h) || jsonb_build_object('entry_id', b.id, 'entry_no', 'CL/' || lpad(b.n::text, 6, '0'),
        'posting_date', (DATE '${DAY}' - CASE WHEN b.n > $2::int - 3 THEN 0 ELSE b.n % 40 END)::text, 'period', CASE WHEN b.n <= 3 THEN 0 ELSE h.period END, 'source_ref', 'copy:' || b.id, 'source_chit_id', NULL))).*
       FROM journal_entry h CROSS JOIN bulk_ids b WHERE h.entity_id = $1 AND h.entry_id = $3::uuid`,
    [entity, count, one]
  );
  const written = await pg.query(
    `INSERT INTO journal_line SELECT (jsonb_populate_record(NULL::journal_line, to_jsonb(l) || jsonb_build_object('entry_id', b.id, 'party_id', CASE WHEN b.n % 5 = 0 THEN $1::uuid ELSE NULL END,
          'account_id', CASE WHEN b.n > $2::int - 3 AND l.dr_minor > 0 THEN $3::uuid ELSE l.account_id END, 'line_id', nextval('public.journal_line_line_id_seq')))).*
       FROM journal_line l CROSS JOIN bulk_ids b WHERE l.entity_id = $1 AND l.entry_id = $4::uuid`,
    [entity, count, bank, one]
  );
  await pg.query('COMMIT');
  if (lines < 2 || entries.rowCount !== count || written.rowCount !== count * lines) throw new Error('the copies are not whole: ' + entries.rowCount + ' of ' + count + ' entries and ' + written.rowCount + ' of ' + count * lines + ' lines written');
}

/** a shop with `size` entries whose figures the planner has not seen */
async function bulkShop(pg, tag, size) {
  const shop = await newShop(tag);
  await sale(shop, DAY, 100);
  for (const table of TABLES) await pg.query('ANALYZE ' + table);
  await copies(pg, shop.entity, size - 1);
  return shop;
}

const ymd = (day) => require('../lib/books-engines').ymd(day);
/** the rows a page should hold, taken from the unpaged rows (oldest first, lines in their own order): the engine of the keyset said again in plain code */
function pageOf(rows, pg) {
  const entries = [];
  rows.forEach((row) => {
    const last = entries[entries.length - 1];
    if (last && last.id === row.entry_id) last.rows.push(row);
    else entries.push({ id: row.entry_id, date: ymd(row.posting_date), no: String(row.entry_no), period: Number(row.period), rows: [row] });
  });
  let kept = entries.filter((entry) => !(pg.noOpening && entry.period === 0));
  if (pg.desc) kept = kept.reverse();
  const past = (entry) => (pg.desc ? entry.date < pg.after.date || (entry.date === pg.after.date && entry.no < pg.after.no) : entry.date > pg.after.date || (entry.date === pg.after.date && entry.no > pg.after.no));
  if (pg.after) kept = kept.filter(past);
  const skip = pg.page > 1 ? (pg.page - 1) * pg.limit : 0;
  return kept.slice(skip, skip + pg.limit);
}
/** the whole-range rows that are on the account / the party asked (null = any), in the same order */
const linesOn = (rows, account, party) => rows.filter((row) => (!account || row.account_id === account) && (!party || row.party_id === party));
/** each page read this repair changed, through the store, → [[name, milliseconds]] */
async function pageTimes(pg, entity) {
  const cash = await accountOf(pg, entity, 'cash'), bank = await accountOf(pg, entity, 'bank');
  const times = [];
  let next = null;
  const reads = [['ledger', cash, () => ({ limit: 100 })], ['next page', cash, () => ({ limit: 100, after: next })], ['newest first', cash, () => ({ limit: 100, desc: true })],
    ['page 2', cash, () => ({ limit: 100, page: 2 })], ['the three late bank lines', bank, () => ({ limit: 100 })], ['day book', null, () => ({ limit: 100 })]];
  for (const [name, account, page] of reads) {
    await withEntity(entity, async (handle) => {
      const at = Date.now(), got = await Store.entryPage(handle, entity, FROM, TO, account, null, page());
      times.push([name, Date.now() - at]);
      next = next || got.next;
    });
  }
  return times;
}
/** what a row says, without the running order of two reads of one thing */
const said = (rows) => rows.map((row) => [row.entry_id, row.entry_no, row.line_no, row.account_id, row.party_id, String(row.dr_minor), String(row.cr_minor)]);

(async () => {
  console.log('\n-- a books page right after a bulk add, on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  try {
    for (const table of TABLES) await pg.query('ALTER TABLE ' + table + ' SET (autovacuum_enabled = false)');
    const shop = await bulkShop(pg, 'pb', SIZE);
    const read = async (path) => { const at = Date.now(), answer = await j(path, { token: shop.token }); return { ms: Date.now() - at, status: answer.status, body: answer.b }; };
    const range = '?from=' + FROM + '&to=' + TO + '&limit=100';
    await kase('PB-1', SIZE + ' entries added and not analysed: the ledger page, the next page, newest first, page 2 and the Day book answer within ' + BUDGET_MS + ' ms', async () => {
      const one = await read('/api/books/ledger/cash' + range);
      expect(one.status === 200 && one.body.next, 'ledger page: ' + one.status + ' in ' + one.ms + ' ms');
      const all = [['ledger', one]];
      for (const [name, path] of [['next page', '/api/books/ledger/cash' + range + '&after=' + encodeURIComponent(one.body.next)], ['newest first', '/api/books/ledger/cash' + range + '&order=desc'],
        ['page 2', '/api/books/ledger/cash' + range + '&page=2'], ['the three late bank lines', '/api/books/ledger/bank' + range], ['day book', '/api/books/daybook' + range]]) all.push([name, await read(path)]);
      expect(all.every(([, answer]) => answer.status === 200), all.map(([name, answer]) => name + ' ' + answer.status).join(' · '));
      const timed = await pageTimes(pg, shop.entity);
      console.log('       time: ' + timed.map(([name, ms]) => name + ' ' + ms + ' ms').join(' · '));
      expect(timed.every(([, ms]) => ms <= BUDGET_MS), 'too slow: ' + timed.map(([name, ms]) => name + ' ' + ms).join(' · '));
    });
    /* one reversal through the books' own door, so the rows compared below hold a reversed entry and its reversal */
    const first = (await pg.query("SELECT entry_id FROM journal_entry WHERE entity_id = $1 AND source_ref NOT LIKE 'copy:%' LIMIT 1", [shop.entity])).rows[0].entry_id;
    const back = await j('/api/books/entries/' + first + '/reverse', { method: 'POST', token: shop.token, body: { reason: 'returned', date: DAY } });
    ok(back.status === 200, 'the first sale is reversed: ' + back.status + ' ' + JSON.stringify(back.b).slice(0, 200));
    for (const table of TABLES) await pg.query('ANALYZE ' + table); /* the unpaged reads below are only quick once the planner knows the shop */
    await kase('PB-2', 'a page holds the rows the unpaged read gives for it, in that order', async () => {
      const cash = await accountOf(pg, shop.entity, 'cash'), bank = await accountOf(pg, shop.entity, 'bank');
      const after = { date: '2026-11-10', no: 'CL/000100' };
      const asks = [
        ['limit', cash, null, { limit: 100 }], ['after', cash, null, { limit: 100, after }], ['newest first', cash, null, { limit: 50, desc: true }], ['newest first, after', cash, null, { limit: 50, desc: true, after }],
        ['one party', cash, shop.entity, { limit: 100 }], ['one party, newest first, after, opening left out', cash, shop.entity, { limit: 100, desc: true, after, noOpening: true }], ['a party and no account', null, shop.entity, { limit: 100 }],
        ['opening left out', cash, null, { limit: 100, noOpening: true }], ['page 3', cash, null, { limit: 100, page: 3 }], ['a late page by number', cash, null, { limit: 100, page: Math.floor(SIZE / 100) }], ['page 2, newest first, one party', cash, shop.entity, { limit: 100, page: 2, desc: true }],
        ['no account (the Day book)', null, null, { limit: 100 }], ['no account, newest first', null, null, { limit: 100, desc: true }], ['three lines at the end', bank, null, { limit: 100 }],
        ['a date range', cash, null, { limit: 100 }, '2026-11-01', '2026-11-05'], ['no rows', cash, null, { limit: 100 }, '2026-12-01', '2026-12-31']
      ];
      const told = [];
      let reversals = 0;
      for (const [name, account, party, page, from = FROM, to = TO] of asks) {
        await withEntity(shop.entity, async (handle) => {
          const whole = await Store.entryLines(handle, shop.entity, from, to, null, null);
          const unpaged = account || party ? await Store.entryLines(handle, shop.entity, from, to, account, party) : whole;
          const filtered = linesOn(whole, account, party);
          expect(same(said(unpaged), said(filtered)), name + ': the unpaged read gives ' + unpaged.length + ' rows, the whole range holds ' + filtered.length + ' of them, or another order');
          const want = pageOf(filtered, page).reduce((rows, entry) => rows.concat(entry.rows), []);
          const got = await Store.entryPage(handle, shop.entity, from, to, account, party, page);
          told.push(name + ' ' + got.rows.length);
          expect(same(said(got.rows), said(want)), name + ': ' + got.rows.length + ' rows, the whole range gives ' + want.length + ', or another order; first ' + JSON.stringify([said(got.rows)[0], said(want)[0]]));
          expect(name === 'no rows' ? got.rows.length === 0 : got.rows.length > 0, name + ': ' + got.rows.length + ' rows');
          const all = pageOf(filtered, Object.assign({}, page, { page: 1, limit: 1e9 })), until = (page.page > 1 ? page.page : 1) * page.limit; /* every entry asked, then where this page ends */
          const next = all.length > until ? { date: all[until - 1].date, no: all[until - 1].no } : null;
          expect(same(got.next, next), name + ': next is ' + JSON.stringify(got.next) + ', should be ' + JSON.stringify(next));
          reversals += got.rows.filter((row) => row.reverses_entry_id).length;
        });
      }
      console.log('       rows: ' + told.join(' · '));
      expect(reversals > 0, 'no page held the reversal, so it was not compared');
    });
    await kase('PB-3', 'ACC-649: 5,000 entries (10,000 lines) added and not analysed: the Day book answers within 1000 ms of sums, and its totals and per-day figures are the database owner\'s own, to the cent', async () => {
      for (const table of TABLES) await pg.query('ANALYZE ' + table);
      const big = await bulkShop(pg, 'sums', 5000);
      let sums = null, ms = null;
      await withEntity(big.entity, async (handle) => { const at = Date.now(); sums = await Store.pageSums(handle, big.entity, FROM, TO, null, null, { date: '2026-11-10', no: 'CL/000100' }, false, true); ms = Date.now() - at; });
      console.log('       time: the day book sums of 5,000 entries ' + ms + ' ms');
      const http = await j('/api/books/daybook?from=' + FROM + '&to=' + TO + '&limit=100', { token: big.token });
      expect(http.status === 200 && ms <= 1000, 'status ' + http.status + ', sums ' + ms + ' ms');
      /* BY HAND, from the lines made up above: 5,000 sales of 100.00 = 500,000.00 each side. Days: copy n goes (n % 40) days back, the last three of 4,999 stay on 30 Nov, the first sale is on 30 Nov:
         30 Nov = 124 (n%40=0) + 1 + 3 = 128; 1..36 days back 125 each; 37..39 back 124 each (128 + 4500 + 372 = 5000). Before the cursor 10 Nov CL/000100: 21..39 days back = 16 x 125 + 3 x 124 = 2372, and n = 20, 60, 100 = 3, together 2375. */
      expect(sums.dr === 50000000 && sums.cr === 50000000 && sums.before_dr === 23750000 && sums.before_cr === 23750000, 'by hand ' + JSON.stringify([sums.dr, sums.cr, sums.before_dr, sums.before_cr]));
      expect(sums.entries_by_day['2026-11-30'] === 128 && sums.entries_by_day['2026-11-29'] === 125 && sums.entries_by_day['2026-10-22'] === 124 && sums.sales_by_day['2026-11-30'] === 1280000 && Object.values(sums.sales_by_day).reduce((total, minor) => total + minor, 0) === 50000000, 'by hand per day ' + JSON.stringify([sums.entries_by_day['2026-11-30'], sums.entries_by_day['2026-11-29'], sums.entries_by_day['2026-10-22'], sums.sales_by_day['2026-11-30']]));
      for (const table of TABLES) await pg.query('ANALYZE ' + table);
      const days = (await pg.query(`SELECT h.posting_date::text AS day, SUM(l.dr_minor)::bigint AS dr, SUM(l.cr_minor)::bigint AS cr, COUNT(DISTINCT h.entry_id)::int AS n,
          SUM(l.dr_minor) FILTER (WHERE (h.posting_date, h.entry_no) <= (DATE '2026-11-10', 'CL/000100'))::bigint AS bdr
          FROM journal_entry h JOIN journal_line l ON l.entry_id = h.entry_id WHERE h.entity_id = $1 AND h.posting_date >= $2::date AND h.posting_date <= $3::date GROUP BY h.posting_date`, [big.entity, FROM, TO])).rows;
      const add = (key) => days.reduce((total, row) => total + Number(row[key] || 0), 0);
      expect(sums.entries === 5000 && add('n') === 5000, 'entries ' + sums.entries + ' / ' + add('n'));
      expect(sums.dr === add('dr') && sums.cr === add('cr') && sums.before_dr === add('bdr') && sums.dr > 0, JSON.stringify([sums.dr, add('dr'), sums.cr, add('cr'), sums.before_dr, add('bdr')]));
      for (const row of days) {
        expect(sums.drcr_by_day[row.day] && sums.drcr_by_day[row.day].dr_minor === Number(row.dr) && sums.drcr_by_day[row.day].cr_minor === Number(row.cr) && sums.entries_by_day[row.day] === row.n, row.day + ' ' + JSON.stringify([sums.drcr_by_day[row.day], row]));
      }
      expect(Object.keys(sums.drcr_by_day).length === days.length && Object.values(sums.sales_by_day).reduce((total, minor) => total + minor, 0) !== 0, 'days ' + Object.keys(sums.drcr_by_day).length + ' / ' + days.length);
    });
    if (process.env.MEASURE || process.argv.includes('--measure')) {
      for (const size of [450, 2000, 10000]) {
        const big = await bulkShop(pg, 'm' + size, size);
        const cash = await accountOf(pg, big.entity, 'cash'), bank = await accountOf(pg, big.entity, 'bank');
        const last = Math.floor(size / 100) - 1;
        const asks = [['ledger first page', cash, null, { limit: 100 }], ['ledger page 2', cash, null, { limit: 100, page: 2 }], ['ledger late page', cash, null, { limit: 100, page: last }], ['ledger newest first', cash, null, { limit: 100, desc: true }],
          ['three lines at the end', bank, null, { limit: 100 }], ['party', cash, big.entity, { limit: 100 }], ['day book first page', null, null, { limit: 100 }], ['day book page 2', null, null, { limit: 100, page: 2 }]];
        const timed = async (name, work) => {
          let line = '';
          await withEntity(big.entity, async (handle) => {
            await handle.query("SET LOCAL statement_timeout = '20s'");
            const at = Date.now(), rows = await work(handle);
            line = (Date.now() - at) + ' ms' + (rows === undefined ? '' : ', ' + rows + ' rows');
          }).catch((failure) => { line = 'over 20 s or failed (' + String(failure.code || failure.message).slice(0, 40) + ')'; });
          console.log('MEASURE ' + size + ' · ' + name + ': ' + line);
        };
        for (const [name, account, party, page] of asks) await timed(name, async (handle) => (await Store.entryPage(handle, big.entity, FROM, TO, account, party, page)).rows.length);
        await timed('the sums of the range (pageSums, not changed)', async (handle) => { await Store.pageSums(handle, big.entity, FROM, TO, cash, null, null, false); });
        await timed('the month bands (monthSums, not changed)', async (handle) => (await require('../lib/books-store-sql').monthSums(handle, big.entity, FROM, TO, cash, null, false)).length);
        await timed('unpaged, the whole account (no ?limit)', async (handle) => (await Store.entryLines(handle, big.entity, FROM, TO, cash, null)).length);
        await timed('unpaged, one party (the statement)', async (handle) => (await Store.entryLines(handle, big.entity, FROM, TO, null, big.entity)).length);
        for (const [name, path] of [['GET ledger, a page', '/api/books/ledger/cash?from=' + FROM + '&to=' + TO + '&limit=100'], ['GET day book, a page', '/api/books/daybook?from=' + FROM + '&to=' + TO + '&limit=100']]) {
          const say = async () => { const at = Date.now(), answer = await j(path, { token: big.token }); console.log('MEASURE ' + size + ' · ' + name + ': ' + (Date.now() - at) + ' ms, status ' + answer.status); };
          await say();
          if (size === 2000) { /* every statement of this one call, with its time, into the server's log */
            await pg.query('ALTER SYSTEM SET log_min_duration_statement = 20'); await pg.query('SELECT pg_reload_conf()'); await pg.query("SELECT 'MARK begin " + name + "', pg_sleep(0.3)");
            await say();
            await pg.query("SELECT 'MARK end " + name + "', pg_sleep(0.3)"); await pg.query('ALTER SYSTEM RESET log_min_duration_statement'); await pg.query('SELECT pg_reload_conf()');
          }
        }
      }
    }
    if (process.env.MEASURE_HUGE) {
      const huge = await bulkShop(pg, 'h', 100000); /* 100,000 lines on the one account */
      const cash = await accountOf(pg, huge.entity, 'cash');
      for (const state of ['stale', 'analysed']) {
        if (state === 'analysed') for (const table of TABLES) await pg.query('ANALYZE ' + table);
        for (const [name, page] of [['first page', { limit: 100 }], ['late page', { limit: 100, page: 999 }]]) {
          await withEntity(huge.entity, async (handle) => {
            await handle.query("SET LOCAL statement_timeout = '30s'");
            const at = Date.now(), got = await Store.entryPage(handle, huge.entity, FROM, TO, cash, null, page);
            console.log('MEASURE 100000 ' + state + ' · ' + name + ': ' + (Date.now() - at) + ' ms, ' + got.rows.length + ' rows');
          }).catch((failure) => console.log('MEASURE 100000 ' + state + ' · ' + name + ': over 30 s or failed (' + String(failure.code || failure.message).slice(0, 40) + ')'));
        }
      }
    }
  } finally {
    for (const table of TABLES) await pg.query('ALTER TABLE ' + table + ' RESET (autovacuum_enabled)').catch((failure) => console.log('  reset ' + table + ': ' + failure.message));
    await pg.end();
  }
  finish('books-page-after-bulk', process.env.PB_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
