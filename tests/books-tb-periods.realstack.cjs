'use strict';
/**
 * tests/books-tb-periods.realstack.cjs — requirement 17 on a REAL Postgres: every column of the trial balance and of the balance sheet, line by line and in total, equals the same report opened alone for that day.
 *   AU (year from 1 July), IN and NZ (from 1 April), AE (calendar year): seven hand journals, shifted with each country's year, so the figures are the same in all four.
 *   The trial balance is read through lib/books-tb-series.readAll (what GET /trial-balance calls); the columns of the balance sheet through GET /bs?count=.
 * Run on a throwaway migrated Postgres: DATABASE_URL=postgres://postgres:x@host/db node tests/books-tb-periods.realstack.cjs
 * Without DATABASE_URL it says so and exits 0. No code, token or password is printed. LOCAL / SIT-THROWAWAY ONLY.
 */
if (!process.env.DATABASE_URL) { console.log('skipped: needs DATABASE_URL (a throwaway migrated database)'); process.exit(0); }
process.env.NODE_ENV = 'test';
const path = require('path'), http = require('http'), crypto = require('crypto');
const express = require('express');
const { Client } = require('pg');
const AUTH = path.join(__dirname, '..', 'middleware', 'auth');
let WHO = null;
const authStub = Object.assign((req, res, next) => { req.identity = { identity_id: WHO, identity_type: 'entity', display_name: 'Rig shop' }; next(); }, { entityOf: (req) => req.identity.identity_id, requireScope: () => (req, res, next) => next() });
require.cache[require.resolve(AUTH)] = { id: AUTH, filename: AUTH, loaded: true, exports: authStub };
const B = require('../lib/books'), S = require('../lib/books-store'), CLOCK = require('../lib/shop-clock'), DB = require('../db'), tbSeries = require('../lib/books-tb-series');
let pass = 0, fail = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return; }
  fail++; console.log('   FAIL ' + name + '\n          got ' + JSON.stringify(got) + '  want ' + JSON.stringify(want));
};
const get = (port, url) => new Promise((done) => { http.get({ host: '127.0.0.1', port, path: url }, (res) => { let raw = ''; res.on('data', (chunk) => (raw += chunk)); res.on('end', () => done({ status: res.statusCode, body: JSON.parse(raw || '{}') })); }); });
const setDay = (day) => CLOCK.set(day + 'T02:00:00Z');

const COUNTRIES = [
  { country: 'AU', currency: 'AUD', zone: 'Australia/Sydney', month: 7, shift: 0 },
  { country: 'IN', currency: 'INR', zone: 'Asia/Kolkata', month: 4, shift: -3 },
  { country: 'NZ', currency: 'NZD', zone: 'Pacific/Auckland', month: 4, shift: -3 },
  { country: 'AE', currency: 'AED', zone: 'Asia/Dubai', month: 1, shift: -6 }
];
/* AU dates; each entry: day, debit account, credit account, amount */
const ENTRIES = [
  ['2025-07-01', 'bank', 'capital', 10000], ['2025-08-15', 'bank', 'sales', 3000], ['2025-09-10', 'rent', 'bank', 1000], ['2025-12-20', 'bank', 'sales', 2000],
  ['2026-05-05', 'rent', 'bank', 500], ['2026-08-03', 'bank', 'sales', 4000], ['2026-10-05', 'rent', 'bank', 700]
];
/* the hand figures at the end of six quarters (30 Sep 25 … 30 Sep 26, 27 Oct 26 to date), net = debit less credit, minor units */
const HAND = {
  bank: [1200000, 1400000, 1400000, 1350000, 1750000, 1680000],
  capital: [-1000000, -1000000, -1000000, -1000000, -1000000, -1000000],
  sales: [-300000, -500000, -500000, -500000, -400000, -400000],
  rent: [100000, 100000, 100000, 150000, 0, 70000]
};
/** a day moved by whole months, a month end staying a month end */
function moved(day, months) {
  const [year, month, date] = day.split('-').map(Number);
  const last = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const y = target.getUTCFullYear(), m = target.getUTCMonth() + 1;
  return new Date(Date.UTC(y, m - 1, date === last(year, month) ? last(y, m) : date)).toISOString().slice(0, 10);
}

