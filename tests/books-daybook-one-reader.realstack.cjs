'use strict';
/**
 * tests/books-daybook-one-reader.realstack.cjs - DAYBOOK ONE READER (10 Dec 2026, the owner: "no duplicate calculation anywhere") ON REAL POSTGRES, cb_app, RLS on.
 * GET /api/books/daybook carries the figures the screen used to add up itself:
 *   OR-1 `total_minor` on each entry = journal_entry.total_minor (the posting writer's one total) = the entry's Dr lines (two carried totals compared). Hand case: a cash sale of 1500.00 -> 150000.
 *   OR-2 `posted_by` is sent on EVERY entry (an object, or null when nobody was recorded): ACC-501.
 *   OR-3 needs / needs_by_day / quiet / quiet_by_day: the days add up to `needs` and `quiet`; `needs` equals the count GET /attention?kind=needs lists.
 *   OR-4 `nothing_waiting` is a boolean only when ?waiting=1 asked; absent otherwise.
 * Run (CI integration job): API_BASE=... TRUTH_DB=... DATABASE_URL=... node tests/books-daybook-one-reader.realstack.cjs
 * CARD 09-counter/README
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, ok, j, kase, expect, finish } = H;
const { RUN, newShop, shopA, sale, daybook } = require('./lib/books-realdb.cjs');
const sumOf = (by) => Object.values(by || {}).reduce((t, n) => t + n, 0);
(async () => {
  console.log('\n-- DAYBOOK ONE READER on real Postgres, cb_app, RLS on - run ' + RUN + ' --');
  ok(await j('/health'), 'health');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  const A = await shopA(), Hh = await newShop('o');
  const rangeOfA = async () => (await pg.query('SELECT min(posting_date)::text AS a, max(posting_date)::text AS b FROM journal_entry WHERE entity_id = $1', [A.entity])).rows[0];
  try {
    await kase('OR-1', 'total_minor = journal_entry.total_minor = the entry Dr lines; hand case 1500.00 -> 150000', async () => {
      await sale(Hh, '2026-11-10', 1500);
      const body = (await daybook(Hh, '2026-11-01', '2026-11-30')).b;
      expect(body.entries && body.entries.length === 1, 'entries ' + JSON.stringify(body.entries && body.entries.length));
      const entry = body.entries[0], dr = entry.lines.reduce((t, l) => t + Number(l.dr_minor), 0);
      const stored = Number((await pg.query('SELECT total_minor FROM journal_entry WHERE entry_id = $1', [entry.entry_id])).rows[0].total_minor);
      expect(entry.total_minor === 150000, 'hand total ' + entry.total_minor);
      expect(entry.total_minor === stored && stored === dr, 'api ' + entry.total_minor + ' stored ' + stored + ' Dr lines ' + dr);
    });
    await kase('OR-2', 'posted_by is on every entry (object or null), shop A seeded month', async () => {
      const r = await rangeOfA();
      const body = (await daybook(A, r.a, r.b, '&limit=50')).b;
      expect(body.entries.length > 0, 'no entries');
      expect(body.entries.every((x) => 'posted_by' in x && (x.posted_by === null || (typeof x.posted_by === 'object' && 'role' in x.posted_by))), 'an entry lacks posted_by');
      expect(body.entries.every((x) => Number.isFinite(x.total_minor) && x.total_minor >= 0), 'an entry lacks total_minor');
    });
    await kase('OR-3', 'needs_by_day adds up to needs, quiet_by_day to quiet, needs = the /attention needs list count', async () => {
      const r = await rangeOfA();
      const body = (await daybook(A, r.a, r.b, '&limit=1&waiting=1')).b; /* the strip's ask: day_close is read only then */
      expect(typeof body.needs === 'number' && typeof body.quiet === 'number', 'needs/quiet missing: ' + JSON.stringify([body.needs, body.quiet]));
      expect(sumOf(body.needs_by_day) === body.needs, 'needs days ' + sumOf(body.needs_by_day) + ' vs ' + body.needs);
      expect(sumOf(body.quiet_by_day) === body.quiet, 'quiet days ' + sumOf(body.quiet_by_day) + ' vs ' + body.quiet);
      const att = (await j('/api/books/attention?from=' + r.a + '&to=' + r.b + '&kind=needs', { token: A.token })).b;
      const dayClose = (body.day_close || []).length; /* W-21: a counter day not closed is one item beside the entries */
      expect(att.needs === body.needs && att.count + dayClose === body.needs, 'attention ' + att.needs + '/' + att.count + '+' + dayClose + ' vs daybook ' + body.needs);
      expect(sumOf(att.needs_by_day) === att.needs, 'attention days vs needs');
    });
    await kase('OR-4', 'nothing_waiting only when asked, and a boolean', async () => {
      const plain = (await daybook(Hh, '2026-11-01', '2026-11-30')).b, asked = (await daybook(Hh, '2026-11-01', '2026-11-30', '&waiting=1')).b;
      expect(plain.nothing_waiting === undefined, 'sent unasked');
      expect(typeof asked.nothing_waiting === 'boolean', 'not a boolean: ' + asked.nothing_waiting);
    });
  } finally { await pg.end(); }
  finish('books-daybook-one-reader', process.env.OR_JSON);
})().catch((e) => { console.error('FAIL ' + (e && e.stack || e)); process.exit(1); });
