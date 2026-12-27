'use strict';
/**
 * tests/books-returns-periods.realstack.cjs — requirement 17 on REAL Postgres: GET /returns?count= adds by_period, the last returns side by side. AU (IN, NZ, AE not written yet).
 *   RP-1 an open period's column is the return read alone · RP-2 a closed period nothing was posted into: boxes from the books, agreeing with the close (net 6,000 by hand: 10,000 collected - 4,000 paid)
 *   RP-3 the stored net one cent away from the worked one: no boxes, the stored net stands · RP-4 a GST-free sale posted into the closed period: no boxes, although the net did not move
 *   RP-5 the page's own answer is the same with and without count
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/books-returns-periods.realstack.cjs   LOCAL OR A NAMED SIT BOX ONLY (the harness refuses anything else)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'rp' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const said = (value) => JSON.stringify(value).slice(0, 900);
(async () => {
  console.log('\n══ GET /returns?count= on real Postgres · ' + RUN + ' ══\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await freshShop(RUN, 'Returns Periods', { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016' } });
    ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
    await pg.query("UPDATE books_setting SET enabled_at = '2025-07-02T05:00:00Z' WHERE entity_id = $1", [shop.entity]);
    const code = {};
    (await pg.query("SELECT role, code FROM ledger_account WHERE entity_id = $1 AND role IN ('cash','sales','gst_collected','gst_paid')", [shop.entity])).rows.forEach((row) => (code[row.role] = row.code));
    const journal = (lines, ref, date) => j('/api/books/events', { method: 'POST', token: shop.token, body: { event: { kind: 'journal', narration: 'GST ' + ref, date, lines, client_ref: RUN + ref } } });
    const read = async (query) => (await j('/api/books/returns?' + query, { token: shop.token })).b;
    ok(await journal([{ code: code.cash, dr_minor: 10000 }, { code: code.gst_collected, cr_minor: 10000 }], 'out', '2025-08-10'), 'GST collected');
    ok(await journal([{ code: code.gst_paid, dr_minor: 4000 }, { code: code.cash, cr_minor: 4000 }], 'in', '2025-08-10'), 'GST paid');
    ok(await journal([{ code: code.cash, dr_minor: 2000 }, { code: code.gst_collected, cr_minor: 2000 }], 'q2', '2025-11-10'), 'GST collected in Q2');
    const columns = async () => { const reply = await read('period=2025-Q2&count=2'); return ((reply.by_period || {}).columns) || []; };
    await kase('RP-1', 'an open period: its column is the return read alone', async () => {
      const [first, second] = await columns(), alone = await read('period=2025-Q2');
      expect(first && first.period === '2025-Q1' && second && second.period === '2025-Q2', said([first, second]));
      expect(second.lodged === null && second.net_minor === alone.net_minor && JSON.stringify(second.boxes) === JSON.stringify(alone.boxes), said(second));
      return said(second.net_minor);
    });
    ok(await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { fy: '2025-26', period: '2025-Q1' } }), 'gst close');
    await kase('RP-2', 'closed and untouched: net 6,000 from the close, boxes agree with the return read alone', async () => {
      const [first] = await columns(), alone = await read('period=2025-Q1');
      expect(first.boxes_note === 'agreed' && first.net_minor === 6000 && first.lodged && first.lodged.net_minor === 6000 && JSON.stringify(first.boxes) === JSON.stringify(alone.boxes), said(first));
      return said(first.lodged);
    });
    await kase('RP-3', 'the stored net one cent away: no boxes, the stored net stands', async () => {
      const set = (value) => pg.query("UPDATE journal_entry SET tax_close = jsonb_set(tax_close, '{answer,owed_before_payments_total_minor}', $2::jsonb) WHERE entity_id = $1 AND source_ref LIKE 'gstclose:%'", [shop.entity, String(value)]);
      await set(6001);
      const [first] = await columns();
      await set(6000);
      expect(first.boxes_note === 'changed' && first.boxes === null && first.net_minor === 6001, said(first));
      return said(first);
    });
    await kase('RP-4', 'a GST-free sale posted into the closed period: no boxes although the net is the same', async () => {
      ok(await journal([{ code: code.cash, dr_minor: 700 }, { code: code.sales, cr_minor: 700 }], 'late', '2025-09-20'), 'late sale');
      const [first] = await columns();
      expect(first.boxes_note === 'changed' && first.boxes === null && first.net_minor === 6000, said(first));
      return said(first);
    });
    await kase('RP-5', 'the page itself is the same with count', async () => {
      const bare = await read('period=2025-Q2'), counted = await read('period=2025-Q2&count=4');
      delete counted.by_period;
      expect(JSON.stringify(bare) === JSON.stringify(counted), said([bare.net_minor, counted.net_minor]));
      return said(bare.net_minor);
    });
  } finally { await pg.end(); }
  finish('GET /returns by period');
})().catch((e) => { console.error(e); process.exit(2); });