(async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const shops = [];
  const newShop = async (item, enabledOn) => {
    const id = crypto.randomUUID();
    await client.query("INSERT INTO identities (identity_id, bridge_id, identity_type, display_name, country, currency_code, timezone, policy_flags) VALUES ($1, $2, 'entity', 'TB periods', $3, $4, $5, '{}'::jsonb)", [id, 'TP' + id.slice(0, 8), item.country, item.currency, item.zone]);
    await client.query("SELECT set_config('app.current_entity', $1, false)", [id]);
    await client.query("INSERT INTO entity_governance (entity_id, constitution_key, installation_key, fy_start_month, setup_source, tax_registration, country_setup_at) VALUES ($1, 'base', 'platform-0', $2, '{}'::jsonb, '{\"registered\": false}'::jsonb, now()) ON CONFLICT (entity_id) DO UPDATE SET fy_start_month = $2, country_setup_at = now()", [id, item.month]);
    shops.push(id);
    setDay(enabledOn);
    await S.saveSetting(client, id, { enabled: false, country: item.country, fy_start_month: item.month, functional_currency: item.currency });
    await DB.withEntity(id, (h) => B.enable(h, id, { country: item.country, currency: item.currency, fy_start_month: item.month, today: enabledOn }));
    await client.query('UPDATE books_setting SET enabled_at = $2 WHERE entity_id = $1', [id, enabledOn + 'T02:00:00Z']);
    const accounts = await DB.withEntity(id, (h) => S.accounts(h, id));
    const pick = (role, nature, name) => {
      const found = accounts.find((account) => account.role === role) || accounts.find((account) => account.nature === nature && name.test(account.name));
      if (!found) throw new Error(item.country + ': no ledger for ' + role);
      return String(found.code);
    };
    const codes = { bank: pick('bank', 'asset', /bank/i), capital: pick('capital', 'equity', /capital/i), sales: pick('sales', 'income', /sales|revenue/i), rent: pick('rent', 'expense', /rent/i) };
    return { id, codes };
  };
  const journal = async (shop, item, [day, debit, credit, amount], at) => {
    const date = moved(day, item.shift);
    setDay(date);
    const answer = await DB.withEntity(shop.id, (h) => B.postEntry(h, shop.id, { type: 'manual', owner: true, voucher_type: 'journal', date, currency: item.currency, narration: 'rig', strict_date: true, source_ref: 'rig:' + at, lines: [{ account: shop.codes[debit], dr: amount, cr: 0 }, { account: shop.codes[credit], dr: 0, cr: amount }] }));
    if (!answer || answer.ok === false) throw new Error(item.country + ' entry ' + at + ' ' + JSON.stringify(answer));
  };

  const app = express();
  app.use(express.json());
  app.use('/api/books', require('../routes/books'));
  const server = app.listen(0), port = server.address().port;

  /** the trial balance's columns as GET /trial-balance reads them */
  const columns = async (shop, item, asOf, query) => {
    const setting = await DB.withEntity(shop.id, (h) => B.settingOf(h, shop.id));
    return DB.withEntity(shop.id, (h) => tbSeries.readAll(B, S, h, shop.id, { kind: 'none', asOf, currency: item.currency, from: null, ask: { query, books: setting } }));
  };
  /** every column, every line and both totals against the trial balance opened alone for that day */
  const sameAsAlone = async (label, read) => {
    for (let at = 0; at < read.months.series.length; at++) {
      const column = read.months.series[at];
      if (column.before_books) continue;
      const alone = (await get(port, '/api/books/trial-balance?compare=none&asOf=' + column.as_at)).body;
      const want = new Map(alone.rows.map((row) => [String(row.code), row.net_minor]));
      const codes = new Set([...want.keys(), ...read.months.months.keys()]);
      for (const code of codes) {
        const held = read.months.months.get(code);
        eq(label + ' ' + column.as_at + ' line ' + code, held ? held[at] : 0, want.get(code) || 0);
      }
      eq(label + ' ' + column.as_at + ' totals', [column.total_dr_minor, column.total_cr_minor], [alone.total_dr_minor, alone.total_cr_minor]);
    }
  };
  /** every column of the balance sheet against the sheet opened alone for that day */
  const sheetSameAsAlone = async (label, asOf) => {
    const many = (await get(port, '/api/books/bs?count=6&by=quarter&last=' + asOf)).body.by_month;
    eq(label + ' BS has six columns', many && many.months.length, 6);
    if (!many) return;
    for (let at = 0; at < many.months.length; at++) {
      const month = many.months[at];
      if (month.before_books) continue;
      const alone = (await get(port, '/api/books/bs?asOf=' + month.as_at)).body;
      for (const row of many.rows) {
        const single = (alone[row.side] || []).find((line) => (line.code || line.role) === (row.code || row.role));
        eq(label + ' BS ' + month.as_at + ' ' + row.side + ' ' + (row.code || row.role), row.minor[at] || 0, single ? single.amount_minor : 0);
      }
      eq(label + ' BS ' + month.as_at + ' net assets', many.totals.net_assets.minor[at], alone.net_assets_minor);
    }
  };

  try {
    for (const item of COUNTRIES) {
      const asOf = moved('2026-10-27', item.shift);
      const shop = await newShop(item, moved('2025-07-01', item.shift));
      WHO = shop.id;
      for (let at = 0; at < ENTRIES.length; at++) await journal(shop, item, ENTRIES[at], at);
      setDay(asOf);
      const read = await columns(shop, item, asOf, { count: '6', by: 'quarter' });
      for (const [word, figures] of Object.entries(HAND)) eq(item.country + ' hand ' + word, read.months.months.get(shop.codes[word]), figures);
      await sameAsAlone(item.country + ' quarters', read);
      await sameAsAlone(item.country + ' months', await columns(shop, item, asOf, { count: '12', by: 'month' }));
      await sameAsAlone(item.country + ' half years', await columns(shop, item, asOf, { count: '4', by: 'half' }));
      await sameAsAlone(item.country + ' years', await columns(shop, item, asOf, { count: '3', by: 'year' }));
      await sameAsAlone(item.country + ' year on year', await columns(shop, item, moved('2026-09-30', item.shift), { count: '2', by: 'quarter', every: 'year' }));
      await sheetSameAsAlone(item.country, asOf);
      console.log('   ' + item.country + ' done: ' + pass + ' passed, ' + fail + ' failed so far');
    }
    /* books from 1 July, first entry 5 October: the September column is 0, not "before your books" */
    const late = await newShop(COUNTRIES[0], '2026-07-01');
    WHO = late.id;
    await journal(late, COUNTRIES[0], ['2026-10-05', 'bank', 'capital', 100], 0);
    setDay('2026-10-27');
    const read = await columns(late, COUNTRIES[0], '2026-10-27', { count: '3', by: 'quarter' });
    eq('books begun, nothing posted yet: September is read, June is before the books', read.months.series.map((column) => !!column.before_books), [true, false, false]);
    eq('its bank is 0, not blank', read.months.months.get(late.codes.bank), [null, 0, 10000]);

    /* ── the change figures: the critic's hand cases (27 Dec), through GET /trial-balance, AU ── */
    const AU = COUNTRIES[0];
    const caseShop = async (entries, today, enabledOn = '2025-07-01') => {
      const shop = await newShop(AU, enabledOn);
      WHO = shop.id;
      const accounts = await DB.withEntity(shop.id, (h) => S.accounts(h, shop.id));
      const loan = accounts.find((account) => account.nature === 'liability' && /loan/i.test(account.name));
      if (loan) shop.codes.loan = String(loan.code);
      for (let at = 0; at < entries.length; at++) await journal(shop, AU, entries[at], at);
      setDay(today);
      return shop;
    };
    const lineOf = async (shop, word, query) => {
      const answer = await get(port, '/api/books/trial-balance?' + query);
      eq(word + ' route answers ' + query, answer.status, 200);
      return Object.assign({ answer: answer.body }, (answer.body.rows || []).find((row) => String(row.code) === shop.codes[word]) || {});
    };
    const columnsTo = (day) => 'by=quarter&count=2&compare=none&asOf=' + day;
    const last = (list) => (list || [])[1];
    const change = (row) => [last(row.columns_change_minor), last(row.columns_change_bp), last(row.columns_change_over)];

    let shop = await caseShop([['2025-08-01', 'bank', 'capital', 500], ['2025-11-01', 'rent', 'bank', 700]], '2025-12-31');
    let row = await lineOf(shop, 'bank', columnsTo('2025-12-31'));
    eq('bank 500 Dr to 200 Cr: -700, no percent', [row.months_minor, last(row.columns_change_minor), last(row.columns_change_bp), last(row.columns_side)], [[50000, -20000], -70000, null, -1]);
    row = await lineOf(shop, 'bank', 'asOf=2025-11-30&compare=month_before');
    eq('the same in the one-day compare', [row.change_minor, row.change_bp], [-70000, null]);

    shop = await caseShop([['2025-08-01', 'bank', 'loan', 5000], ['2025-11-01', 'loan', 'bank', 1000]], '2025-12-31');
    row = await lineOf(shop, 'loan', columnsTo('2025-12-31'));
    eq('loan 5,000 Cr to 4,000 Cr: +1,000 and 20% as debit less credit, credit side', [last(row.columns_change_minor), last(row.columns_change_bp), last(row.columns_side)], [100000, 2000, -1]);

    shop = await caseShop([['2025-08-01', 'sales', 'bank', 100], ['2025-11-01', 'sales', 'bank', 200]], '2025-12-31');
    row = await lineOf(shop, 'sales', columnsTo('2025-12-31'));
    eq('income standing in debit, same year: +200, no percent, no mark, no colour', change(row).concat(last(row.columns_side), last(row.columns_rise_good) || null), [20000, null, false, 1, null]);

    shop = await caseShop([['2025-11-01', 'bank', 'capital', 900]], '2025-12-31');
    row = await lineOf(shop, 'capital', columnsTo('2025-12-31'));
    eq('nil to 900 Cr: -900, no percent', [row.months_minor, last(row.columns_change_minor), last(row.columns_change_bp)], [[0, -90000], -90000, null]);

    shop = await caseShop([['2025-05-05', 'bank', 'sales', 1000], ['2025-07-10', 'bank', 'sales', 300]], '2025-07-31', '2025-04-01');
    row = await lineOf(shop, 'sales', 'asOf=2025-07-31&compare=month_before');
    eq('31 Jul against 30 Jun, AU: sales carries no change', [row.change_minor, row.change_bp], [null, null]);
    eq('and the answer says why', row.answer.compare && row.answer.compare.change_why, 'income and expenses start again each financial year');
    row = await lineOf(shop, 'bank', 'asOf=2025-07-31&compare=month_before');
    eq('the bank still carries its change', row.change_minor, 30000);

    shop = await caseShop([['2024-08-01', 'bank', 'sales', 1000], ['2025-08-01', 'bank', 'sales', 2000]], '2025-12-31', '2024-07-01');
    row = await lineOf(shop, 'sales', 'by=quarter&count=2&every=year&compare=none&asOf=2025-12-31');
    eq('quarter 2 year on year: six months against six months, amount and percent', [row.months_minor, last(row.columns_change_minor), last(row.columns_change_bp)], [[-100000, -200000], -100000, -10000]);

    shop = await caseShop([['2025-08-01', 'bank', 'capital', 13500], ['2025-11-01', 'bank', 'capital', 4000]], '2025-12-31');
    row = await lineOf(shop, 'bank', columnsTo('2025-12-31'));
    eq('over mark on: bank +4,000 on 13,500', change(row), [400000, 2963, true]);
    shop = await caseShop([['2025-08-01', 'bank', 'capital', 30000], ['2025-11-01', 'bank', 'capital', 2000]], '2025-12-31');
    row = await lineOf(shop, 'bank', columnsTo('2025-12-31'));
    eq('over mark off: bank +2,000 on 30,000', change(row), [200000, 667, false]);
  } finally {
    server.close();
    for (const id of shops) {
      for (const table of ['journal_line', 'journal_entry', 'account_balance', 'ledger_account', 'books_setting', 'entity_governance']) await client.query('DELETE FROM ' + table + ' WHERE entity_id = $1', [id]).catch(() => {});
      await client.query('DELETE FROM identities WHERE identity_id = $1', [id]).catch(() => {});
    }
    await client.end();
    await DB.pool?.end?.().catch?.(() => {});
  }
  console.log('\n   ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((error) => { console.log('   FAIL run: ' + error.message); process.exit(1); });
