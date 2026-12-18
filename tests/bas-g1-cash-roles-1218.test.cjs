#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/bas-g1-cash-roles-1218.test.cjs — AU cash-basis BAS G1 on a MOVED-IN book (BAS-G1-CASH-1218): income on a ledger with no sales role must reach G1 as what was PAID, not as what was invoiced.
 * Contract: books-cash-docs.cashInputs gives a sale's income line the same role the accrual return reads it under (books-period-taxed.addTaxedRows: sales_taxed_other), so the pack's cash merge removes the
 *   invoice's posted income and adds the paid share. Hand figures (cents): INV-A 100000 + GST 10000 on ledger 4001 (no sales role), part paid 55000 on 2026-07-20 -> G1 55000, 1A 5000.
 *   INV-B 200000 + GST 20000 invoiced the same day, nothing paid -> adds 0 (accrual would add 220000). A direct sale paid at once 30000 + GST 3000 (no document) stays: G1 55000 + 33000 = 88000, 1A 8000.
 *   An opening document keeps its own role (it is in no accrual row), a purchase document keeps its own roles, an entry with no output tax is not re-roled.
 * The accrual rows are built the way books-period-taxed.addTaxedRows builds them (role sales_taxed_other for the taxed income of a non-sales ledger); the engine is the pack's returns.basis.read and bas().
 * OWNS      the stored test of the G1 role rule.   CALLED BY scripts/guards.cjs.   CARD 14-accounting
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const E = require('../lib/books-engines');
const CD = require('../lib/books-cash-docs');
const au = E.packs().packFor('AU');
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('  ok   ' + name); };

const chart = [
  { code: '4001', role: null, nature: 'income', name: 'Sales (moved in)' }, { code: '4000', role: 'sales', nature: 'income', name: 'Sales' },
  { code: '2200', role: 'gst_collected', nature: 'liability' }, { code: '1100', role: 'debtors', nature: 'asset' }, { code: '5001', role: null, nature: 'expense' }, { code: '2100', role: 'creditors', nature: 'liability' }
];
const bill = (ref, entry, extra) => Object.assign({ ref, side: 'receivable', party_id: 'p1', entry_id: entry, currency: 'AUD', amount_minor: 0, kind: 'invoice', doc_day: '2026-07-01', posting_day: '2026-07-01', reversed: false }, extra);
const line = (entry, code, dr, cr) => ({ entry_id: entry, code, dr_minor: dr, cr_minor: cr, tax_rate: null });
const handleOf = (bills, lines, allocs) => ({ query: async (sql) => ({ rows: /FROM party_item b JOIN journal_entry/.test(sql) ? bills : /payer_kind/.test(sql) ? allocs : /journal_line l JOIN ledger_account/.test(sql) ? lines : [] }) });
const timeline = [{ from: '1900-01-01', basis: 'cash' }];
const ctx = { pack: au, chart };

const inputsOf = async (bills, lines, allocs) => CD.cashInputs(handleOf(bills, lines, allocs), 'e', ctx, '2026-07-01', '2026-07-31');
const rolesOfDoc = async (bills, lines) => (await inputsOf(bills, lines, [])).documents[0].lines.map((one) => one.role);
/** the accrual rows of the month as the return builds them: taxed income of a non-sales ledger as sales_taxed_other, the GST, plus any direct sale */
const accrualRows = (extra) => [{ role: 'sales_taxed_other', dr_minor: 0, cr_minor: 300000 }, { role: 'gst_collected', dr_minor: 0, cr_minor: 30000 }].concat(extra || []);
const labelsOf = (inputs, accrual) => {
  const read = au.returns.basis.read(accrual, { start: '2026-07-01', end: '2026-07-31', timeline, documents: inputs.documents, allocations: inputs.allocations });
  assert.strictEqual(read.ok, true);
  return au.returns.bas({ period: '2026-Q1' }, read.rows).labels;
};
const boxOf = (labels, code) => Number(labels[code].minor);

