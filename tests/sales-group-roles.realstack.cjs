'use strict';
/**
 * tests/sales-group-roles.realstack.cjs — walk 16 Dec 2026: a moved-in "Gross Receipts" (no role, in the Sales group) is Sales in every SQL reader, on a REAL Postgres as cb_app (RLS on).
 * HAND (made-up, AUD minor; the shop's year starts 1 Jul 2026, today 10 Dec 2026):
 *   ledgers: Sales (role sales) · Gross Receipts (no role, income, Sales group) · Insurance Recoveries (no role, income, OTHER income group) · Misc fee (no role, EXPENSE, Sales group) · Old (no role, income, no parent) · a role-less sub-group head in the Sales group
 *   this year (1 Jul..10 Dec 2026): Sales 100000 + Gross Receipts 64950 (a hand journal, as the move-in posts) = 164950; last year (1 Jul..10 Dec 2025): Gross Receipts 30000, Insurance Recoveries 1200 → 30000
 *   Sales by role alone read 100000 this year and 0 last year (the finding); the group rule reads 164950 and 30000. A Xero-like shop with no role-less Sales ledger reads the same as before.
 * It runs the SAME text the app runs: books-store.YOY_STATEMENT, books-store-sql.salesLedgerSql over the month rows, books-day-sales.COLUMN, books-store.salesLedgerCodes, inRolesSql with a quote in a role.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway migrated db> node tests/sales-group-roles.realstack.cjs   (no DATABASE_URL: skipped)
 */
