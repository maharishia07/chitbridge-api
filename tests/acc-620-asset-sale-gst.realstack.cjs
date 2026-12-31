'use strict';
/**
 * tests/acc-620-asset-sale-gst.realstack.cjs - ACC-620 ON REAL POSTGRES through the real routes: selling a van posts its GST.
 * Fixture: a fresh AU shop, accrual, quarterly. A van that cost A$20,000.00 with A$12,000.00 depreciation, sold on 20 Aug 2026 for A$11,000.55 into the bank.
 * HAND FIGURES (written before the run; the owner said yes to the registered ones on 31 Dec 2026). GST inside = 11,000.55 / 11 = 1,000.05; book value 20,000.00 - 12,000.00 = 8,000.00.
 *   REGISTERED      nothing said about tax: refused, nothing posted. With the rate: GST 1,000.05, gain 11,000.55 - 1,000.05 - 8,000.00 = 2,000.50, BAS G1 11,000.55, 1A 1,000.05.
 *   NOT REGISTERED  no question, no GST, gain 11,000.55 - 8,000.00 = 3,000.55.
 *   NEVER SAID      the page asks, nothing posted.
 * Run: API_BASE=http://127.0.0.1:<port> TRUTH_DB=<owner url> node tests/acc-620-asset-sale-gst.realstack.cjs   (a named SIT box the lane booked; the harness refuses anything else)
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const { Client } = require('pg');
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;

const RUN = 'as' + (Date.now() % 1e9).toString(36).padStart(6, '0');
const AU = { country: 'AU', currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', particulars: { basis: 'accrual', period: 'quarterly' } };
const books = (token, path, body) => j('/api/books' + path, body === undefined ? { token } : { method: 'POST', token, body });
const SALE = { date: '2026-08-20', proceeds_minor: 1100055, into: 'bank' };
const boxOf = (answer, code) => { const row = (answer.boxes || []).find((b) => String(b.code) === code); return row ? Number(row.amount_minor != null ? row.amount_minor : row.value_minor) : 0; };

(async () => {
  console.log('\n== ACC-620 - selling an asset posts its GST - real Postgres - ' + RUN + ' ==\n');
  const pg = new Client({ connectionString: DB });
  await pg.connect();
  try {
    const shopWith = async (tag, tax) => {
      const shop = await freshShop(RUN + tag, 'Asset ' + tag, tax ? Object.assign({}, AU, { tax }) : AU);
      ok(await books(shop.token, '/enable', {}), 'books on');
      await pg.query("UPDATE books_setting SET enabled_at = '2026-01-02T05:00:00Z' WHERE entity_id = $1", [shop.entity]);
      return shop;
    };
    const van = async (shop) => {
      const made = ok(await books(shop.token, '/assets', { existing: true, name: 'Van', class: 'vehicles', cost_minor: 2000000, accumulated_minor: 1200000, date: '2025-01-15', client_ref: RUN + ':' + shop.entity }), 'the van').b;
      return made.asset.asset_id || made.asset.id;
    };
    const posted = async (shop, role) => Number((await pg.query('SELECT COALESCE(SUM(l.cr_minor - l.dr_minor), 0)::bigint AS net FROM journal_line l JOIN ledger_account a ON a.account_id = l.account_id AND a.entity_id = l.entity_id WHERE l.entity_id = $1 AND a.role = $2', [shop.entity, role])).rows[0].net);
    const bas = async (shop) => {
      const table = ok(await books(shop.token, '/returns?frequency=quarterly&on=' + SALE.date), 'periods').b;
      const period = (table.periods || []).find((p) => p.start <= SALE.date && SALE.date <= p.end);
      return ok(await books(shop.token, '/returns?frequency=quarterly&period=' + encodeURIComponent(period.period)), 'BAS').b;
    };

    await kase('AS-0', 'GET /assets says the tax a sale takes, or the form asks no GST and every sale with money is refused', async () => {
      const shop = await shopWith('g', { registered: true, number: '12345679016', scheme: 'regular' });
      await van(shop);
      const register = ok(await books(shop.token, '/assets'), 'the register').b;
      expect(register.sale_tax && register.sale_tax.state === 'collects' && Number(register.sale_tax.rate) === 10, 'sale_tax ' + JSON.stringify(register.sale_tax));
      return 'collects, 10';
    });

    await kase('AS-1','registered: nothing said is refused and nothing is posted; with the rate GST 1,000.05, gain 2,000.50, G1 11,000.55, 1A 1,000.05', async () => {
      const shop = await shopWith('r', { registered: true, number: '12345679016', scheme: 'regular' }), id = await van(shop);
      const bare = await books(shop.token, '/assets/' + id + '/dispose', SALE);
      expect(bare.status === 400 && await posted(shop, 'gst_collected') === 0, 'bare sale ' + bare.status);
      const sold = ok(await books(shop.token, '/assets/' + id + '/dispose', Object.assign({ tax_rate: '10' }, SALE)), 'sold').b;
      expect(sold.tax_minor === 100005 && sold.gain_minor === 200050, 'tax ' + sold.tax_minor + ' gain ' + sold.gain_minor + ', hand 100005/200050');
      const answer = await bas(shop);
      expect(boxOf(answer, 'G1') === 1100055 && boxOf(answer, '1A') === 100005, 'G1/1A ' + boxOf(answer, 'G1') + '/' + boxOf(answer, '1A') + ', hand 1100055/100005');
      return 'GST 1000.05, gain 2000.50, G1 11000.55';
    });

    await kase('AS-2', 'not registered: no question, no GST, gain 3,000.55', async () => {
      const shop = await shopWith('u', { registered: false }), id = await van(shop);
      ok(await books(shop.token, '/assets/' + id + '/dispose', SALE), 'sold');
      const tax = await posted(shop, 'gst_collected'), gain = await posted(shop, 'gain_on_disposal');
      expect(tax === 0 && gain === 300055, 'tax ' + tax + ' gain ' + gain + ', hand 0/300055');
      return 'no GST, gain 3000.55';
    });

    await kase('AS-3', 'never said whether registered: the page asks and nothing is posted', async () => {
      const shop = await shopWith('n', null), id = await van(shop);
      await pg.query('UPDATE entity_governance SET tax_registration = NULL WHERE entity_id = $1', [shop.entity]);
      await pg.query("UPDATE identities SET policy_flags = COALESCE(policy_flags, '{}'::jsonb) - 'gst_registration' WHERE identity_id = $1", [shop.entity]);
      const asked = await books(shop.token, '/assets/' + id + '/dispose', SALE);
      expect(asked.status === 409 && /registered for GST/i.test(JSON.stringify(asked.b)), 'answer ' + asked.status + ' ' + JSON.stringify(asked.b).slice(0, 200));
      expect(await posted(shop, 'gain_on_disposal') === 0, 'something was posted');
      return 'asked, nothing posted';
    });
  } finally {
    await pg.end();
  }
  finish();
})().catch((error) => { console.error(error); process.exit(1); });