(async () => {
  const bills = [bill('INV-A', 'ea', { amount_minor: -110000 }), bill('INV-B', 'eb', { amount_minor: -220000 })];
  const lines = [line('ea', '1100', 110000, 0), line('ea', '4001', 0, 100000), line('ea', '2200', 0, 10000), line('eb', '1100', 220000, 0), line('eb', '4001', 0, 200000), line('eb', '2200', 0, 20000)];
  const allocs = [{ doc: 'INV-A', payer: 'R1', item_id: 1, currency: 'AUD', amount_minor: 55000, day: '2026-07-20', payer_kind: 'payment', reversed: false }];

  await ok('a role-less income ledger in a taxed sale reads under the accrual return\'s own role; the receivable and the GST keep theirs', async () => {
    const inputs = await inputsOf(bills, lines, allocs);
    assert.deepStrictEqual(inputs.documents[0].lines.map((one) => one.role), ['debtors', 'sales_taxed_other', 'gst_collected']);
    assert.deepStrictEqual(inputs.documents[0].posted.map((one) => one.role), ['sales_taxed_other', 'gst_collected']);
  });
  await ok('G1 and 1A of the month are what was PAID (55000 / 5000), the unpaid invoice adds nothing; with a 30000+3000 direct sale G1 88000, 1A 8000', async () => {
    const inputs = await inputsOf(bills, lines, allocs);
    const alone = labelsOf(inputs, accrualRows());
    assert.strictEqual(boxOf(alone, 'G1'), 55000);
    assert.strictEqual(boxOf(alone, '1A'), 5000);
    const direct = labelsOf(inputs, accrualRows([{ role: 'sales_taxed_other', dr_minor: 0, cr_minor: 30000 }, { role: 'gst_collected', dr_minor: 0, cr_minor: 3000 }]));
    assert.strictEqual(boxOf(direct, 'G1'), 88000);
    assert.strictEqual(boxOf(direct, '1A'), 8000);
  });
  await ok('the old reading (the ledger CODE as the role) gives G1 305000 against the hand 55000, so this test fails when the fix is undone', async () => {
    const inputs = await inputsOf(bills, lines, allocs);
    const undone = (one) => (one.role === 'sales_taxed_other' ? Object.assign({}, one, { role: one.code }) : one);
    inputs.documents.forEach((doc) => { doc.lines = doc.lines.map(undone); doc.posted = doc.posted.map(undone); });
    assert.strictEqual(boxOf(labelsOf(inputs, accrualRows()), 'G1'), 305000, 'unfixed: the whole invoiced income 300000 stays, plus the net GST 5000');
  });
  await ok('a sales-role ledger and a purchase document keep their own roles; an opening document is not re-roled (it is in no accrual row)', async () => {
    assert.deepStrictEqual(await rolesOfDoc([bills[0]], [line('ea', '1100', 110000, 0), line('ea', '4000', 0, 100000), line('ea', '2200', 0, 10000)]), ['debtors', 'sales', 'gst_collected']);
    const opening = bill('OPEN', 'eo', { kind: 'opening_balance', amount_minor: -110000 });
    assert.deepStrictEqual(await rolesOfDoc([opening], [line('eo', '1100', 110000, 0), line('eo', '4001', 0, 100000), line('eo', '2200', 0, 10000)]), ['debtors', '4001', 'gst_collected']);
    const purchase = bill('BILL', 'eb2', { side: 'payable', amount_minor: 110000 });
    const roles = await rolesOfDoc([purchase], [line('eb2', '5001', 100000, 0), line('eb2', '2200', 10000, 0), line('eb2', '2100', 0, 110000)]);
    assert.ok(!roles.includes('sales_taxed_other'));
  });
  await ok('an entry with no output tax line is not re-roled: the accrual return does not read it as taxed income either', async () => {
    assert.deepStrictEqual(await rolesOfDoc([bills[0]], [line('ea', '1100', 100000, 0), line('ea', '4001', 0, 100000)]), ['debtors', '4001']);
  });
  await ok('DRIFT GUARD: the accrual SQL (Store.taxedIncomeLines) and the cash reader (roleReaderOf) state the same predicate: income nature, role outside the sales set, entry carrying the output tax role, opening entries left out', async () => {
    const fs = require('fs'), path = require('path');
    const sql = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-store-source-tax.js'), 'utf8').split('async function taxedIncomeLines')[1].split('\n}\n')[0];
    const js = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-cash-docs.js'), 'utf8').split('function roleReaderOf')[1].split('\n}\n')[0];
    assert.ok(/a\.nature = 'income'/.test(sql) && /chartRow\.nature === 'income'/.test(js), 'income nature');
    assert.ok(/COALESCE\(a\.role, ''\) <> ALL\(\$5::text\[\]\)/.test(sql) && /!skip\.includes\(chartRow\.role \|\| ''\)/.test(js) && /Taxed\.salesRolesOf\(ctx\.chart\)/.test(js), 'role outside the sales set (the same salesRolesOf list)');
    assert.ok(/bool_or\(l\.account_id = ANY\(ids\.tax_ids\)\) OVER \(PARTITION BY l\.entry_id\)/.test(sql) && /roleOf\(line\.code\) === outputRole/.test(js), 'entry carries the output tax role');
    assert.ok(/is_opening IS NOT TRUE/.test(sql) && /opening_balance/.test(js), 'opening entries are in neither');
    assert.ok(/Taxed\.taxedOtherRoleOf\(outputRole\)/.test(js) && /Taxed\.singleOutputRole\(ctx\.pack\)/.test(js), 'the role word and the output role come from books-period-taxed');
  });
  console.log(pass + ' passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
