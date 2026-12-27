'use strict';
/**
 * tests/rep-96-tb-from.realstack.cjs — REP-96 on REAL Postgres: GET /trial-balance?asOf&from says opening, debit, credit and closing.
 * HAND (AUD minor units, FY from 1 July). Before the year: 15 Jun cash 80000 / sales. July: cash 500000 / capital.
 * August: cash 10000 / sales · rent 4000 / cash · GST paid 700 / cash, and back again.
 * From 1 Aug to 31 Aug: cash opening 580000 Dr, debit 10700, credit 4700, closing 586000; capital opening 500000 Cr; retained earnings opening 80000 Cr;
 * sales credit 10000; rent debit 4000; GST paid 700 / 700, closing nil (keeps its line). Totals 580000 · 580000 · 15400 · 15400 · 590000 · 590000.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/rep-96-tb-from.realstack.cjs   (a named SIT box)
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const RUN = 'tb' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, particulars: { basis: 'accrual', period: 'monthly' } };
const SIX = ['opening_dr_minor', 'opening_cr_minor', 'period_dr_minor', 'period_cr_minor', 'dr_minor', 'cr_minor'];
const said = (answer) => JSON.stringify([answer.status, answer.b]).slice(0, 900);

async function newShop(pg) {
  const shop = await freshShop(RUN, 'REP96', AU);
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  await pg.query("UPDATE books_setting SET enabled_at = '2025-07-02T05:00:00Z' WHERE entity_id = $1", [shop.entity]);
  const accounts = (await pg.query('SELECT code, role, nature FROM ledger_account WHERE entity_id = $1 ORDER BY code', [shop.entity])).rows;
  const byRole = (role) => (accounts.find((row) => row.role === role) || {}).code;
  const code = { cash: byRole('cash'), capital: byRole('capital'), sales: byRole('sales'), gst: byRole('gst_paid'), rent: byRole('rent') || accounts.find((row) => row.nature === 'expense').code };
  Object.keys(code).forEach((key) => expect(code[key], 'no ledger for ' + key + ' in ' + JSON.stringify(accounts.map((row) => row.role))));
  const entries = [['2026-06-15', 'cash', 'sales', 80000], ['2026-07-10', 'cash', 'capital', 500000], ['2026-08-05', 'cash', 'sales', 10000], ['2026-08-20', 'rent', 'cash', 4000], ['2026-08-25', 'gst', 'cash', 700], ['2026-08-26', 'cash', 'gst', 700]];
  for (const [at, entry] of entries.entries()) {
    const [date, debit, credit, minor] = entry;
    const lines = [{ code: code[debit], dr_minor: minor }, { code: code[credit], cr_minor: minor }];
    ok(await j('/api/books/events', { method: 'POST', token: shop.token, body: { event: { kind: 'journal', narration: 'REP96 ' + at, date, lines, client_ref: RUN + at } } }), 'journal ' + at);
  }
  return Object.assign(shop, { code });
}
const sixOf = (answer, code) => {
  const row = answer.rows.find((item) => String(item.code) === String(code));
  return row ? SIX.map((key) => row[key]) : null;
};
const same = (got, want, what) => expect(JSON.stringify(got) === JSON.stringify(want), what + ': want ' + JSON.stringify(want) + ' got ' + JSON.stringify(got));

(async () => {
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shop = await newShop(pg);
    const read = (query) => j('/api/books/trial-balance?' + query, { token: shop.token });
    await kase('TB-1', 'opening, debit, credit and closing by hand, the nil account kept, the carried profit on retained earnings', async () => {
      const answer = ok(await read('asOf=2026-08-31&from=2026-08-01'), 'trial balance').b;
      same(sixOf(answer, shop.code.cash), [580000, 0, 10700, 4700, 586000, 0], 'cash');
      same(sixOf(answer, shop.code.capital), [0, 500000, 0, 0, 0, 500000], 'capital');
      same(sixOf(answer, shop.code.sales), [0, 0, 0, 10000, 0, 10000], 'sales');
      same(sixOf(answer, shop.code.rent), [0, 0, 4000, 0, 4000, 0], 'rent');
      same(sixOf(answer, shop.code.gst), [0, 0, 700, 700, 0, 0], 'GST paid, back to nil');
      const retained = answer.rows.find((row) => row.carried);
      expect(retained, 'no carried line: ' + JSON.stringify(answer.rows).slice(0, 600));
      same(SIX.map((key) => retained[key]), [0, 80000, 0, 0, 0, 80000], 'retained earnings');
      same([retained.carried.profit_minor, retained.carried.retained_minor], [80000, 80000], 'carried');
      same(['total_opening_dr_minor', 'total_opening_cr_minor', 'total_period_dr_minor', 'total_period_cr_minor', 'total_dr_minor', 'total_cr_minor'].map((key) => answer[key]), [580000, 580000, 15400, 15400, 590000, 590000], 'totals');
      return JSON.stringify(answer.total_period_dr_minor);
    });
    await kase('TB-2', 'from the first day of the year the opening is what was carried in', async () => {
      const answer = ok(await read('asOf=2026-08-31&from=2026-07-01'), 'trial balance').b;
      same(sixOf(answer, shop.code.cash), [80000, 0, 510700, 4700, 586000, 0], 'cash');
      same(sixOf(answer, shop.code.sales), [0, 0, 0, 10000, 0, 10000], 'sales opens at nil');
      return '';
    });
    await kase('TB-3', 'without from the answer has none of the new keys and the same closing figures', async () => {
      const plain = ok(await read('asOf=2026-08-31'), 'trial balance').b;
      expect(!('total_opening_dr_minor' in plain) && plain.rows.every((row) => !('opening_dr_minor' in row) && !row.carried), said({ status: 200, b: plain }));
      same([plain.total_dr_minor, plain.total_cr_minor], [590000, 590000], 'closing totals');
      expect(!plain.rows.some((row) => String(row.code) === String(shop.code.gst)), 'a nil account is not listed without from');
      /* every old key of the plain answer, one by one, against the answer with from: the new columns change none of them */
      const wide = ok(await read('asOf=2026-08-31&from=2026-08-01'), 'trial balance with from').b;
      expect(plain.can_open_from === true && wide.can_open_from === true, 'the server says it takes from');
      Object.keys(plain).filter((key) => key !== 'rows').forEach((key) => same(wide[key], plain[key], key));
      plain.rows.forEach((row) => {
        const other = wide.rows.find((item) => String(item.code) === String(row.code));
        expect(other, 'the row is missing with from: ' + row.code);
        Object.keys(row).forEach((key) => same(other[key], row[key], row.code + ' ' + key));
      });
      return '';
    });
    await kase('TB-4', 'a first day in another year, or after the day read, is refused in words', async () => {
      for (const from of ['2026-06-30', '2026-09-01']) {
        const answer = await read('asOf=2026-08-31&from=' + from);
        expect(answer.status === 400, said(answer));
      }
      return '';
    });
  } finally {
    await pg.end();
  }
  finish();
})();
