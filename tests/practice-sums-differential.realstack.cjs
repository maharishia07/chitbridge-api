'use strict';
/**
 * tests/practice-sums-differential.realstack.cjs - DRIFT R6 round 6 (28 Nov 2026): the practice statement's three reads of account_balance (the months' sales/income/expense/cost of sales, the currency count, the cash) now go through
 * books-store (accountMonthRowsSql, currencyCountSql, roleNetSql). On REAL Postgres as cb_app (RLS on), every column of the statement, OLD text (the three reads as they were, no grain) vs NEW, on edge shops: two currencies, an empty month,
 * the cash roles list (bank_od and an unroled asset left out), a fiscal_period gap (rows with no period row), the 7-month window edge (start on the edge day, period 0 opening out of the months and in the cash), a shop with party rows on debtors only, a zero-row client.
 * EQUAL on every valid shop. The one invalid-state shop (a party stored on sales and bank: posting.js refuses it, an import could write it) DIFFERS by exactly the doubled money; the NEW figure is the hand figure and the client's own accountNet.
 * Run: DATABASE_URL=postgres://cb_app:...@<db host>/<throwaway migrated db> node tests/practice-sums-differential.realstack.cjs   (no DATABASE_URL: skipped)   CARD 04-network/ACC-176-AUDITOR-GRANT
 */
