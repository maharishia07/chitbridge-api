// @guard
'use strict';
/**
 * tests/offer-sales-tie-out.test.cjs — figure offer.sales (MK-C): what the offers' trace tag adds up to must TIE OUT to Sales income, and never add across currencies.
 * OWNS      the proof that lib/offer-books.js salesByOffer reads the SAME sales-role rule and the SAME window (both ends) as the Sales income reader (lib/books-day-sales.js),
 *           so the by-offer total can never exceed Sales income over the window, and that it answers one row per offer AND currency.
 *           Offline: the two SQL texts are compared on the predicates that make the tie-out true; the numbers are proved by the SIT business run (hand figures in the PR).
 * CALLED BY scripts/guards.cjs · Run: node tests/offer-sales-tie-out.test.cjs · no database
 * CARD      12-marketing/README
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const stub = (rel, exports) => { const p = require.resolve(path.join(API, rel)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
const seen = [];
stub('lib/schema', { hasColumn: async () => true });
stub('db', { withEntity: async (owner, fn) => fn({ query: async (sql, args) => { seen.push({ sql, args }); return { rows: [] }; } }) });
const Books = require('../lib/offer-books.js'), { salesLedgerSql } = require('../lib/books-store-sql.js');
const flat = (sql) => sql.replace(/\b[a-z]\d?\.(role|posting_date)/g, '$1').replace(/\s+/g, ' ');
let n = 0, failed = 0;
const t = async (name, fn) => { try { await fn(); n++; console.log('  ok  ' + name); } catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); } };

(async () => {
  console.log('\n-- offer.sales tie-out (offline) --');
  await Books.salesByOffer('OWNER', '2026-09-05', '2026-12-04');
  const offerSql = seen[0].sql, salesSql = fs.readFileSync(path.join(API, 'lib', 'books-day-sales.js'), 'utf8');
  await t('the same Sales-ledger rule as Sales income (salesLedgerSql: the role, or a role-less income ledger of the Sales group), so a tagged non-sales line is never counted', () => {
    const rule = flat(salesLedgerSql('a', '$1'));
    assert.ok(flat(offerSql).includes(rule), 'offer.sales reads the one rule');
    assert.ok(flat(salesSql).includes('${salesLedgerSql('), 'the Sales income reader reads it too');
  });
  await t('the same window, both ends: posting_date >= from AND <= to, and both are bound', () => {
    for (const bound of ['posting_date >= $2::date', 'posting_date <= $3::date']) assert.ok(flat(offerSql).includes(bound), 'offer.sales: ' + bound);
    for (const bound of ['posting_date >= $2::date', 'posting_date <= $3::date']) assert.ok(flat(salesSql).includes(bound), 'Sales income: ' + bound);
    assert.deepStrictEqual(seen[0].args, ['OWNER', '2026-09-05', '2026-12-04']);
  });
  await t('one row per offer AND currency: the sum is never taken across currencies', () => {
    assert.ok(/GROUP BY l\.offer_id, l\.currency/.test(offerSql) && /SELECT l\.offer_id::text AS offer_id, l\.currency/.test(offerSql));
  });
  console.log('\n' + n + ' passed' + (failed ? ' · ' + failed + ' FAILED' : ''));
  if (failed) process.exitCode = 1;
})();
