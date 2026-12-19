'use strict';
/**
 * tests/practice-profit-tile.realstack.cjs - laneProfitTile1211 (the owner 11 Dec 2026: the firm's practice PROFIT tile reads the SAME profit as the P&L).
 * On REAL Postgres as cb_app (RLS on): the practice statement's profit_quarter_minor against HAND figures, on shops that plant what the P&L counts differently from a nature-only sum:
 *   A  income 10,000 (Revenue) · expense 3,000 (Other expenses) · an ASSET-natured account on the P&L line "Cost of sales" 2,000  → the P&L profit is 5,000 (the engine counts every non-income account on a pl line);
 *      the old nature='expense' sum said 7,000.
 *   B  the same, plus an income-natured account on the balance-sheet line "Trade and other payables" 4,000 and an expense-natured one on "Cash and cash equivalents" 1,500 (neither is in the P&L) → 5,000 (a nature-only sum says 9,500).
 *   C  accounts with no stored line (null): the nature decides → income 6,000 less expense 1,000 = 5,000.
 * Fails when plIncomeSql / plExpenseSql are put back to a nature-only sum. Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway migrated db> node tests/practice-profit-tile.realstack.cjs   (no DATABASE_URL: skipped)
 * OWNS      the hand-figure check of the tile       CARD  14-accounting/statements-tb-pandl-bs-party-statement
 */
if (!process.env.DATABASE_URL) { console.log('skipped: needs DATABASE_URL (a throwaway migrated database)'); process.exit(0); }
process.env.NODE_ENV = 'test';
const crypto = require('crypto'), { Client } = require('pg');
const practice = require('../lib/books-practice');
const { CASH_ROLES } = require('../lib/cash-roles');
const uuid = () => crypto.randomUUID();
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + String(why).slice(0, 600) : '')); } };
const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const pad = (n) => String(n).padStart(2, '0');
const lastDay = (m) => new Date(Date.UTC(2026, m, 0)).getUTCDate();
const TODAY = '2026-11-15'; /* the quarter is October to December: periods 10 and 11 are in it */
(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  const as = (E) => c.query("SELECT set_config('app.current_entity', $1, false)", [E]);
  /** one shop: accounts [key, nature, sch3_line|null], balance rows [key, period, dr, cr] */
  async function shop(accounts, rows) {
    const E = uuid(), ids = {};
    await as(E);
    for (const [key, nature, line] of accounts) { ids[key] = uuid(); await c.query('INSERT INTO ledger_account (account_id, entity_id, code, name, nature, sch3_line) VALUES ($1,$2,$3,$3,$4,$5)', [ids[key], E, key, nature, line]); }
    for (const m of [0].concat(MONTHS)) {
      const start = m === 0 ? '2026-01-01' : '2026-' + pad(m) + '-01', end = m === 0 ? '2026-01-01' : '2026-' + pad(m) + '-' + lastDay(m);
      await c.query("INSERT INTO fiscal_period (entity_id, fiscal_year, period, start_date, end_date) VALUES ($1,'FY2026',$2,$3,$4)", [E, m, start, end]);
    }
    for (const [key, period, dr, cr] of rows) await c.query("INSERT INTO account_balance (entity_id, account_id, party_key, currency, fiscal_year, period, dr_minor, cr_minor, line_count) VALUES ($1,$2,'00000000-0000-0000-0000-000000000000','AUD','FY2026',$3,$4,$5,1)", [E, ids[key], period, dr, cr]);
    return E;
  }
  const profitOf = async (E) => { await as(E); return Number((await c.query(practice.statement(CASH_ROLES, false), [E, TODAY, '2000-01-01T00:00:00Z', TODAY])).rows[0].profit_quarter_minor); };
  try {
    const base = [['REV', 'income', 'Revenue'], ['OTH', 'expense', 'Other expenses'], ['COS', 'asset', 'Cost of sales']];
    const baseRows = [['REV', 10, 0, 10000], ['OTH', 10, 3000, 0], ['COS', 11, 2000, 0]];
    const A = await shop(base, baseRows);
    ok('A: income 10,000 less expense 3,000 less 2,000 on an asset-natured account of a P&L line = 5,000 (not 7,000)', (await profitOf(A)) === 5000, 'got ' + (await profitOf(A)));
    const B = await shop(base.concat([['PAY', 'income', 'Trade and other payables'], ['CSH', 'expense', 'Cash and cash equivalents']]), baseRows.concat([['PAY', 10, 0, 4000], ['CSH', 11, 1500, 0]]));
    ok('B: an income-natured account on a balance-sheet line and an expense-natured one on another are not in the profit = 5,000 (a nature-only sum says 9,500)', (await profitOf(B)) === 5000, 'got ' + (await profitOf(B)));
    const C = await shop([['I', 'income', null], ['X', 'expense', null], ['A1', 'asset', null]], [['I', 10, 0, 6000], ['X', 11, 1000, 0], ['A1', 11, 9999, 0]]);
    ok('C: accounts with no stored line follow their nature (income 6,000 less expense 1,000 = 5,000; an unlined asset is not profit)', (await profitOf(C)) === 5000, 'got ' + (await profitOf(C)));
  } finally { await c.end(); }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