if (!process.env.DATABASE_URL) { console.log('skipped: needs DATABASE_URL (a throwaway migrated database)'); process.exit(0); }
process.env.NODE_ENV = 'test';
const crypto = require('crypto'), { Client } = require('pg');
const S = require('../lib/books-store'), Sql = require('../lib/books-store-sql'), DaySales = require('../lib/books-day-sales');
const uuid = () => crypto.randomUUID();
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + String(why).slice(0, 600) : '')); } };
(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  const shops = [];
  async function shop(withRoleLess) {
    const E = uuid(), id = {}; shops.push(E);
    await c.query("SELECT set_config('app.current_entity', $1, false)", [E]);
    const acct = async (key, role, nature, parent, group) => { id[key] = uuid(); await c.query('INSERT INTO ledger_account (account_id, entity_id, code, name, nature, role, parent_id, is_group) VALUES ($1,$2,$3,$3,$4,$5,$6,$7)', [id[key], E, key, nature, role, parent ? id[parent] : null, !!group]); };
    await acct('SALESG', null, 'income', null, true); await acct('OTHG', null, 'income', null, true);
    await acct('SAL', 'sales', 'income', 'SALESG'); await acct('CASH', 'cash', 'asset', null);
    await acct('INS', null, 'income', 'OTHG');
    await acct('COGG', null, 'expense', null, true); await acct('EXPG', null, 'expense', null, true); await acct('PUR', 'purchases', 'expense', 'COGG'); /* the cost-of-sales group (BIZ-new-3) and an ordinary expense group */
    if (withRoleLess) { await acct('DIRECT', null, 'expense', 'COGG'); await acct('RENT', null, 'expense', 'EXPG'); await acct('COGINC', null, 'income', 'COGG'); }
    if (withRoleLess) { await acct('GR', null, 'income', 'SALESG'); await acct('FEE', null, 'expense', 'SALESG'); await acct('OLD', null, 'income', null); await acct('SUBG', null, 'income', 'SALESG', true); }
    let n = 0;
    const entry = async (day, lines) => {
      const eid = uuid(); n++;
      await c.query('BEGIN');
      await c.query('INSERT INTO journal_entry (entry_id, entity_id, entry_no, posting_date, fiscal_year, period, event_type, currency, total_minor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [eid, E, 'T' + n, day, 'FY' + day.slice(0, 4), Number(day.slice(5, 7)), 'manual', 'AUD', 1]);
      let i = 0; for (const [key, dr, cr] of lines) await c.query('INSERT INTO journal_line (entry_id, entity_id, line_no, account_id, dr_minor, cr_minor, currency) VALUES ($1,$2,$3,$4,$5,$6,$7)', [eid, E, ++i, id[key], dr, cr, 'AUD']);
      await c.query('COMMIT');
    };
    await entry('2026-08-01', [['CASH', 100000, 0], ['SAL', 0, 100000]]);
    if (withRoleLess) await entry('2026-09-01', [['CASH', 64950, 0], ['GR', 0, 64950]]);
    if (withRoleLess) await entry('2025-09-01', [['CASH', 30000, 0], ['GR', 0, 30000]]);
    await entry('2025-10-01', [['CASH', 1200, 0], ['INS', 0, 1200]]);
    for (const [key, dr, cr] of [['SAL', 0, 100000], ['INS', 0, 1200]].concat(withRoleLess ? [['GR', 0, 64950], ['FEE', 500, 0], ['OLD', 0, 7]] : []))
      await c.query("INSERT INTO account_balance (entity_id, account_id, party_key, currency, fiscal_year, period, dr_minor, cr_minor, line_count) VALUES ($1,$2,'00000000-0000-0000-0000-000000000000','AUD','FY2026',8,$3,$4,1)", [E, id[key], dr, cr]);
    return { E, id };
  }
  try {
    const A = await shop(true), X = await shop(false);
    const yoy = async (E) => { await c.query("SELECT set_config('app.current_entity', $1, false)", [E]); const r = (await c.query(S.YOY_STATEMENT, [E, '2026-07-01', '2026-12-10', '2025-07-01', '2025-12-10'])).rows[0]; return [Number(r.sales_ytd_minor), Number(r.sales_prev_ytd_minor)]; };
    ok('moved-in shop: sales this year 164950 and last year 30000 (the group rule; by role alone 100000 and 0)', JSON.stringify(await yoy(A.E)) === '[164950,30000]', JSON.stringify(await yoy(A.E)));
    ok('Xero-like shop (no role-less Sales ledger, other income apart): 100000 and 0, as before', JSON.stringify(await yoy(X.E)) === '[100000,0]', JSON.stringify(await yoy(X.E)));
    await c.query("SELECT set_config('app.current_entity', $1, false)", [A.E]);
    const codes = (await S.ledgerClassCodes(c, A.E)).sales;
    ok('the Sales codes: SAL and GR only (not the other-income INS, the expense FEE, the parentless OLD, the sub-group head SUBG)', [...codes].sort().join() === 'GR,SAL', [...codes].join());
    const cost = (await S.ledgerClassCodes(c, A.E)).cost, costX = (await (async () => { await c.query("SELECT set_config('app.current_entity', $1, false)", [X.E]); return S.ledgerClassCodes(c, X.E); })()).cost;
    ok('the cost-of-sales codes: PUR (role) and DIRECT (role-less expense in its group) only, not RENT (another group) and not COGINC (income)', [...cost].sort().join() === 'DIRECT,PUR', [...cost].join());
    ok('Xero-like shop: cost codes PUR only, as before', [...costX].join() === 'PUR', [...costX].join());
    await c.query("SELECT set_config('app.current_entity', $1, false)", [A.E]);
    const months = (await c.query(`SELECT COALESCE(sum(CASE WHEN ${Sql.salesLedgerSql('ab', '$1::uuid')} THEN ab.cr_minor - ab.dr_minor ELSE 0 END), 0)::bigint AS sales FROM (${S.accountMonthRowsSql('$1::uuid')}) ab`, [A.E])).rows[0];
    ok('the practice month sum (the same predicate over the month rows): 100000 + 64950 = 164950', Number(months.sales) === 164950, JSON.stringify(months));
    const day = (await c.query(`SELECT 1 AS one ${DaySales.COLUMN}`, [A.E, '2025-01-01', '2026-12-31'])).rows[0];
    const byDay = DaySales.byDay(day.sales_by_day);
    ok('the Day book per day: 1 Aug 100000 · 1 Sep 64950 · 1 Sep 2025 30000, no 1 Oct 2025 (other income)', byDay['2026-08-01'] === 100000 && byDay['2026-09-01'] === 64950 && byDay['2025-09-01'] === 30000 && byDay['2025-10-01'] === undefined, JSON.stringify(byDay));
    const quote = await c.query(`SELECT count(*)::int AS n FROM ledger_account la WHERE la.entity_id = $1 AND ${Sql.inRolesSql('la', '$1', ["o'x", 'cash'])}`, [A.E]);
    ok('inRolesSql with a quote in a role still runs and finds the cash ledger', quote.rows[0].n === 1, JSON.stringify(quote.rows));
  } finally {
    for (const E of shops) {
      await c.query("SELECT set_config('app.current_entity', $1, false)", [E]).catch(() => {});
      for (const table of ['journal_line', 'journal_entry', 'account_balance']) await c.query('DELETE FROM ' + table + ' WHERE entity_id = $1', [E]).catch(() => {});
      await c.query('UPDATE ledger_account SET parent_id = NULL WHERE entity_id = $1', [E]).catch(() => {});
      await c.query('DELETE FROM ledger_account WHERE entity_id = $1', [E]).catch(() => {});
    }
    await c.end();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
