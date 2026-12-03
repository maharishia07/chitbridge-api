'use strict';
/**
 * tests/practice-over60.realstack.cjs - O60 (bizp1, 1 Dec 2026): the practice statement (lib/books-practice.statement, the SQL the practice list runs per client) on REAL Postgres as cb_app, RLS on.
 * The unit test (tests/practice-over60.test.cjs) feeds the figures a stub row; nothing ran the changed SQL. This runs it: the `terms` column (the shop default from books_setting.terms and each customer's own credit_days
 * from customer_list) and the open items (books-open-items.rowsSql over party_item) come OUT OF POSTGRES, then lib/books-practice.figuresOf reads them through the ONE due reader (finance-terms.daysReaderOf), exactly as practice() does.
 * Harness of tests/practice-sums-differential.realstack.cjs (a pg Client as cb_app, set_config('app.current_entity'), throwaway entities, the real statement text); identities as tests/bank-rec-seats.realstack.cjs.
 * HAND CASE = the one in tests/practice-over60.test.cjs, today 2026-11-30, one customer, no stored due date unless said, minor units:
 *   B1 2026-07-31 100.00 (10000) - B2 2026-08-31 200.00 (20000) - B3 2026-09-15 300.00 (30000) - B4 2026-08-15 400.00 (40000, DISPUTED: a status row). Total owed 100000.
 *   A) the shop's terms say 30 days, customer has none: over 60 = 70000, disputed 40000, share 70.0.
 *   B) no terms anywhere (books_setting.terms NULL, customer NULL): the bill date, all four over 60 = 100000, disputed 40000, share 100.0.
 *   C) the shop 30 days, the customer's OWN 60 days: over 60 = 10000, disputed 0, share 10.0.   (FAILS if the statement drops the credit days column: it would read 70000.)
 *   D) as A, B1 carries its own stored due date 2026-11-20: over 60 = 60000, disputed 40000, share 60.0.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway migrated db> node tests/practice-over60.realstack.cjs   (no DATABASE_URL: skipped)   CARD 16-finance/collections-and-dues
 */
