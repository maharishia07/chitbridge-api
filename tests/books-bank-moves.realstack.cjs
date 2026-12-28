'use strict';
/**
 * tests/books-bank-moves.realstack.cjs — requirement 17 on REAL Postgres: GET /trial-balance?count=&moves=bank gives each bank account's first balance, money in, money out and last balance, period by period.
 *   By hand (AUD, bank ledger): Jul-Sep 25 a sale 1,100.00 in and 440.00 out -> 0 · 1,100.00 · 440.00 · 660.00; Oct-Dec 25 220.00 in -> 660.00 · 220.00 · 0 · 880.00; Jan-Mar 26 nothing -> 880.00 · 0 · 0 · 880.00.
 *   BM-1 the figures · BM-2 the changes (money in -880.00, last balance +220.00 = 33.33%) · BM-3 without moves=bank the answer has no bank_moves and is otherwise the same · BM-4 a period still running has no change and says why
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/books-bank-moves.realstack.cjs   LOCAL OR A NAMED SIT BOX ONLY (the harness refuses anything else)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'bm' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const said = (value) => JSON.stringify(value).slice(0, 900);
(async () => {
  console.log('\n══ GET /trial-balance?count=&moves=bank on real Postgres · ' + RUN + ' ══\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN, 'Bank Moves', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016' } });
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    await pg.query("UPDATE books_setting SET enabled_at = '2025-06-30T15:00:00Z' WHERE entity_id = $1", [shop.entity]);
    const code = {};
    (await pg.query("SELECT role, code FROM ledger_account WHERE entity_id = $1 AND role IN ('bank','sales')", [shop.entity])).rows.forEach((row) => (code[row.role] = row.code));
    const spent = (await pg.query("SELECT code FROM ledger_account WHERE entity_id = $1 AND nature = 'expense' AND NOT is_group ORDER BY code LIMIT 1", [shop.entity])).rows[0].code;
    const post = async (lines, ref, date) => ok(await j('/api/books/events', { method: 'POST', token: shop.token, body: { event: { kind: 'journal', narration: 'bank ' + ref, date, lines, client_ref: RUN + ref } } }), ref);
    await post([{ code: code.bank, dr_minor: 110000 }, { code: code.sales, cr_minor: 110000 }], 'in1', '2025-08-10');
    await post([{ code: spent, dr_minor: 44000 }, { code: code.bank, cr_minor: 44000 }], 'out1', '2025-08-12');
    await post([{ code: code.bank, dr_minor: 22000 }, { code: code.sales, cr_minor: 22000 }], 'in2', '2025-11-10');
    const read = async (query) => ok(await j('/api/books/trial-balance?' + query, { token: shop.token }), query).b;
    const three = async () => (await read('asOf=2026-03-31&by=quarter&count=3&moves=bank')).bank_moves || {};
    const line = (moves, key) => ((moves.accounts || []).find((one) => String(one.code) === String(code.bank)) || { lines: [] }).lines.find((one) => one.key === key) || {};
    await kase('BM-1', 'the four figures of the three quarters', async () => {
      const moves = await three(), got = ['opening', 'in', 'out', 'closing'].map((key) => line(moves, key).figures_minor);
      expect(said(got) === said([[0, 66000, 88000], [110000, 22000, 0], [44000, 0, 0], [66000, 88000, 88000]]), said([got, moves.columns]));
      return said(got);
    });
    await kase('BM-2', 'the change from each quarter to the next', async () => {
      const moves = await three(), money = line(moves, 'in'), last = line(moves, 'closing');
      expect(money.change_minor[0] === null && money.change_minor[1] === -88000 && last.change_minor[1] === 22000 && last.change_bp[1] === 3333 && last.change_minor[2] === 0, said([money, last]));
      return said(last.change_minor);
    });
    await kase('BM-3', 'without moves=bank there is no bank_moves and nothing else differs', async () => {
      const bare = await read('asOf=2026-03-31&by=quarter&count=3'), asked = await read('asOf=2026-03-31&by=quarter&count=3&moves=bank');
      delete asked.bank_moves;
      expect(!bare.bank_moves && JSON.stringify(bare) === JSON.stringify(asked), said([Object.keys(bare), Object.keys(asked)]));
      return 'same';
    });
    await kase('BM-4', 'a quarter still running has no change and says why', async () => {
      const moves = (await read('by=quarter&count=2&moves=bank')).bank_moves || {}, now = (moves.columns || [])[1] || {};
      expect(now.partial && /still running/.test(now.change_why || '') && line(moves, 'closing').change_minor[1] === null, said([moves.columns, line(moves, 'closing')]));
      return said(now.change_why);
    });
    /* by hand: Oct-Dec unticked, Jan-Mar stands beside Jul-Sep: money in 1,100.00 -> 0 (-1,100.00), last balance 660.00 -> 880.00 (+220.00) */
    await kase('BM-5', 'a period unticked is not read, and the change is from the period shown before', async () => {
      const moves = (await read('asOf=2026-03-31&by=quarter&count=3&moves=bank&hide=2025-10-01')).bank_moves || {};
      expect((moves.columns || []).length === 2 && line(moves, 'in').change_minor[1] === -110000 && line(moves, 'closing').change_minor[1] === 22000, said([moves.columns, line(moves, 'in'), line(moves, 'closing')]));
      return said(moves.columns);
    });
  } finally { await pg.end(); }
  finish('GET /trial-balance bank money by period');
})().catch((e) => { console.error(e); process.exit(2); });
