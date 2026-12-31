'use strict';
const { shopToday } = require('./lib/shop-day.cjs'); /* the shop's own day, never the UTC day */
/**
 * tests/books-pl-compare.realstack.cjs — requirements 14-16 (27 Dec 2026) on a REAL Postgres through the REAL routes/books.js (only the sign-in is a stand-in):
 * each column of GET /pl?by=&count=&last= equals the ordinary profit and loss of the same dates, across 30 June; quarters and half years add to the year; the unfinished period is marked and carries no change.
 * Run on a THROWAWAY migrated database, as the app role: DATABASE_URL=postgres://cb_app:x@127.0.0.1/postgres node tests/books-pl-compare.realstack.cjs
 * One AU shop (July year). HAND, major units: a sale every 10th of a month from July 2025 to the month before today's, 100.00 plus 10.00 for each month after July 2025, and a sale of 30.00 on each 20th, no tax; rent 40.00 on each 25th of those months.
 */
if (!process.env.DATABASE_URL) { console.log('skipped: needs DATABASE_URL (cb_app on a throwaway migrated database)'); process.exit(0); }
if (!/mis2-pg|127\.0\.0\.1|localhost/.test(process.env.DATABASE_URL) || /sit-au/.test(process.env.DATABASE_URL)) { console.error('REFUSED: only the throwaway mis2-pg or a local database'); process.exit(3); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'books_pl_compare_secret_at_least_32_chars_padding';
const path = require('path'), express = require('express');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = (req, res, next) => { if (req.identity) return next(); try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); } return next(); };
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0, base = '';
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
async function call(who, route) {
  const res = await fetch(base + route, { headers: { 'x-test-as': JSON.stringify(who) } });
  let body = null; try { body = await res.json(); } catch (_) { body = null; }
  return { status: res.status, body };
}
const WORDS = ['income_minor', 'expense_minor', 'profit_minor'];
const figuresOf = (pl) => [pl.total_income_minor, pl.total_expense_minor, pl.profit_minor];
const columnOf = (column) => WORDS.map((word) => column[word]);
const sumOf = (columns) => columns.reduce((total, column) => total.map((value, at) => value + columnOf(column)[at]), [0, 0, 0]);