if (!process.env.DATABASE_URL) { console.log('skipped: needs DATABASE_URL (a throwaway migrated database)'); process.exit(0); }
process.env.NODE_ENV = 'test';
const crypto = require('crypto'), { Client } = require('pg');
const practice = require('../lib/books-practice');
const { CASH_ROLES } = require('../lib/cash-roles');
const uuid = () => crypto.randomUUID();
const RUN = 'o6' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const TODAY = '2026-11-30';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + String(why).slice(0, 900) : '')); } };
const BILLS = [['B1', '2026-07-31', 10000], ['B2', '2026-08-31', 20000], ['B3', '2026-09-15', 30000], ['B4', '2026-08-15', 40000]];
const key = (f) => JSON.stringify([f.receivables_over60_minor, f.receivables_over60_disputed_minor, f.receivables_over60_share_pct]);
(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  const as = (E) => c.query("SELECT set_config('app.current_entity', $1, false)", [E]);
  const identity = async (tag, name) => (await as('') && await c.query("INSERT INTO identities (bridge_id, display_name, identity_type, country, currency_code, user_id) VALUES ($1, $2, 'entity', 'AU', 'AUD', $3) RETURNING identity_id", ['CB' + RUN + tag, name + ' ' + tag + ' ' + RUN, ('CB' + RUN + tag).toLowerCase()])).rows[0].identity_id;
  /** one shop with one customer and the four bills, B4 disputed: shopTerms = books_setting.terms (null = none), customerDays = customer_list.credit_days (null = none), b1Due = B1's own stored due date */
  async function shop(tag, shopTerms, customerDays, b1Due) {
    const E = await identity(tag + 's', 'O60 shop'), customer = await identity(tag + 'c', 'O60 customer'), account = uuid();
    await as(E);
    await c.query('INSERT INTO books_setting (entity_id, enabled, fy_start_month, functional_currency, country, terms) VALUES ($1, true, 1, $2, $3, $4)', [E, 'AUD', 'AU', shopTerms ? JSON.stringify(shopTerms) : null]);
    await c.query('INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, credit_days) VALUES ($1,$2,$3,$4)', [E, customer, 'entity', customerDays]);
    await c.query("INSERT INTO ledger_account (account_id, entity_id, code, name, nature, role) VALUES ($1,$2,'DEBT','DEBT','asset','debtors')", [account, E]);
    for (const m of [0].concat([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])) {
      const last = new Date(Date.UTC(2026, m, 0)).getUTCDate(), pad = (n) => String(n).padStart(2, '0');
      await c.query("INSERT INTO fiscal_period (entity_id, fiscal_year, period, start_date, end_date) VALUES ($1,'FY2026',$2,$3,$4)", [E, m, m === 0 ? '2026-01-01' : '2026-' + pad(m) + '-01', m === 0 ? '2026-01-01' : '2026-' + pad(m) + '-' + last]);
    }
    const item = (ref, kind, amount, date, due, status) => c.query("INSERT INTO party_item (entity_id, party_id, account_id, side, ref, against_ref, ref_kind, kind, amount_minor, currency, doc_date, due_date, status) VALUES ($1,$2,$3,'receivable',$4,$4,$5,'sale',$6,'AUD',$7,$8,$9)", [E, customer, account, ref, kind, amount, date, due, status]);
    for (const [ref, date, amount] of BILLS) await item(ref, 'bill', amount, date, ref === 'B1' ? b1Due || null : null, null);
    await item('B4', 'status', 0, '2026-08-15', null, 'disputed');
    return { E, customer };
  }
  /** the statement as the practice list runs it, then the figures as practice() reads them */
  async function read(s) {
    await as(s.E);
    const row = (await c.query(practice.statement(CASH_ROLES, false), [s.E, TODAY, '2000-01-01T00:00:00Z', TODAY])).rows[0];
    return { row, figures: practice.figuresOf(row, TODAY, true, row.setting) };
  }
  try {
    const A = await shop('a', { credit_days: 30 }, null), B = await shop('b', null, null), C = await shop('c', { credit_days: 30 }, 60), D = await shop('d', { credit_days: 30 }, null, '2026-11-20');
    const a = await read(A), b = await read(B), cc = await read(C), d = await read(D);
    ok('the statement returns the open items out of Postgres: 5 rows (4 bills + the dispute status row)', Array.isArray(a.row.items) && a.row.items.length === 5, JSON.stringify(a.row.items).slice(0, 400));
    ok('the statement carries the terms: the shop default 30 and no customer days (A)', a.row.terms && a.row.terms.shop && a.row.terms.shop.credit_days === 30 && Array.isArray(a.row.terms.parties) && a.row.terms.parties.length === 0, JSON.stringify(a.row.terms));
    ok('the statement carries the customer own credit days 60 beside the shop 30 (C): it must not drop the column', cc.row.terms.shop.credit_days === 30 && cc.row.terms.parties.length === 1 && cc.row.terms.parties[0].id === C.customer && cc.row.terms.parties[0].credit_days === 60, JSON.stringify(cc.row.terms));
    ok('A) shop terms 30 days: over 60 is 70000 with the disputed 40000 IN and named, share 70', key(a.figures) === '[70000,40000,70]', key(a.figures));
    ok('B) no terms anywhere: the bill date (no_terms), all four over 60 = 100000, disputed 40000, share 100', key(b.figures) === '[100000,40000,100]', key(b.figures));
    ok('C) the customer own 60 days beats the shop 30: over 60 is 10000, none disputed, share 10', key(cc.figures) === '[10000,0,10]', key(cc.figures));
    ok('D) a bill with its own stored due date keeps it: 60000 with the disputed 40000, share 60', key(d.figures) === '[60000,40000,60]', key(d.figures));
    /* RLS: under another shop's binding the shop A statement reads no open item and no terms */
    await as(B.E);
    const seen = (await c.query(practice.statement(CASH_ROLES, false), [A.E, TODAY, '2000-01-01T00:00:00Z', TODAY])).rows[0];
    ok('RLS: bound as shop B, the shop A statement carries no items and no customer terms', seen.items.length === 0 && seen.terms.parties.length === 0, JSON.stringify([seen.items.length, seen.terms]));
  } finally { await c.end(); }
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
