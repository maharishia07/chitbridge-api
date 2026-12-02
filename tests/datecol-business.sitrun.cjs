'use strict';
/**
 * tests/datecol-business.realstack.cjs - laneDateCol (3 Dec 2026): the hand-computed business run for "a date column arrives as YYYY-MM-DD" (api #1650),
 * ON REAL POSTGRES through the routes. Run it BEFORE (origin/develop) and AFTER (the branch), under TZ=UTC and TZ=Asia/Kolkata (the api AND this process):
 * the FIGURES line must be identical, and equal to the hand-computed values below (C:/dev/_datecol-expected.md, written first).
 * Shop: IN, INR, not tax-registered (the harness's shop), books on. Money is minor units (paise).
 *   J1 2026-10-01  sale  Dr cash 100000 / Cr sales 100000
 *   J2 2026-10-15  sale  Dr cash  50000 / Cr sales  50000
 *   J3 2026-10-31  bank-line posting  Dr bank 30000 / Cr sales 30000   (client_ref names a bank line, so the bank-rec log sees it)
 *   INV 2026-09-01 invoice to a customer, Dr debtors 220000 / Cr sales 220000, terms 0 days (due 2026-09-01), unpaid; asked as at 2026-10-31
 * Expected (by hand):
 *   posting_date of J1/J2/J3 = 2026-10-01 / 2026-10-15 / 2026-10-31 (never "Thu Oct 01", never the day before)
 *   day book Oct: sales_by_day { 2026-10-01: 100000, 2026-10-15: 50000, 2026-10-31: 30000 }
 *   books start = the first period that has entries = the September month (2026-09-01) because INV is in it; October period starts 2026-10-01, ends 2026-10-31
 *   dues as at 2026-10-31: the customer owes 220000; oldest_due 2026-09-01; Sep 1 -> Oct 31 = 60 days overdue
 *   bank-rec exceptions (the reader api #1650 changed, fed the driver's own row): J3 posting_date "2026-10-31"
 * Run: sit-realstack variant (see the lane's report). CARD qa/offline-guards
 */
const { Client } = require('pg');
require('../db'); /* the api's own parser setup (db/index.js): on develop a date stays a Date, on the branch it is text */
const H = require('./lib/truth-harness.cjs');
const { DB, j, ok, kase, expect, freshShop, finish } = H;
const LOG = require('../lib/bank-rec-log');
const RUN = 'dcb' + (Date.now() % 1e10).toString(36).padStart(6, '0');
const figures = {};

const entry = (shop, date, narration, lines, ref) => j('/api/books/entries', { method: 'POST', token: shop.token, body: { date, narration, lines, client_ref: ref } });

