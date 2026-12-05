/**
 * books-sold-journal-sale.test.cjs — W-MIS-07 (widened circle check, 5 Dec 2026): the owner's Overview "Sales" card said "no sales posted" while the P&L income was 2,000.00 from a journal-entry sale.
 * WHY       the SOLD rule (lib/books-store soldEntriesSql, the ONE reader of Home's Till card, Trend, the Overview Sales card and the practice statement) read only the till kinds (walkin_day, sale_bill, credit_given, return).
 * HAND CASE one till sale 500.00 (walkin_day) + one keyed invoice 1,000.00 (sale_bill) + one journal sale 2,000.00 (manual, Dr Bank / Cr Sales) = Sales 3,500.00 = the P&L sales; a capital journal (manual, Dr Bank / Cr Capital)
 *           has no sales line and adds nothing. The real statement runs on a booked box (laneBooksEntry proof); this file holds the SQL: the journal kind is read, and only with a sales line.
 * Run: the api test runner on CI or a SIT box
 * CARD      26-reporting-mis-and-bi/mis
 * UNIT      lib/books-store.js soldEntriesSql
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const store = require('../lib/books-store');

const text = store.soldEntriesSql('$1', { from: '$2', to: '$3' });
assert.ok(/event_type = ANY\(ARRAY\[[^\]]*'walkin_day'[^\]]*'manual'[^\]]*\]::text\[\]\)/.test(text), 'a hand-written journal (manual) is among the entries the SOLD rule reads');
console.log('   ok   the SOLD rule reads the journal kind beside the till kinds');
assert.ok(/h\.event_type <> 'manual' OR k\.sales_ex <> 0/.test(text), 'a journal counts only when it touches a sales ledger');
console.log('   ok   a journal with no sales line (capital, contra, depreciation) is never a sale');
assert.ok(/h\.reverses_entry_id IS NULL/.test(text) && /NOT EXISTS \(SELECT 1 FROM journal_entry r/.test(text), 'a reversed journal sale and its reversal are left out, like any sale');
console.log('   ok   a reversed journal sale is left out');
console.log('\n  ✓ 3 passed');