if (!process.env.DATABASE_URL) { console.log('skipped: needs DATABASE_URL (a throwaway migrated database)'); process.exit(0); }
process.env.NODE_ENV = 'test';
const crypto = require('crypto'), { Client } = require('pg');
const S = require('../lib/books-store');
const practice = require('../lib/books-practice');
const { CASH_ROLES } = require('../lib/cash-roles');
const uuid = () => crypto.randomUUID();
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + String(why).slice(0, 900) : '')); } };
/** the OLD reads, verbatim as they were in books-practice (no party_key term) */
const OLD_ROWS = (e) => `SELECT ab.entity_id, ab.fiscal_year, ab.period, la.role, la.nature, ab.currency, ab.dr_minor, ab.cr_minor FROM account_balance ab JOIN ledger_account la ON la.account_id = ab.account_id AND la.entity_id = ab.entity_id WHERE ab.entity_id = ${e}`;
const OLD_CUR = (e) => `SELECT count(DISTINCT currency)::int FROM account_balance WHERE entity_id = ${e}`;
const OLD_CASH = (e, roles) => `SELECT COALESCE(sum(ab.dr_minor - ab.cr_minor), 0)::bigint FROM account_balance ab JOIN ledger_account la ON la.account_id = ab.account_id AND la.entity_id = ab.entity_id WHERE ab.entity_id = ${e} AND la.role IN (${roles.map((r) => "'" + r + "'").join(',')})`;
const NEW_TEXT = practice.statement(CASH_ROLES, false);
const OLD_TEXT = NEW_TEXT.split(S.accountMonthRowsSql('$1::uuid')).join(OLD_ROWS('$1::uuid')).split(S.currencyCountSql('$1::uuid')).join(OLD_CUR('$1::uuid')).split(S.roleNetSql('$1::uuid', CASH_ROLES)).join(OLD_CASH('$1::uuid', CASH_ROLES));
const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const lastDay = (m) => new Date(Date.UTC(2026, m, 0)).getUTCDate();
const pad = (n) => String(n).padStart(2, '0');
(async () => {
  ok('the old text differs from the new (the splice found the three reads)', OLD_TEXT !== NEW_TEXT && (OLD_TEXT.match(/FROM account_balance/g) || []).length === 3 && !/account_balance/.test(NEW_TEXT.split(S.accountMonthRowsSql('$1::uuid')).join('').split(S.currencyCountSql('$1::uuid')).join('')));
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  const shops = [];
  const as = (E) => c.query("SELECT set_config('app.current_entity', $1, false)", [E]);
  /** one shop: accounts by role, calendar fiscal year FY2026 with its period rows (minus `skip`), balance rows [account, period, dr, cr, currency, party] (a party row is the mirror a posting writes) */
  async function shop(name, today, accounts, rows, opts) {
    const o = opts || {}, E = uuid(), ids = {};
    shops.push(E); await as(E);
    for (const [key, role, nature] of accounts) { ids[key] = uuid(); await c.query('INSERT INTO ledger_account (account_id, entity_id, code, name, nature, role) VALUES ($1,$2,$3,$3,$4,$5)', [ids[key], E, key, nature, role]); }
    for (const m of o.noPeriods ? [] : [0].concat(MONTHS)) {
      if ((o.skip || []).includes(m)) continue;
      const start = m === 0 ? '2026-01-01' : '2026-' + pad(m) + '-01', end = m === 0 ? '2026-01-01' : '2026-' + pad(m) + '-' + lastDay(m);
      await c.query("INSERT INTO fiscal_period (entity_id, fiscal_year, period, start_date, end_date) VALUES ($1,'FY2026',$2,$3,$4)", [E, m, start, end]);
    }
    for (const [key, period, dr, cr, cur, party] of rows) {
      const ins = (pk) => c.query("INSERT INTO account_balance (entity_id, account_id, party_key, currency, fiscal_year, period, dr_minor, cr_minor, line_count) VALUES ($1,$2,$3,$4,'FY2026',$5,$6,$7,1)", [E, ids[key], pk, cur || 'AUD', period, dr, cr]);
      await ins('00000000-0000-0000-0000-000000000000');
      if (party) await ins(uuid());
    }
    return { name, E, today, ids };
  }
  const std = [['BNK', 'bank', 'asset'], ['CSH', 'cash', 'asset'], ['UPI', 'upi', 'asset'], ['CRD', 'card', 'asset'], ['OD', 'bank_od', 'liability'], ['ASSET', null, 'asset'], ['DEBT', 'debtors', 'asset'], ['SAL', 'sales', 'income'], ['SAL2', 'sales_returns', 'income'], ['INC', 'other_income', 'income'], ['RENT', 'rent', 'expense'], ['PUR', 'purchases', 'expense']];
  const normal = [['BNK', 0, 7000, 0], ['BNK', 10, 100000, 0], ['BNK', 11, 50000, 20000], ['SAL', 10, 0, 60000], ['SAL', 11, 0, 40000], ['INC', 10, 0, 5000], ['RENT', 10, 20000, 0], ['RENT', 11, 10000, 0], ['PUR', 10, 30000, 0], ['PUR', 11, 20000, 0], ['SAL', 8, 0, 11000], ['SAL', 9, 0, 12000], ['SAL', 5, 0, 9000], ['SAL', 6, 0, 8000], ['SAL', 7, 0, 7000], ['OD', 11, 0, 9999], ['ASSET', 11, 8888, 0]];
  try {
    const A = await shop('A normal (hand figures)', '2026-11-15', std, normal);
    const B = await shop('B two currencies', '2026-11-15', std, normal.concat([['SAL', 11, 0, 3000, 'USD'], ['BNK', 11, 3000, 0, 'USD']]));
    const C = await shop('C an empty month (6, 7 none)', '2026-11-15', std, normal.filter((r) => ![6, 7].includes(r[1])));
    const D = await shop('D party rows on debtors only (valid)', '2026-11-15', std, normal.concat([['DEBT', 10, 90000, 0, 'AUD', true], ['DEBT', 11, 0, 40000, 'AUD', true]]));
    const E = await shop('E window edge: today 1 Nov, month 4 starts on the edge day', '2026-11-01', std, normal.concat([['SAL', 4, 0, 4444], ['SAL', 3, 0, 3333]]));
    const F = await shop('F gap: period 9 has rows but no fiscal_period row', '2026-11-15', std, normal, { skip: [9] });
    const G = await shop('G zero-row client', '2026-11-15', std, []);
    const H = await shop('H no fiscal_period rows at all', '2026-11-15', std, normal, { noPeriods: true });
    const I = await shop('I INVALID STATE: a party stored on sales and bank', '2026-11-15', std, [['BNK', 10, 100000, 0, 'AUD', true], ['SAL', 10, 0, 60000, 'AUD', true], ['RENT', 10, 20000, 0]]);
    const run = async (s, text) => { await as(s.E); return (await c.query(text, [s.E, s.today, '2000-01-01T00:00:00Z'])).rows[0]; };
    const got = {};
    for (const s of [A, B, C, D, E, F, G, H, I]) got[s.name] = { old: await run(s, OLD_TEXT), neu: await run(s, NEW_TEXT) };
    for (const s of [A, B, C, D, E, F, G, H]) {
      const g = got[s.name], keys = Object.keys(g.neu);
      const diff = keys.filter((k) => JSON.stringify(g.old[k]) !== JSON.stringify(g.neu[k]));
      ok(s.name + ': every one of the ' + keys.length + ' columns old = new', diff.length === 0, diff.map((k) => k + ' old ' + JSON.stringify(g.old[k]) + ' new ' + JSON.stringify(g.neu[k])).join(' | '));
    }
    const a = got[A.name].neu;
    ok('A by hand: cash 137000 = 7000 opening (period 0 counts) + 100000 + 50000 - 20000 (bank_od and the unroled asset left out)', Number(a.cash_minor) === 137000, a.cash_minor);
    ok('A by hand: the quarter 10-12 holds sales 100000, income 105000, expense 80000, cost of sales 50000: profit 25000, margin 50.0', Number(a.profit_quarter_minor) === 25000 && Number(a.gross_sales_minor) === 100000 && Number(a.gross_cost_minor) === 50000 && require('../lib/books-report-period').marginPctOf(a.gross_sales_minor, a.gross_cost_minor) === 50, JSON.stringify([a.profit_quarter_minor, a.gross_sales_minor, a.gross_cost_minor])); /* RC8: the statement hands the sales and the cost of sales; the percent is the one rule's (books-report-period.marginPctOf) */
    ok('A one currency; B two', Number(a.currencies) === 1 && Number(got[B.name].neu.currencies) === 2, a.currencies);
    const g0 = got[G.name].neu;
    ok('G the zero-row client: no profit, no margin, cash 0, 0 currencies', g0.profit_quarter_minor === null && g0.gross_sales_minor === null && g0.gross_cost_minor === null && Number(g0.cash_minor) === 0 && Number(g0.currencies) === 0, JSON.stringify(g0).slice(0, 300));
    /* the client's own cash read (accountNet over the cash ledgers) = the practice cash, on the valid shops */
    const dbh = { query: (t, p) => c.query(t, p) };
    for (const s of [A, B, D, F]) {
      await as(s.E);
      let own = 0; for (const k of ['BNK', 'CSH', 'UPI', 'CRD']) own += await S.accountNet(dbh, s.E, s.ids[k]);
      ok(s.name + ': practice cash = the client own accountNet over the cash ledgers (' + own + ')', Number(got[s.name].neu.cash_minor) === own, got[s.name].neu.cash_minor);
    }
    /* the invalid state: the OLD figure doubled, the NEW one is the hand figure and the client's own */
    const i = got[I.name];
    await as(I.E);
    ok('I old = doubled: cash 200000 (100000 on the account row + the party row again)', Number(i.old.cash_minor) === 200000, i.old.cash_minor);
    ok('I new = hand: cash 100000, the client own accountNet', Number(i.neu.cash_minor) === 100000 && Number(i.neu.cash_minor) === (await S.accountNet(dbh, I.E, I.ids.BNK)), i.neu.cash_minor);
    ok('I new: the quarter profit 60000 - 20000 = 40000 (old doubled the sales: 100000)', Number(i.neu.profit_quarter_minor) === 40000 && Number(i.old.profit_quarter_minor) === 100000, JSON.stringify([i.old.profit_quarter_minor, i.neu.profit_quarter_minor]));
    /* RLS: under another entity's binding the shop rows are not readable */
    await as(G.E);
    ok('RLS: under the zero-row client binding the shop A rows are not readable', Number((await c.query('SELECT count(*)::int AS n FROM account_balance WHERE entity_id = $1', [A.E])).rows[0].n) === 0);
  } finally {
    for (const E of shops) { await as(E); for (const t of ['account_balance', 'fiscal_period', 'ledger_account']) await c.query('DELETE FROM ' + t + ' WHERE entity_id = $1', [E]).catch(() => {}); }
    await c.end();
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
})().catch((err) => { console.log('ERROR ' + (err && err.stack)); process.exit(1); });