(async () => {
  console.log('\n== datecol business run · ' + RUN + ' · TZ=' + (process.env.TZ || '(unset)') + ' · ' + new Date(2026, 9, 1).toString().slice(0, 33) + ' ==\n');
  const pg = new Client({ connectionString: DB }); await pg.connect();
  const shop = await freshShop(RUN, 'Datecol Books', { tax: { registered: false } });
  ok(await j('/api/books/enable', { method: 'POST', token: shop.token }), 'books on');
  const chart = ok(await j('/api/books/accounts', { token: shop.token }), 'accounts').b.accounts;
  const code = (role) => { const a = chart.find((x) => x.role === role); return a ? String(a.code) : null; };
  const C = { cash: code('cash'), bank: code('bank'), sales: code('sales'), debtors: code('debtors') };
  console.log('roles', JSON.stringify(C));
  const cust = ok(await j('/api/crm/walk-ins/add', { method: 'POST', token: shop.token, body: { name: 'Datecol customer ' + RUN, phone: '6' + String(1e7 + (Date.now() % 9e6)).slice(-8) } }), 'party').b;
  const party = cust.party_id || (cust.party && cust.party.party_id) || cust.id;

  await kase('DC-1', 'three October journals and an aged invoice post on their own days', async () => {
    const r1 = ok(await entry(shop, '2026-10-01', 'DC J1', [{ code: C.cash, dr_minor: 100000 }, { code: C.sales, cr_minor: 100000 }], RUN + '-j1'), 'J1').b;
    const r2 = ok(await entry(shop, '2026-10-15', 'DC J2', [{ code: C.cash, dr_minor: 50000 }, { code: C.sales, cr_minor: 50000 }], RUN + '-j2'), 'J2').b;
    const r3 = ok(await entry(shop, '2026-10-31', 'DC J3 bank line', [{ code: C.bank || C.cash, dr_minor: 30000 }, { code: C.sales, cr_minor: 30000 }], 'bank:' + RUN.replace(/[^a-z0-9]/g, '').padEnd(16, '0').slice(0, 16) + '-1'), 'J3').b;
    ok(await entry(shop, '2026-09-01', 'DC INV', [{ code: C.debtors, dr_minor: 220000, party_id: party }, { code: C.sales, cr_minor: 220000 }], RUN + '-inv'), 'INV');
    figures.posting = [r1.posting_date, r2.posting_date, r3.posting_date];
    expect(JSON.stringify(figures.posting) === JSON.stringify(['2026-10-01', '2026-10-15', '2026-10-31']), 'posting dates ' + JSON.stringify(figures.posting));
  });

  await kase('DC-2', 'day book October: sales per day', async () => {
    const d = ok(await j('/api/books/daybook?from=2026-10-01&to=2026-10-31&limit=500', { token: shop.token }), 'daybook').b;
    figures.sales_by_day = d.sales_by_day;
    figures.daybook_dates = (d.entries || []).map((e) => e.posting_date).sort();
    expect(JSON.stringify(d.sales_by_day) === JSON.stringify({ '2026-10-01': 100000, '2026-10-15': 50000, '2026-10-31': 30000 }), 'sales_by_day ' + JSON.stringify(d.sales_by_day));
    expect(JSON.stringify(figures.daybook_dates) === JSON.stringify(['2026-10-01', '2026-10-15', '2026-10-31']), 'entry dates ' + JSON.stringify(figures.daybook_dates));
  });

  await kase('DC-3', 'periods: books start and the October period', async () => {
    const p = ok(await j('/api/books/periods', { token: shop.token }), 'periods').b;
    const list = (p.periods || p.months || []).filter((m) => Number(m.period) >= 1);
    const busy = list.filter((m) => Number(m.entries) > 0).map((m) => ({ s: String(m.start_date).slice(0, 10), e: String(m.end_date).slice(0, 10), n: Number(m.entries) }));
    figures.books_start = busy.length ? busy[0].s : null;
    figures.periods_busy = busy;
    expect(JSON.stringify(busy) === JSON.stringify([{ s: '2026-09-01', e: '2026-09-30', n: 1 }, { s: '2026-10-01', e: '2026-10-31', n: 3 }]), 'busy periods ' + JSON.stringify(busy));
  });

  await kase('DC-4', 'aged invoice as at 31 Oct: owes 220000, oldest due 1 Sep, 60 days overdue', async () => {
    const d = ok(await j('/api/books/dues?side=customer&asOf=2026-10-31', { token: shop.token }), 'dues').b;
    const row = (d.parties || []).find((x) => String(x.party_id) === String(party)) || {};
    figures.dues = { balance_minor: row.balance_minor, oldest_due: row.oldest_due ? String(row.oldest_due).slice(0, 10) : null, buckets: row.buckets };
    expect(row.balance_minor === 220000, 'balance ' + row.balance_minor);
    expect(figures.dues.oldest_due === '2026-09-01', 'oldest_due ' + row.oldest_due);
  });

  await kase('DC-5', 'bank-rec exceptions read the driver row: the 31st stays the 31st', async () => {
    const r = await pg.query(`SELECT en.entry_id, en.entry_no, en.source_ref, en.posting_date, en.doc_date, en.total_minor, en.currency FROM journal_entry en WHERE en.entity_id = $1 AND en.posting_date = DATE '2026-10-31'`, [shop.entity]);
    figures.driver_type = r.rows[0] && r.rows[0].posting_date instanceof Date ? 'Date' : typeof (r.rows[0] && r.rows[0].posting_date);
    const posted = r.rows.map((x) => Object.assign({}, x, { source_ref: 'bank:' + String(x.source_ref).replace(/^manual:bank:/, '').replace(/^bank:/, '') }));
    const ex = LOG.exceptionsOf(posted, []);
    figures.bank_rec = ex.map((x) => x.posting_date);
    expect(JSON.stringify(figures.bank_rec) === JSON.stringify(['2026-10-31']), 'bank-rec posting_date ' + JSON.stringify(figures.bank_rec) + ' (rows ' + r.rows.length + ', source_ref ' + (r.rows[0] && r.rows[0].source_ref) + ')');
  });

  console.log('FIGURES ' + JSON.stringify(figures));
  await pg.end();
  finish('datecol-business');
})().catch((e) => { console.error(e); process.exit(1); });
