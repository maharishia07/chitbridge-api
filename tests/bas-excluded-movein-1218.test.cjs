// @guard
'use strict';
/**
 * tests/bas-excluded-movein-1218.test.cjs — BAS-EXCLUDED-1218 (queue 9ze, xero3): the source account "Fuel Tax Credit" is BAS Excluded, yet its lines in the BAS settlement journal
 * (Dr ATO / Cr GST / Cr Fuel Tax Credit) were counted in G1 as taxed income on a non-sales ledger.
 * OWNS      both directions on the memory twin of books-store.taxedIncomeLines (the SQL's rule, line for line): a ledger flagged source_tax_code not_reported is OUT of G1 in a settlement-shaped entry
 *           (no money line); the SAME ledger in a sale (bank line present) stays IN; an ordinary income ledger in the settlement entry stays IN; the reversal nets to nothing.
 *           The move-in reads the chart's "BAS Excluded" as not_reported and "GST on Income" as nothing. The real SQL carries the clause (text guard, MUTATION: drop it and this fails).
 *           The SQL itself is proved on a real Postgres by the xero3 48-return run named in the PR.
 * CALLED BY scripts/guards.cjs · CI. No database.
 * CARD      14-accounting/README
 * TRACE     docs/one-figure/bas-g1-drill.json
 */
const assert = require('assert');
const fs = require('fs'), path = require('path');
const Mem = require('./support/books-memory.cjs'), TaxCode = require('../lib/move-in-tax-code'), AU = require('../lib/reg-au');
(async () => {
  const S = Mem.create(), E = 'shop1', T = Mem.fakeDb.T; /* create() points fakeDb.T at this store's tables */
  const add = (code, nature, role, source_tax_code) => S.insertAccount(null, E, { code, name: code, nature, role, source_tax_code });
  const gst = await add('2200', 'liability', 'gst_collected'), ato = await add('2300', 'liability', null), bank = await add('1000', 'asset', 'bank');
  const fuel = await add('4201', 'income', null, 'not_reported'), plain = await add('4290', 'income', null, null);
  let n = 0;
  const post = (id, lines) => {
    T.entries.push({ entry_id: id, entity_id: E, posting_date: '2026-06-15', is_opening: false });
    lines.forEach(([account_id, dr, cr]) => T.lines.push({ entry_id: id, entity_id: E, account_id, party_id: null, dr_minor: dr, cr_minor: cr }));
  };
  const read = async () => Object.fromEntries((await S.taxedIncomeLines(null, E, '2026-06-01', '2026-06-30', 'gst_collected', ['sales'])).map((r) => [r.code, r.cr_minor - r.dr_minor]));
  post('settle', [[ato, 1571200, 0], [gst, 0, 1533100], [fuel, 0, 38100]]); /* the xero3 shape: a set-off journal, no money line */
  assert.deepStrictEqual(await read(), {}, 'a BAS-excluded ledger in a settlement journal is out of G1'); n++;
  post('commission', [[ato, 11000, 0], [gst, 0, 1000], [plain, 0, 10000]]);
  assert.deepStrictEqual(await read(), { 4290: 10000 }, 'an ordinary income ledger is still in G1'); n++;
  post('sale', [[bank, 11000, 0], [gst, 0, 1000], [fuel, 0, 10000]]);
  assert.deepStrictEqual(await read(), { 4290: 10000, 4201: 10000 }, 'a flagged ledger in a sale with a bank line stays in G1'); n++;
  post('settle-rev', [[ato, 0, 1571200], [gst, 1533100, 0], [fuel, 38100, 0]]);
  assert.deepStrictEqual(await read(), { 4290: 10000, 4201: 10000 }, 'a reversed settlement adds nothing'); n++;
  const id = (raw) => TaxCode.unreportedIdOf(AU.moveIn, 'xero', raw);
  assert.strictEqual(id('BAS Excluded'), 'not_reported');
  assert.strictEqual(id('GST on Income'), null);
  assert.strictEqual(id('GST Free Income'), null);
  assert.strictEqual(id(''), null);
  n += 4;
  const sql = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-store.js'), 'utf8');
  assert.ok(/source_tax_code[^]*<> ALL\(\$6::text\[\]\) OR l\.has_money/.test(sql), 'taxedIncomeLines carries the BAS-excluded clause');
  n++;
  console.log('   ok  bas-excluded-movein-1218: ' + n + ' checks (out of G1 · ordinary in · sale in · reversal nets · move-in id · SQL clause)');
})().catch((e) => { console.error('   FAIL ' + (e && e.stack)); process.exitCode = 1; });
