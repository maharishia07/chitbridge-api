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

const all = store.soldEntriesSql('$1', { from: '$2', to: '$3', scope: 'all' });
const till = store.soldEntriesSql('$1', { from: '$2', to: '$3', scope: 'till' });
const fallback = store.soldEntriesSql('$1', { from: '$2', to: '$3' });
assert.ok(/event_type = ANY\(ARRAY\[[^\]]*'walkin_day'[^\]]*'manual'[^\]]*\]::text\[\]\)/.test(all), "scope 'all': a hand-written journal (manual) is among the entries the SOLD rule reads");
console.log("   ok   scope 'all' reads the journal kind beside the till kinds (Overview Sales, Trend, the practice)");
assert.ok(!/'manual'\]/.test(till) && !/'manual'\]/.test(fallback) && !/'manual',/.test(till), "scope 'till' (and the default) never reads a journal: Home's Till card is takings at the till");
console.log("   ok   scope 'till' (the default) is the till kinds only (Home's Till card)");
assert.ok(/h\.event_type <> 'manual' OR k\.sales_ex <> 0/.test(all), 'a journal counts only when it touches a sales ledger');
assert.ok(/NOT LIKE 'ev:sale_invoice:%'/.test(till) && /NOT LIKE 'ev:sale_invoice:%'/.test(fallback) && !/NOT LIKE 'ev:sale_invoice:%'/.test(all), "scope 'till' leaves out an invoice keyed by hand; scope 'all' counts it");
console.log("   ok   a keyed invoice is a sale in 'all' and not at the till");
console.log('   ok   a journal with no sales line (capital, contra, depreciation) is never a sale');
assert.ok(/h\.reverses_entry_id IS NULL/.test(all) && /NOT EXISTS \(SELECT 1 FROM journal_entry r/.test(all), 'a reversed journal sale and its reversal are left out, like any sale');
console.log('   ok   a reversed journal sale is left out');
const fs = require('fs'), path = require('path');
const sold = fs.readFileSync(path.join(__dirname, '..', 'lib', 'home-facts-sold.js'), 'utf8'), trend = fs.readFileSync(path.join(__dirname, '..', 'lib', 'till-summary.js'), 'utf8');
assert.ok(/scope: 'till'/.test(sold) && /async function tillNewest/.test(sold) && /await tillNewest\(ctx, newestAnyScope/.test(sold), "Home's Till card reads its day at scope 'till' (tillNewest, booksDay)");
assert.ok(/Object\.assign\(\{ scope: 'all' \}, booksWindow\(shows\)\)/.test(trend), "Trend reads scope 'all'");
console.log("   ok   the Till card reads scope 'till', Trend reads 'all'");
console.log('\n  ✓ 6 passed');
