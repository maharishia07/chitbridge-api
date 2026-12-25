'use strict';
/**
 * tests/asset-register-agrees.realstack.cjs - ACC-593 ON REAL POSTGRES through the real routes: the asset register agrees with the ledger.
 * Fixture: one fresh AU shop registered for GST and one fresh AU shop not registered. Each adds a van by hand with a bill of 22,000.00, GST inside.
 * HAND FIGURES (written before the run): registered: register cost 2,000,000 minor (GST 2,000.00 claimed) · not registered: 2,200,000 minor.
 *   GET /assets says agrees: true for the row in both shops (the register's cost is the ledger's debit).
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url>, on a named SIT box the lane booked (the harness refuses anything else).
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const H = require('./lib/truth-harness.cjs');
const { j, ok, expect, freshShop, finish, kase } = H;

const RUN = 'as' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = (tax) => ({ country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax, particulars: { basis: 'accrual', period: 'monthly' } });
const klass = require('../lib/reg-au').depreciation.assetClasses[0].class;
const BILL = { supplier_gstin: '98765432122', my_gstin: '12345679016', price_includes_tax: true, lines: [{ name: 'Van', qty: 1, unit_price: 22000, gst_rate: 10 }] };

/** one shop: the books on, a van added by hand, then the register read back → what the row says */
async function vanOf(shop, ref) {
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  ok(await j('/api/books/assets', { method: 'POST', token: shop.token, body: { name: 'Van', class: klass, date: '2026-10-05', how: 'bank', bill: BILL, client_ref: ref } }), 'van');
  /* the register row's own cost, then the books' figure for its class beside the register's (net_block) */
  const book = ok(await j('/api/books/assets', { token: shop.token }), 'register').b;
  const row = (book.assets || [])[0] || {}, block = (book.net_block || [])[0] || {};
  return JSON.stringify([row.cost_minor, block.ledger_cost_minor, block.agrees]);
}

(async () => {
  console.log('\n== ACC-593 - the asset register agrees with the ledger - real Postgres - ' + RUN + ' ==\n');
  try {
    const shops = [
      ['ACC593-reg', 'registered', await freshShop(RUN, 'Registered', AU({ registered: true, number: '12345679016', scheme: 'regular' })), 2000000],
      ['ACC593-unreg', 'not registered', await freshShop(RUN + 'n', 'Unregistered', AU({ registered: false })), 2200000]
    ];
    for (const [id, word, shop, cost] of shops) {
      await kase(id, word + ': the register cost is the ledger cost and the register agrees', async () => {
        const seen = await vanOf(shop, RUN + id);
        expect(seen === JSON.stringify([cost, cost, true]), 'register cost, ledger cost, agrees: ' + seen);
        return seen;
      });
    }
  } finally {
    finish('asset-register-agrees');
  }
})().catch((e) => { console.log('crash ' + String((e && e.stack) || e).slice(0, 900)); process.exitCode = 1; });
