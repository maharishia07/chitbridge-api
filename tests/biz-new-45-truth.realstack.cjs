'use strict';
/**
 * tests/biz-new-45-truth.realstack.cjs — BIZ-new-4 / BIZ-new-5 (business re-run 16 Dec 2026) on a REAL Postgres through the REAL routes/books.js (only the sign-in is a stand-in), on a PACK-SEEDED AU chart
 * (the shop's own ledger switch-on), with two role-less ledgers added as a move-in leaves them (lesson of #1880: never a hand-built chart alone).
 * HAND (made-up, A$ minor units; FY1 = 1 Jul 2025 - 30 Jun 2026): Gross Receipts (no role, in the pack's Sales group) 1000 + 2000 + 500 + 3000 + 1500 + 300 = 8300 ex GST; Sales (role) 600; Interest income (no role, other income group) 50;
 *   Cost of sales (no role, in the Purchases group) 700; Rent (no role, expense group) 400.
 *   GET /pl FY1: gross_profit sales 890000 · cost 70000 · gross 820000 (by role alone 60000 - 0); the Overview reads the same rows through the same helper (taggedFlat, pinned in tests/biz-new-45-posted-purchases.test.cjs).
 *   BAS 2026-Q1 (Jul-Sep 2026, GST-EXCLUSIVE G10 / G11 until 30 Sep 2026, reg-au G10_G11_ROWS), posted AFTER the move-in through POST /entries: Dr Rent 400.00 + Dr GST paid 40.00 / Cr bank 440.00 -> G11 40000, 1B 4000;
 *   the same shop posts Dr Wages-named role-less ledger 500.00 / Cr bank (no GST line) -> NOT in G11 (still 40000); a role-less rent with no GST line (200.00) -> not in G11.
 * It runs the SAME text the app runs: store.ledgerClassCodes, books-store-movedin.postedPurchaseLines, books-period.movementsBetween.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway migrated db> node tests/biz-new-45-truth.realstack.cjs   (no DATABASE_URL: skipped)
 */