(async () => {
  const RUN = 'cmp' + (Date.now() % 1e9).toString(36).padStart(6, '0');
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id`, ['CB' + RUN, 'Compare rig ' + RUN, 'u' + RUN]);
  const SHOP = identity.identity_id, owner = { identity_id: SHOP, bridge_id: 'CB' + RUN, identity_type: 'entity', parent_entity_id: null, display_name: 'rig' };
  await net.nodeOf(SHOP, { ensure: true });
  await withEntity(SHOP, (c) => require(path.join(API, 'lib', 'country-setup.js')).save(c, SHOP, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }));
  const app = express(); app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const B = require(path.join(API, 'lib', 'books'));
  try {
    const on = await fetch(base + '/api/books/enable', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(owner) }, body: '{}' });
    ok('the rig shop switches its ledger on', on.status === 200, await on.text());
    /* a client with last year in the books: the start moved back to 1 July 2025 by the move-in's own press (books-backfill). Without it every earlier date posts on 1 July 2026 and the rig proves nothing */
    const moved = await require(path.join(API, 'lib', 'books-backfill')).lowerForMoveIn(SHOP, '2025-07-01', SHOP);
    ok('the rig shop\'s books start moves back to 1 July 2025', moved.moved === true, JSON.stringify(moved));
    const today = shopToday('Australia/Sydney');
    const thisMonth = today.slice(0, 7);
    let months = 0;
    for (let at = 0; ; at++) {
      const month = new Date(Date.UTC(2025, 6 + at, 1)).toISOString().slice(0, 7);
      if (month >= thisMonth) break;
      const sale = 10000 + at * 1000;
      await B.postEntry(null, SHOP, { type: 'walkin_day', ref: 'D' + month, date: month + '-10', currency: 'AUD', modes: { cash: sale / 100 }, by_rate: [{ rate: 0, taxable: sale / 100, gst: 0 }] });
      await B.postEntry(null, SHOP, { type: 'walkin_day', ref: 'E' + month, date: month + '-20', currency: 'AUD', modes: { cash: 30 }, by_rate: [{ rate: 0, taxable: 30, gst: 0 }] });
      months++;
    }
    ok('months seeded from July 2025', months >= 17, months);
    /* the expense side: rent 40.00 on each 25th of the same months, a journal through the real POST /entries */
    const chart = ((await call(owner, '/api/books/accounts')).body || {}).accounts || [];
    const leaf = chart.filter((account) => !account.is_group);
    const rent = leaf.find((account) => account.name === 'Rent') /* not "Rent received" */, cash = leaf.find((account) => /^cash/i.test(account.name || ''));
    ok('the chart has a Rent and a Cash ledger', !!rent && !!cash, JSON.stringify(leaf.map((account) => account.code + ':' + account.name)));
    for (let at = 0; at < months; at++) {
      const day = new Date(Date.UTC(2025, 6 + at, 25)).toISOString().slice(0, 10);
      if (day > today) break;
      const posted = await fetch(base + '/api/books/entries', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-as': JSON.stringify(owner) }, body: JSON.stringify({ date: day, narration: 'Rent', client_ref: 'R' + day, lines: [{ account: String(rent.code), dr_minor: 4000 }, { account: String(cash.code), cr_minor: 4000 }] }) });
      if (posted.status !== 200) { ok('rent of ' + day + ' posts', false, await posted.text()); break; }
    }
    for (const [from, to] of [['2025-07-01', '2025-07-31'], ['2026-07-01', '2026-07-31'], ['2025-07-01', '2026-06-30']]) {
      console.log('  SEEN ' + from + ' to ' + to + ' plain ' + JSON.stringify(figuresOf((await call(owner, '/api/books/pl?from=' + from + '&to=' + to + '&compare=none')).body)));
    }
    console.log('  SEEN books start ' + (await withEntity(SHOP, (h) => require(path.join(API, 'lib', 'books-start')).startOf(h, SHOP, null))) + ' · months ' + JSON.stringify((await query('SELECT to_jsonb(p) AS row FROM books_periods p WHERE entity_id = $1 ORDER BY 1 LIMIT 3', [SHOP]).catch((e) => ({ rows: [e.message] }))).rows).slice(0, 600));

    for (const [by, count] of [['month', 8], ['quarter', 6], ['half', 3], ['year', 2]]) {
      const reply = await call(owner, '/api/books/pl?by=' + by + '&count=' + count);
      const columns = (reply.body || {}).columns || [];
      ok(by + ': ' + count + ' columns answered', reply.status === 200 && columns.length === count, JSON.stringify(reply.body).slice(0, 300));
      const spansBefore = columns.filter((column) => column.from < '2026-07-01').length, spansAfter = columns.filter((column) => column.to >= '2026-07-01').length;
      ok(by + ': the columns cross 30 June', spansBefore > 0 && spansAfter > 0, JSON.stringify(columns.map((c) => [c.from, c.to])));
      for (const column of columns) {
        const plain = (await call(owner, '/api/books/pl?from=' + column.from + '&to=' + column.to + '&compare=none')).body;
        console.log('  SEEN ' + by + ' ' + column.from + ' to ' + column.to + ' column ' + JSON.stringify(columnOf(column)) + ' plain ' + JSON.stringify(figuresOf(plain)) + (column.before_books ? ' before_books' : ''));
        /* every seeded month has income; the month still running has none until the 10th */
        ok(by + ' ' + column.from + ' to ' + column.to + ' equals the ordinary profit and loss', !column.before_books && JSON.stringify(columnOf(column)) === JSON.stringify(figuresOf(plain)) && (column.income_minor > 0 || column.from.slice(0, 7) === thisMonth), JSON.stringify([columnOf(column), figuresOf(plain)]));
      }
      const last = columns[columns.length - 1] || {};
      ok(by + ': the unfinished period is marked and carries no change', last.partial === true && last.income_change_minor === null && last.profit_change_minor === null && !!last.change_why, JSON.stringify(last));
    }

    const year = (await call(owner, '/api/books/pl?by=year&count=1&last=2026-06-30')).body.columns;
    const quarters = (await call(owner, '/api/books/pl?by=quarter&count=4&last=2026-06-30')).body.columns;
    const halves = (await call(owner, '/api/books/pl?by=half&count=2&last=2026-06-30')).body.columns;
    ok('the year to 30 June 2026 is 1 July 2025 to 30 June 2026', year[0].from === '2025-07-01' && year[0].to === '2026-06-30', JSON.stringify(year[0]));
    ok('its four quarters add to the year', JSON.stringify(sumOf(quarters)) === JSON.stringify(columnOf(year[0])), JSON.stringify([sumOf(quarters), columnOf(year[0])]));
    ok('its two halves add to the year', JSON.stringify(sumOf(halves)) === JSON.stringify(columnOf(year[0])), JSON.stringify([sumOf(halves), columnOf(year[0])]));
    /* HAND: income = 12 sales of 100.00 rising by 10.00 = 1,860.00, and 12 of 30.00 = 360.00; expenses = 12 rents of 40.00 = 480.00; profit 1,740.00 */
    ok('the year reads by hand 2,220.00 income, 480.00 expenses, 1,740.00 profit', JSON.stringify(columnOf(year[0])) === '[222000,48000,174000]', JSON.stringify(columnOf(year[0])));

    const older = (await call(owner, '/api/books/pl?by=year&count=3')).body;
    ok('years before the books are said so, with the day the books begin', older.books_from === '2025-07-01' && older.columns[0].before_books === true && !older.columns[1].before_books, JSON.stringify([older.books_from, older.columns]));

    const same = (await call(owner, '/api/books/pl?by=quarter&count=2&every=year&last=2026-09-30')).body.columns;
    ok('year on year: the same quarter of 2025 and 2026', same.length === 2 && same[0].from === '2025-07-01' && same[1].from === '2026-07-01' && same[1].income_change_minor === same[1].income_minor - same[0].income_minor, JSON.stringify(same));
  } finally { server.close(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
