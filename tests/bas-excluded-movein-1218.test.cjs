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
  // a role-less second bank account in the same group as the bank ledger is money to BOTH readers (G1 and 1A agree)
  const bankGroup = await add('1100', 'asset', null);
  T.accounts.find((a) => a.account_id === bank).parent_id = 'grp-bank';
  const second = await add('1110', 'asset', null);
  T.accounts.find((a) => a.account_id === second).parent_id = 'grp-bank';
  post('sale2', [[second, 5000, 0], [gst, 0, 455], [fuel, 0, 4545]]);
  void bankGroup;
  assert.strictEqual((await read())[4201], 14545, 'a flagged ledger in a sale paid into a second (role-less) bank account stays in G1: 10000 + 4545'); n++;
  // the move-in reader (1A and G1): the same journal typed by classify, both ways (xero3 entry movein-gl:xero:50254, 30 Jun 2025)
  const Tax = require('../lib/books-movedin-tax'), kit = { taxRoles: ['gst_collected', 'gst_paid'], capitalRoles: [] };
  const gstLine = { role: 'gst_collected', nature: 'liability', dr_minor: 0, cr_minor: 1533100 }, atoLine = { role: null, nature: 'liability', dr_minor: 1571200, cr_minor: 0 };
  const income = (flag) => ({ role: null, nature: 'income', source_tax_code: flag, dr_minor: 0, cr_minor: 38100 });
  assert.strictEqual(Tax.classify([atoLine, gstLine, income('not_reported')], kit, false).kind, 'settlement', 'ATO set-off with a BAS-excluded credit is a settlement, its GST is no output tax');
  assert.strictEqual(Tax.classify([atoLine, gstLine, income(null)], kit, false).kind, 'output', 'the same journal on an ordinary income ledger is still read as output');
  const bankLine = { role: 'bank', nature: 'asset', is_money: true, dr_minor: 1571200, cr_minor: 0 };
  assert.strictEqual(Tax.classify([bankLine, gstLine, income('not_reported')], kit, false).kind, 'output', 'a flagged ledger in a sale with a bank line is still the sale it says');
  n += 3;
  // the real store function, asked through a handle that records the statement: the clause is there once b951 is, and the statement is the old one before it (fail-closed: nothing hidden on a database that cannot say)
  const schema = require('../lib/schema'), Real = require('../lib/books-store-source-tax'), held = schema.hasColumn, asked = [];
  const db = { query: async (sql, params) => { asked.push({ sql, params }); return { rows: [] }; } };
  schema.hasColumn = async () => true;
  await Real.taxedIncomeLines(db, E, '2026-06-01', '2026-06-30', 'gst_collected', ['sales']);
  schema.hasColumn = async () => false;
  await Real.taxedIncomeLines(db, E, '2026-06-01', '2026-06-30', 'gst_collected', ['sales']);
  assert.ok(/source_tax_code[^]*<> ALL\(\$6::text\[\]\) OR l\.has_money/.test(asked[0].sql) && asked[0].params.length === 7 && asked[0].params[5].includes('not_reported'), 'taxedIncomeLines carries the BAS-excluded clause and its words');
  assert.ok(!/source_tax_code/.test(asked[1].sql) && asked[1].params.length === 5, 'before b951 the statement is the old one');
  assert.strictEqual(await Real.setSourceTaxCode(db, E, 'x', 'not_reported'), false, 'before b951 nothing is written and it says so');
  schema.hasColumn = held;
  n += 3;
  console.log('   ok  bas-excluded-movein-1218: ' + n + ' checks (out of G1 · ordinary in · sale in · reversal nets · move-in id · SQL clause)');
})().catch((e) => { console.error('   FAIL ' + (e && e.stack)); process.exitCode = 1; });
