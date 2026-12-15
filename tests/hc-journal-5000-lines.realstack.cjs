'use strict';
/**
 * tests/hc-journal-5000-lines.realstack.cjs — HC-08 (docs #281, P2) on REAL Postgres, the api running as cb_app: ONE journal of 5,000 lines is accepted and every line is stored.
 *
 * owns: the proof the offline twin (tests/hc-journal-lines-chunked.test.cjs, a fake handle) cannot give: Postgres itself takes the statement. Before the fix insertLines sent ONE INSERT with
 *       15 bind values a line; Postgres takes at most 65,535, so 4,369 lines answered 500 ("bind message has N parameter formats but 0 parameters", 08P01). 5,000 lines = 75,000 values in one statement.
 * FLOW  fresh shop, books on → POST /api/books/entries { narration, lines } — 2,500 × Dr 1400 1 minor, 2,500 × Cr 3000 1 minor (a move-in opening or a year of imported lines is this size).
 *   HC-1  the answer is 200 ok:true; the journal holds ONE entry with exactly 5,000 lines, line_no 1..5000 each once, Dr total = Cr total = 5000 minor (hand figures, written before the run)
 *   HC-2  the same client_ref again is a 200 duplicate:true with the SAME entry_no and entry_id, and the journal still holds 5,000 lines (the ids and the answer do not move)
 *   HC-3  the other direction: a 2-line journal still posts one entry with 2 lines
 * TIME  the 5,000-line post is timed and printed (budget 20 s on the box; the run does not tune the number).
 * CARD  14-accounting/ledger-accounts-day-book-entries-reverse
 * Run: API_BASE=http://127.0.0.1:<port> node tests/hc-journal-5000-lines.realstack.cjs   ⚠️ LOCAL ONLY (the harness refuses anything else); on a SIT box or in CI, never on the laptop
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'hc8' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const NOT_REGISTERED = { tax: { registered: false } };
const COUNT = 5000;
const BUDGET_MS = 20000;
const said = (reply) => JSON.stringify([reply.status, reply.b]);
/** half the lines Dr 1400 1 minor, half Cr 3000 1 minor, alternating, so the entry balances at every even line */
const linesOf = (count) => Array.from({ length: count }, (_, at) => (at % 2 ? { code: '3000', cr_minor: 1 } : { code: '1400', dr_minor: 1 }));
const post = (shop, ref, count) => j('/api/books/entries', { method: 'POST', token: shop.token, body: { client_ref: RUN + ref, narration: 'HC-08 ' + count + ' lines', lines: linesOf(count) } });
const stored = async (pg, shop, entryId) =>
  (await pg.query(
    'SELECT COUNT(*)::int AS n, COUNT(DISTINCT line_no)::int AS distinct_nos, MIN(line_no)::int AS first_no, MAX(line_no)::int AS last_no, COALESCE(SUM(dr_minor),0)::bigint AS dr, COALESCE(SUM(cr_minor),0)::bigint AS cr FROM journal_line WHERE entity_id = $1 AND entry_id = $2',
    [shop.entity, entryId]
  )).rows[0];
const entriesOf = async (pg, shop, count) => Number((await pg.query('SELECT COUNT(*)::int AS n FROM journal_entry WHERE entity_id = $1 AND narration = $2', [shop.entity, 'HC-08 ' + count + ' lines'])).rows[0].n);

(async () => {
  console.log('\n══ HC-08 · one journal of ' + COUNT + ' lines on real Postgres · ' + RUN + ' ══\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN + 'a', 'Big Journal', NOT_REGISTERED);
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    let first = null;

    await kase('HC-1', COUNT + ' lines post once, every line stored, line_no 1..' + COUNT + ', Dr = Cr = ' + COUNT / 2 + ' minor; timed', async () => {
      const started = Date.now();
      const reply = await post(shop, 'big', COUNT);
      const took = Date.now() - started;
      expect(reply.status === 200 && reply.b.ok === true && reply.b.entry_id, 'answer ' + said(reply).slice(0, 300));
      first = reply.b;
      const row = await stored(pg, shop, first.entry_id);
      expect(row.n === COUNT && row.distinct_nos === COUNT && row.first_no === 1 && row.last_no === COUNT, 'lines ' + JSON.stringify(row));
      expect(Number(row.dr) === COUNT / 2 && Number(row.cr) === COUNT / 2, 'totals Dr ' + row.dr + ' Cr ' + row.cr);
      expect((await entriesOf(pg, shop, COUNT)) === 1, 'one entry');
      console.log('   time ' + COUNT + ' lines: ' + took + ' ms');
      expect(took < BUDGET_MS, took + ' ms is over the ' + BUDGET_MS + ' ms budget');
      return took + ' ms';
    });

    await kase('HC-2', 'the same client_ref again replays: same entry_no and entry_id, still ' + COUNT + ' lines', async () => {
      const again = await post(shop, 'big', COUNT);
      expect(again.status === 200 && again.b.duplicate === true && again.b.entry_no === first.entry_no && again.b.entry_id === first.entry_id, 'replay ' + said(again).slice(0, 300));
      expect((await stored(pg, shop, first.entry_id)).n === COUNT, 'lines moved after the replay');
      return said(again).slice(0, 120);
    });

    await kase('HC-3', 'the other direction: a 2-line journal posts one entry with 2 lines', async () => {
      const small = await post(shop, 'small', 2);
      expect(small.status === 200 && small.b.ok === true, 'answer ' + said(small).slice(0, 300));
      expect((await stored(pg, shop, small.b.entry_id)).n === 2, 'two lines');
      return 'ok';
    });
  } finally {
    await pg.end();
  }
  finish('HC-08 journal of ' + COUNT + ' lines');
})().catch((e) => { console.error(e); process.exit(2); });
