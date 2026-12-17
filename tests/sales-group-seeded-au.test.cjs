// @guard
'use strict';
/**
 * tests/sales-group-seeded-au.test.cjs — walk 16 Dec 2026 (BIZ-new-1): on a chart SEEDED BY THE AU PACK ITSELF (books switched on through the real door, in-memory ledger), the Sales and
 * cost-of-sales ledgers hang under their pack groups, and a ledger the person (or a move-in) adds under the Sales group is Sales, one under other income is not; one added under the
 * Purchases group is cost of sales, one under the expense group is not. Before the fix 4000 had no parent (parent_code null) and 4010 sat under the ledger 4000.
 * HAND (AU pack 1.0): 4000 Sales and 4010 Export sales -> G4000; 5000 Purchases -> G5000.
 * Run: node tests/sales-group-seeded-au.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 */
const { rig, counter } = require('./support/books-manual-rig.cjs');
const { ok, done } = counter();
const AU_SHOP = { country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };
(async () => {
  const R = await rig(AU_SHOP); if (!R) return;
  const { q, X, SHOP } = R;
  const chart = ((await q('GET', '/accounts')).body.accounts || []), byCode = (code) => chart.find((item) => String(item.code) === code) || {};
  ok('seeded AU: Sales 4000 sits under G4000 (it had no parent)', byCode('4000').parent_code === 'G4000', JSON.stringify(byCode('4000')));
  ok('seeded AU: Export sales 4010 sits under G4000, not under the ledger 4000', byCode('4010').parent_code === 'G4000', JSON.stringify(byCode('4010')));
  ok('seeded AU: Purchases 5000 sits under G5000', byCode('5000').parent_code === 'G5000', JSON.stringify(byCode('5000')));
  const otherIncomeGroup = { code: 'G4200' }, expenseGroup = { code: 'G6000' }; /* the AU pack's Other Income and Operating Expenses groups (read from chartRows) */
  const add = async (name, parent) => { const r = await q('POST', '/accounts', { name, parent_code: parent }); return r.body.account && r.body.account.code; };
  const gross = await add('Gross Receipts', 'G4000'), interest = await add('Interest income', otherIncomeGroup && otherIncomeGroup.code), freight = await add('Freight in', 'G5000'), rent = await add('Office rent', expenseGroup && expenseGroup.code);
  ok('the four ledgers were added', [gross, interest, freight, rent].every(Boolean), JSON.stringify([gross, interest, freight, rent]));
  const codes = await X.store.ledgerClassCodes(X.db, SHOP);
  ok('Sales: 4000, 4010 and the ledger added under the Sales group; not the one under other income', codes.sales.has('4000') && codes.sales.has('4010') && codes.sales.has(gross) && !codes.sales.has(interest), [...codes.sales].join());
  ok('cost of sales: 5000 and the ledger added under Purchases; not the expense-group ledger, not a sales ledger', codes.cost.has('5000') && codes.cost.has(freight) && !codes.cost.has(rent) && !codes.cost.has(gross), [...codes.cost].join());
  R.close();
  done();
})();
