'use strict';
/**
 * tests/a0-bas-close-quarter.realstack.cjs — A0-7 on REAL Postgres: a MONTHLY-BAS AU shop, FY26 closed, asks to close Q1 FY27 as a QUARTER.
 * HAND (AUD minor units): GST collected 100.00 on 2026-07-10 + 50.00 on 2026-08-10 + 30.00 on 2026-09-10, GST paid 20.00 on 2026-08-20 → Q1 owes 10000+5000+3000-2000 = 16000.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/a0-bas-close-quarter.realstack.cjs   (a named SIT box)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'bq' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const said = (r) => JSON.stringify([r.status, r.b]).slice(0, 700);
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'accrual', period: 'monthly' } };
/** a monthly-BAS shop whose FY26 is closed and whose Q1 FY27 holds the hand entries */
async function newShop(pg, tag) {
  const shop = await freshShop(RUN + tag, 'A0 quarter ' + tag, AU);
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  await pg.query("UPDATE books_setting SET enabled_at = '2025-07-02T05:00:00Z' WHERE entity_id = $1", [shop.entity]);
  const code = {};
  (await pg.query("SELECT role, code FROM ledger_account WHERE entity_id = $1 AND role IN ('cash','gst_collected','gst_paid')", [shop.entity])).rows.forEach((row) => (code[row.role] = row.code));
  for (let m = 1; m <= 12; m++) ok(await j('/api/books/periods/2025-26/' + m + '/lock', { method: 'POST', token: shop.token, body: { reason: 'month done' } }), 'lock ' + m);
  ok(await j('/api/books/year/2025-26/close', { method: 'POST', token: shop.token, body: { returns_lodged: true } }), 'FY26 close');
  for (const [date, out, paid, r] of [['2026-07-10', 10000, 0, 'a'], ['2026-08-10', 5000, 0, 'b'], ['2026-09-10', 3000, 0, 'c'], ['2026-08-20', 0, 2000, 'd']]) {
    const lines = out ? [{ code: code.cash, dr_minor: out }, { code: code.gst_collected, cr_minor: out }] : [{ code: code.gst_paid, dr_minor: paid }, { code: code.cash, cr_minor: paid }];
    ok(await j('/api/books/events', { method: 'POST', token: shop.token, body: { event: { kind: 'journal', narration: 'GST ' + r, date, lines, client_ref: RUN + tag + r } } }), 'journal ' + r);
  }
  return shop;
}
const periodOn = async (shop, frequency, day) => {
  const table = ok(await j('/api/books/returns?frequency=' + frequency + '&on=' + day, { token: shop.token }), frequency + ' table').b;
  const row = (table.periods || []).find((p) => p.start <= day && day <= p.end);
  expect(row, 'no ' + frequency + ' period holds ' + day + ' ' + JSON.stringify(table).slice(0, 300));
  return row;
};
(async () => {
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    await kase('BQ-1', 'a monthly shop closes Q1 FY27 as a quarter (nothing closed before)', async () => {
      const shop = await newShop(pg, 'a');
      const q1 = await periodOn(shop, 'quarterly', '2026-08-15');
      const r = await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: q1.period, frequency: 'quarterly' } });
      expect(r.status === 200 && r.b.ok !== false, said(r));
      expect(Number(r.b.owed_before_payments_total_minor) === 16000, 'hand 16000, got ' + said(r)); /* the closed figure = the hand figure */
      const back = await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: q1.period, frequency: 'quarterly' } });
      expect(back.status === 200 && Number(back.b.owed_before_payments_total_minor) === 16000, 'the same close again answers the carried figure: ' + said(back));
      return said(r);
    });
    await kase('BQ-2', 'the three monthly closes first, then the quarter (the A0 x1 order)', async () => {
      const shop = await newShop(pg, 'b');
      for (const day of ['2026-07-15', '2026-08-15', '2026-09-15']) {
        const m = await periodOn(shop, 'monthly', day);
        ok(await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: m.period, frequency: 'monthly', sweep: true, through: m.period } }), 'monthly ' + m.period);
      }
      const q1 = await periodOn(shop, 'quarterly', '2026-08-15');
      const r = await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: q1.period, frequency: 'quarterly' } });
      expect(r.status === 200 && Number(r.b.owed_before_payments_total_minor) === 16000, 'the quarter replays what the three months carried (hand 16000): ' + said(r));
      return said(r);
    });
    await kase('BQ-3', 'only July closed monthly, then the quarter: closes at the hand figure (set-off reads the ledger balances, so nothing is counted twice), never YEAR_CLOSED', async () => {
      const shop = await newShop(pg, 'c');
      const m = await periodOn(shop, 'monthly', '2026-07-15');
      ok(await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: m.period, frequency: 'monthly', sweep: true, through: m.period } }), 'monthly July');
      const q1 = await periodOn(shop, 'quarterly', '2026-08-15');
      const r = await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: q1.period, frequency: 'quarterly' } });
      expect(r.status === 200 && Number(r.b.owed_before_payments_total_minor) === 16000, said(r));
      return said(r);
    });
    await kase('BQ-4', 'July and August closed monthly, September open: the quarter is still closable (hand 16000)', async () => {
      const shop = await newShop(pg, 'd');
      for (const day of ['2026-07-15', '2026-08-15']) {
        const m = await periodOn(shop, 'monthly', day);
        ok(await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: m.period, frequency: 'monthly', sweep: true, through: m.period } }), 'monthly ' + m.period);
      }
      const q1 = await periodOn(shop, 'quarterly', '2026-08-15');
      const r = await j('/api/books/gst/close', { method: 'POST', token: shop.token, body: { period: q1.period, frequency: 'quarterly' } });
      expect(r.status === 200 && Number(r.b.owed_before_payments_total_minor) === 16000, said(r));
      return said(r);
    });
  } finally { await pg.end(); }
  finish('A0-7');
})().catch((e) => { console.error(e); process.exit(2); });
