/**
 * tests/crm-party-money-shop-day.test.cjs — AS-AT G1 (P1, proven by bizp1, PM/sim-year/BUSINESS-RUN-CIRCLE-P1-2026-11-30.md): the CRM's party money is read as at the SHOP's day, never the server's UTC day.
 * Data of that run: a customer bill B1 (122 days old on the shop's day) on a shop that has no credit days. HAND: the clock stands at 2026-11-30T20:00:00Z; a Sydney shop (UTC+11) is already on 2026-12-01,
 *   so every reader must ask the books "as at 2026-12-01" (B1 is 122 days old, bucket 90+) and not "as at 2026-11-30" (121 days).
 * RED before the fix: lib/party-fields.js duesOf asked shop-clock.today() with no zone (the UTC day, 2026-11-30). GREEN when both CRM readers (lib/crm-party-money moneyIn, party-fields decorate) ask the books' own setting day.
 * Run: node tests/crm-party-money-shop-day.test.cjs   (no database)
 */
'use strict';
// @guard
const path = require('path');
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const lib = (n) => require(path.join(__dirname, '..', 'lib', n));
const Store = lib('books-store.js'), Terms = lib('finance-terms.js'), Needs = lib('books-needs.js'), Clock = lib('shop-clock.js');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const OWNER = '00000000-0000-4000-8000-0000000000e1', PARTY = '00000000-0000-4000-8000-000000000001', DEBTORS = 'acc-debtors';
const B1 = { item_id: 1, party_id: PARTY, account_id: DEBTORS, side: 'receivable', ref_kind: 'bill', ref: 'B1', against_ref: 'B1', kind: 'bill', amount_minor: 30000, pending_minor: 0, currency: 'AUD', due_date: null, doc_date: '2026-08-01', status: null, reverses: null, reverses_kind: null, entry_id: null, payment_id: null, note: null, created_at: '2026-08-01T00:00:00Z' };
const SETTING = { enabled: true, country: 'AU', timezone: 'Australia/Sydney', functional_currency: 'AUD' };
const asked = [];
Store.setting = async () => SETTING;
Store.accounts = async () => [{ role: 'debtors', account_id: DEBTORS, code: '1200' }];
Store.openItems = async (db, e, account, asOf) => { asked.push(asOf); return [B1]; };
Store.items = Store.openItems; Store.fxLinesReady = async () => false; Store.movedByLock = async () => [];
Terms.customerTerms = async () => ({ shop: {}, by_party: new Map() }); Terms.supplierTerms = async () => ({ shop: {}, by_party: new Map() });
Needs.partyNeeds = async () => ({ by_party: new Map() }); Needs.openMarks = async () => [];
const db = { query: async (sql) => (/FROM customer_list/.test(sql) ? { rows: [{ pid: PARTY, party_no: 'P-1', legal_name: 'Bean' }] } : { rows: [] }) };
const dbModule = lib('../db/index.js');
dbModule.withEntity = async (owner, fn) => fn(db);
dbModule.trySavepoint = async (h, fn, fb) => { try { return await fn(); } catch (e) { return fb; } };

(async () => {
  Clock.set('2026-11-30T20:00:00Z');
  ok('fixture check: the shop day is 2026-12-01 and the UTC day 2026-11-30', Clock.today(SETTING) === '2026-12-01' && Clock.today() === '2026-11-30');
  const money = await lib('crm-party-money.js').moneyIn(db, OWNER, [PARTY]);
  ok('crm-party-money moneyIn reads the books as at the SHOP day 2026-12-01', money.day === '2026-12-01' && asked.length > 0 && asked.every((day) => day === '2026-12-01'), JSON.stringify({ day: money.day, asked }));
  ok('the row the CRM shows is the one read on that day: B1 owed 30000', money.rows && money.rows.get(PARTY) && money.rows.get(PARTY).owes_us_minor === 30000);
  asked.length = 0;
  const rows = [{ party_id: PARTY }];
  await lib('party-fields.js').decorate(async (owner, fn) => fn(db), OWNER, rows, 'party_id', 'customer');
  ok('party-fields decorate (the customers pane) reads as at the SHOP day too', asked.length > 0 && asked.every((day) => day === '2026-12-01'), JSON.stringify(asked));
  Clock.reset();
  console.log('  ' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