if (!process.env.DATABASE_URL) { console.log('skipped: needs DATABASE_URL (cb_app on a throwaway migrated database)'); process.exit(0); }
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'biz_new_45_test_secret_at_least_32_chars_padding';
const path = require('path'), express = require('express');
const API = path.join(__dirname, '..');
const authPath = require.resolve(path.join(API, 'middleware', 'auth.js'));
const { query, withEntity } = require(path.join(API, 'db'));
const fakeAuth = (req, res, next) => { if (req.identity) return next(); try { req.identity = JSON.parse(String(req.headers['x-test-as'] || '')); } catch (_) { return res.status(401).json({ error: 'no test identity' }); } return next(); };
fakeAuth.entityOf = (req) => req.identity.parent_entity_id || req.identity.identity_id;
require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: fakeAuth };
const net = require(path.join(API, 'src', 'services', 'network'));
let pass = 0, fail = 0, base = '', owner = null;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 600) : '')); } };
const call = async (method, route, body) => {
  const res = await fetch(base + route, { method, headers: { 'x-test-as': JSON.stringify(owner), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let out = null; try { out = await res.json(); } catch (_) { out = null; }
  return { status: res.status, body: out };
};
(async () => {
  const RUN = 'bn45' + (Date.now() % 1e9).toString(36).padStart(6, '0');
  const { rows: [identity] } = await query(`INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id`, ['CB' + RUN, 'BIZ-new-45 rig ' + RUN, 'u' + RUN]);
  const SHOP = identity.identity_id; owner = { identity_id: SHOP, bridge_id: 'CB' + RUN, identity_type: 'entity', parent_entity_id: null, display_name: 'rig' };
  await net.nodeOf(SHOP, { ensure: true });
  await withEntity(SHOP, (c) => require(path.join(API, 'lib', 'country-setup.js')).save(c, SHOP, { country: 'AU', particulars: { period: 'quarterly', basis: 'accrual' }, currency: 'AUD', fy_start_month: 7, timezone: 'Australia/Sydney', tax: { registered: true, number: '12345679016', scheme: 'regular' }, source: { tax: 'typed' } }));
  const app = express(); app.use(require(path.join(API, 'lib', 'trips')).middleware()); app.use(express.json());
  app.use('/api/books', require(path.join(API, 'routes', 'books.js')));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    ok('the shop switches its ledger on (the pack chart)', (await call('POST', '/api/books/enable', {})).status === 200);
    const byRole = async (role) => (await withEntity(SHOP, (c) => c.query('SELECT account_id, code, parent_id FROM ledger_account WHERE entity_id = $1 AND role = $2 AND is_group IS NOT TRUE LIMIT 1', [SHOP, role]))).rows[0];
    const bank = await byRole('bank'), sales = await byRole('sales'), purchases = await byRole('purchases'), gstC = await byRole('gst_collected'), gstP = await byRole('gst_paid');
    ok('the pack chart holds bank, sales, purchases and both GST ledgers', !!(bank && sales && purchases && gstC && gstP), JSON.stringify([bank, sales, purchases, gstC, gstP]));
    const expGroup = (await withEntity(SHOP, (c) => c.query("SELECT parent_id FROM ledger_account WHERE entity_id = $1 AND nature = 'expense' AND role IS NOT NULL AND role <> ALL($2::text[]) AND parent_id IS NOT NULL AND parent_id <> $3 LIMIT 1", [SHOP, ['purchases'], purchases.parent_id]))).rows[0];
    const add = async (code, name, nature, parent) => withEntity(SHOP, (c) => c.query('INSERT INTO ledger_account (account_id, entity_id, code, name, nature, role, parent_id, is_group) VALUES (gen_random_uuid(), $1, $2, $3, $4, NULL, $5, false)', [SHOP, code, name, nature, parent || null]));
    const other = (await withEntity(SHOP, (c) => c.query("SELECT parent_id FROM ledger_account WHERE entity_id = $1 AND nature = 'income' AND role IS NOT NULL AND role NOT LIKE 'sales%' AND parent_id IS NOT NULL AND parent_id <> $2 LIMIT 1", [SHOP, sales.parent_id]))).rows[0];
    await add('4990', 'Gross Receipts', 'income', sales.parent_id); await add('4991', 'Interest income', 'income', other && other.parent_id);
    await add('5990', 'Cost of sales', 'expense', purchases.parent_id); await add('6990', 'Rent or Lease', 'expense', expGroup && expGroup.parent_id); await add('6991', 'Wages and Salaries', 'expense', expGroup && expGroup.parent_id);
    const post = async (date, id, lines) => { const r = await call('POST', '/api/books/entries', { date, narration: 'bn45 ' + id, client_ref: RUN + '-' + id, lines: lines.map(([code, dr, cr]) => ({ code, dr_minor: dr, cr_minor: cr })) }); if (r.status !== 200 && r.status !== 201) console.log('   post ' + id + ' -> ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 200)); return r; };
    const B = bank.code, GR = '4990', GC = gstC.code, GP = gstP.code;
    await post('2025-08-10', 'J1', [[B, 110000, 0], [GR, 0, 100000], [GC, 0, 10000]]);
    await post('2025-11-20', 'J2', [[B, 220000, 0], [GR, 0, 200000], [GC, 0, 20000]]);
    await post('2025-12-20', 'J3', [[B, 55000, 0], [GR, 0, 50000], [GC, 0, 5000]]);
    await post('2026-02-15', 'J4', [[B, 330000, 0], [GR, 0, 300000], [GC, 0, 30000]]);
    await post('2025-10-12', 'J6', [[B, 66000, 0], [sales.code, 0, 60000], [GC, 0, 6000]]);
    await post('2025-10-30', 'J7', [[B, 5000, 0], ['4991', 0, 5000]]);
    await post('2025-09-15', 'J8', [['5990', 70000, 0], [B, 0, 70000]]);
    await post('2025-09-05', 'J5', [['6990', 40000, 0], [B, 0, 40000]]);
    await post('2026-05-05', 'J11', [[B, 165000, 0], [GR, 0, 150000], [GC, 0, 15000]]);
    await post('2026-05-20', 'J12', [[B, 33000, 0], [GR, 0, 30000], [GC, 0, 3000]]);
    const pl = (await call('GET', '/api/books/pl?from=2025-07-01&to=2026-06-30&compare=none')).body || {}, gp = pl.gross_profit || {};
    ok('GET /pl gross_profit: sales 8,900.00 · cost 700.00 · gross 8,200.00 (by role alone 600.00 / 0)', gp.sales_minor === 890000 && gp.cost_of_sales_minor === 70000 && gp.gross_profit_minor === 820000, JSON.stringify(gp));
    await post('2026-09-10', 'P3', [['6990', 40000, 0], [GP, 4000, 0], [B, 0, 44000]]);
    await post('2026-09-12', 'W1', [['6991', 50000, 0], [B, 0, 50000]]);
    await post('2026-09-14', 'R2', [['6990', 20000, 0], [B, 0, 20000]]);
    const ret = (await call('GET', '/api/books/returns?period=2026-Q1&simpler=0')).body || {}, box = (code) => ((ret.boxes || []).find((x) => x.code === code) || {}).amount_minor;
    ok('BAS 2026-Q1: G11 = 400.00 (the posted rent with a GST line; wages and the no-GST rent are not) and 1B = 40.00', box('G11') === 40000 && box('1B') === 4000, JSON.stringify((ret.boxes || []).map((x) => [x.code, x.amount_minor, x.tax_minor])));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
