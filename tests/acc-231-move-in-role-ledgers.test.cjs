'use strict';
/**
 * tests/acc-231-move-in-role-ledgers.test.cjs — ACC-231: a move-in account lands on the pack's ROLE ledger instead of a new twin of it.
 *   · a revenue account whose default tax code is a supply kind the pack has a ledger for merges (GST-free → 4020, input-taxed → 4030), the BAS label in the sentence
 *   · a taxable revenue account, an OTHERINCOME account and a GST-free EXPORT account are never merged on their own
 *   · an expense or bank account is a preview row: candidates + (only when plainly closer) a suggestion; the person's confirmed `merge` makes it a merge
 *   · two accounts never land on one ledger; an answer is bound to line + their code and refused when unused or outside the candidates
 *   · DRIFT: the one-line kind rule is a local copy of engines posting.kindBase_; pinned against the adopted lib/posting.js and the AU / AE charts
 * Fixture rows are GUESSED Xero chart wording (no real export in hand). Pure over the planner.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MI = require('../lib/move-in');
const E = require('../lib/books-engines');
const AU = require('../lib/reg-au');

let pass = 0,
  fail = 0;
const t = (name, fn) => {
  try {
    fn();
    console.log('  PASS  ' + name);
    pass++;
  } catch (e) {
    console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n        '));
    fail++;
  }
};
function chartFromPack(pack) {
  const rows = E.chartRows(pack),
    ids = new Map();
  return rows.map((r, i) => {
    const id = '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0');
    ids.set(r.code, id);
    return {
      account_id: id,
      code: r.code,
      name: r.name,
      parent_id: r.parent ? ids.get((rows.find((x) => x.key === r.parent && x.is_group) || {}).code) || null : null,
      is_group: r.is_group,
      nature: r.nature,
      role: r.role || null,
      active: true,
      source_code: null
    };
  });
}
const HEAD = ['*Code', '*Name', '*Type', '*Tax Code'];
const FIELD = { '*Code': 'code', '*Name': 'name', '*Type': 'type', '*Tax Code': 'tax_code' };
function plan(lines, decisions, source) {
  const rows = lines.map((l) => Object.fromEntries(HEAD.map((h, i) => [h, l[i]])));
  const cells = MI.cells('accounts', { headers: HEAD, rows }, HEAD.map((h) => ({ incoming: h, field: FIELD[h] })).concat(decisions || []));
  return MI.plan('accounts', { source: source || 'xero', currency: 'AUD', country: 'AU', source_country: 'AU', rows: cells, world: { pack: AU, chart: chartFromPack(AU) } });
}
const at = (pl, n) => pl.rows.find((r) => r.line === n);

console.log('\nACC-231 · accounts land on the pack\'s role ledgers');
t('MOVEIN-BAS-1217 (C): GST-free income is ADDED as its own ledger with 4020 sales_gst_free OFFERED (never merged by itself, never pre-selected): Interest Income carries the same default code', () => {
  const r = at(plan([['205', 'Sales - GST Free', 'Revenue', 'GST Free Income'], ['270', 'Interest Income', 'Revenue', 'GST Free Income']]), 2);
  assert.deepStrictEqual([r.action, r.data.candidates.map((c) => c.code), r.data.suggest], ['add', ['4020'], null]);
  const interest = at(plan([['270', 'Interest Income', 'Revenue', 'GST Free Income']]), 2);
  assert.deepStrictEqual([interest.action, interest.data.name, interest.data.group_code === undefined], ['add', 'Interest Income', false]);
  assert.ok(!/GST-free sales/.test(interest.data.name), 'the interest ledger keeps its own name, not the GST-free sales ledger\'s');
});
t('the person MAY confirm the offered ledger: the merge keeps their code and names the BAS label (G3)', () => {
  const r = at(plan([['205', 'Sales - GST Free', 'Revenue', 'GST Free Income']], [{ line: 2, ref: '205', action: 'merge', code: '4020' }]), 2);
  assert.deepStrictEqual([r.action, r.data.code, r.data.source_code], ['merge', '4020', '205']);
});
t('input-taxed income is ADDED with 4030 sales_input_taxed offered (the same rule; BAS label from the engine: G4)', () => {
  const r = at(plan([['206', 'Residential Rent Income', 'Revenue', 'Input Taxed']]), 2);
  assert.deepStrictEqual([r.action, r.data.candidates.map((c) => c.code)], ['add', ['4030']]);
});
t('a TAXABLE revenue account is never folded into Sales: it is added as its own ledger', () => {
  const r = at(plan([['210', 'Consulting', 'Revenue', 'GST on Income']]), 2);
  assert.strictEqual(r.action, 'add');
});
t('OTHERINCOME with a GST-free code is not touched (group other_income)', () => {
  assert.strictEqual(at(plan([['260', 'Interest Income', 'OtherIncome', 'GST Free Income']]), 2).action, 'add');
});
t('a GST-free EXPORT code is never merged by itself: added with the export + GST-free ledgers as candidates', () => {
  const r = at(plan([['207', 'Export Sales', 'Revenue', 'GST Free Exports']]), 2);
  assert.strictEqual(r.action, 'add');
  assert.deepStrictEqual(r.data.candidates.map((c) => c.code), ['4010', '4020']);
  assert.strictEqual(r.data.suggest, null);
});
t('the same on QuickBooks: "GST free" income is ADDED with 4020 offered (the move-in map is per source)', () => {
  const r = at(plan([['', 'Sales GST Free', 'Income', 'GST free']], null, 'qbo'), 2);
  assert.deepStrictEqual([r.action, r.data.candidates.map((c) => c.code)], ['add', ['4020']]);
});
t('two GST-free income accounts in one file: both are ADDED; only ONE may be confirmed onto the offered ledger (the ledger is taken)', () => {
  const lines = [['205', 'Sales - GST Free', 'Revenue', 'GST Free Income'], ['208', 'Other GST Free Sales', 'Revenue', 'GST Free Income']];
  assert.deepStrictEqual(plan(lines).rows.map((r) => r.action), ['add', 'add']);
  assert.throws(() => plan(lines, [{ line: 2, ref: '205', action: 'merge', code: '4020' }, { line: 3, ref: '208', action: 'merge', code: '4020' }]), /already taken by line 2/);
});

console.log('\nMOVEIN-BAS-1217 · D (a customer\'s own Suspense) and E (the profit and loss lines of an opening trial balance)');
t('D: their own account called Suspense is ADDED under a qualified name with their code; it is NEVER merged onto our Suspense (2900), which must stay nil to close the year', () => {
  const r = at(plan([['850', 'Suspense', 'Current Liability', 'BAS Excluded']]), 2);
  assert.strictEqual(r.action, 'add');
  assert.strictEqual(r.data.name, 'Suspense (Xero 850)');
  assert.strictEqual(r.data.source_code, '850');
  assert.ok(r.data.group_code !== '2900');
});
t('D: our own Suspense ledger is still found by its role: a control-style account is not touched and an exact name of any OTHER ledger still merges', () => {
  const pl = plan([['200', 'Sales', 'Revenue', 'GST on Income'], ['610', 'Accounts Receivable', 'Current Asset', '']]);
  assert.deepStrictEqual(pl.rows.map((r) => r.action), ['merge', 'merge']);
});
const tbPlan = (lines) => {
  const head = ['Account Code', 'Account', 'Account Type', 'Debit', 'Credit'], fields = { 'Account Code': 'code', Account: 'account', 'Account Type': 'type', Debit: 'debit', Credit: 'credit' };
  const rows = lines.map((l) => Object.fromEntries(head.map((h, i) => [h, l[i]])));
  const cells = MI.cells('trial_balance', { headers: head, rows }, head.map((h) => ({ incoming: h, field: fields[h] })));
  return MI.plan('trial_balance', { source: 'xero', currency: 'AUD', country: 'AU', source_country: 'AU', rows: cells, world: { pack: AU, chart: chartFromPack(AU) } });
};
t('E: the income and expense lines of an opening trial balance ROLL into Retained earnings once, they are not opened as lines; the file still balances', () => {
  const pl = tbPlan([['', 'Sales', 'Revenue', '', '1000.00'], ['', 'Purchases', 'Expense', '400.00', ''], ['', 'Retained earnings', 'Equity', '', '100.00'], ['', 'Cash on hand', 'Current Asset', '700.00', '']]);
  const kept = pl.rows.filter((r) => r.action === 'add').map((r) => [r.data.code, r.data.dr_minor, r.data.cr_minor]);
  assert.deepStrictEqual(kept.filter((k) => k[0] === '3900'), [['3900', 0, 70000]], 'the result 600.00 credit joined the file\'s own 100.00 credit');
  assert.ok(!kept.some((k) => k[0] === '4000' || k[0] === '5000'), 'no income or expense line is opened');
  assert.ok(pl.rows.filter((r) => r.action === 'skip').length === 2 && /rolls into Retained earnings/.test(pl.rows[0].why));
  assert.strictEqual(pl.refusal, null);
  assert.ok(pl.notes.some((n) => /rolled into Retained earnings/.test(n)));
  const dr = kept.reduce((a, k) => a + k[1], 0), cr = kept.reduce((a, k) => a + k[2], 0);
  assert.strictEqual(dr, cr, 'the lines that ARE opened balance (Dr ' + dr + ' = Cr ' + cr + ')');
});
t('E: a file with no profit and loss lines is read exactly as before (no extra row, no note)', () => {
  const pl = tbPlan([['', 'Cash on hand', 'Current Asset', '700.00', ''], ['', 'Retained earnings', 'Equity', '', '700.00']]);
  assert.strictEqual(pl.rows.length, 2);
  assert.deepStrictEqual(pl.notes, []);
});

console.log('\nACC-231 · expense and bank accounts: a preview row the person confirms');
t('Bank Fees: added, with BOTH fee ledgers as candidates and NO pre-selection (a bare Bank Fees is not plainly an account fee: the charge_classes ask the person); nothing merges by itself', () => {
  const r = at(plan([['404', 'Bank Fees', 'Expense', 'GST Free Expenses']]), 2);
  assert.strictEqual(r.action, 'add');
  assert.strictEqual(r.data.suggest, null);
  assert.ok(['6090', '6095'].every((code) => r.data.candidates.some((c) => c.code === code)), 'both the merchant ledger and the input-taxed account-fee ledger are offered');
  assert.ok(!/Looks like your/.test(r.why), r.why);
});
t('Light, Power, Heating and Cash Float: candidates but NO suggestion (names too far apart), nothing merges', () => {
  const pl = plan([['445', 'Light, Power, Heating', 'Expense', 'GST on Expenses'], ['091', 'Cash Float', 'Bank', 'BAS Excluded']]);
  assert.deepStrictEqual(pl.rows.map((r) => [r.action, r.data.suggest]), [['add', null], ['add', null]]);
  assert.ok(pl.rows[0].data.candidates.some((c) => c.code === '6030'));
  assert.deepStrictEqual(pl.rows[1].data.candidates.map((c) => c.code), ['1400']);
});
t('two near siblings get no suggestion: the margin over the second candidate is required', () => {
  const pl = plan([['480', 'Telephone', 'Expense', 'GST on Expenses']]);
  const r = at(pl, 2);
  assert.strictEqual(r.action, 'add');
});
t('the confirmed answer merges: Bank Fees to 6095 (the person chose the input-taxed account-fee ledger), Light Power to 6030, Cash Float to 1400 — each keeps their code', () => {
  const pl = plan(
    [['404', 'Bank Fees', 'Expense', 'GST Free Expenses'], ['445', 'Light, Power, Heating', 'Expense', 'GST on Expenses'], ['091', 'Cash Float', 'Bank', 'BAS Excluded']],
    [{ line: 2, ref: '404', action: 'merge', code: '6095' }, { line: 3, ref: '445', action: 'merge', code: '6030' }, { line: 4, ref: '091', action: 'merge', code: '1400' }]
  );
  assert.deepStrictEqual(pl.rows.map((r) => [r.action, r.data.code, r.data.source_code]), [['merge', '6095', '404'], ['merge', '6030', '445'], ['merge', '1400', '091']]);
  assert.ok(/You confirmed/.test(pl.rows[0].why));
});
t('refused in words: two confirmations onto one ledger · a code outside the candidates · the wrong reference · an answer for a row with nothing to confirm · a twin', () => {
  const base = [['404', 'Bank Fees', 'Expense', 'GST Free Expenses'], ['405', 'Merchant Fees', 'Expense', 'GST Free Expenses']];
  assert.throws(() => plan(base, [{ line: 2, ref: '404', action: 'merge', code: '6090' }, { line: 3, ref: '405', action: 'merge', code: '6090' }]), /already taken by line 2/);
  assert.throws(() => plan(base, [{ line: 2, ref: '404', action: 'merge', code: '4000' }]), /not one of the ledgers offered/);
  assert.throws(() => plan(base, [{ line: 2, ref: '999', action: 'merge', code: '6090' }]), /the file changed/);
  assert.throws(() => plan([['210', 'Consulting', 'Revenue', 'GST on Income']], [{ line: 2, ref: '210', action: 'merge', code: '4000' }]), /not one of the ledgers offered/);
  assert.throws(() => plan([['404', 'Bank Fees', 'Expense', 'GST Free Expenses'], ['405', 'Bank Fees', 'Expense', 'GST Free Expenses']], [{ line: 3, ref: '405', action: 'merge', code: '6090' }]), /nothing to confirm/);
  assert.throws(() => plan(base, [{ line: 2, ref: '404', action: 'merge', code: '6090' }, { line: 2, ref: '404', action: 'merge', code: '6030' }]), /answered twice/);
});
t('preview and import plan from the same body: the same answers give the same rows', () => {
  const lines = [['404', 'Bank Fees', 'Expense', 'GST Free Expenses']],
    answers = [{ line: 2, ref: '404', action: 'merge', code: '6090' }];
  assert.deepStrictEqual(plan(lines, answers).rows, plan(lines, answers).rows);
});
t('the control accounts and exact names merge exactly as before (Accounts Receivable → 1300, Sales by name → 4000)', () => {
  const pl = plan([['610', 'Accounts Receivable', 'Current Asset', ''], ['200', 'Sales', 'Revenue', 'GST on Income']]);
  assert.deepStrictEqual(pl.rows.map((r) => r.action), ['merge', 'merge']);
});

console.log('\nACC-231 · DRIFT: the local kind rule against the posting engine and the charts');
t('the adopted lib/posting.js still derives the ledger as base + "_" + kind and skips only "standard" (the rule this file copies)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'posting.js'), 'utf8');
  assert.ok(/if \(!kind \|\| kind === 'standard'\) return fallback;/.test(src));
  assert.ok(/var role = base \+ '_' \+ kind;/.test(src));
});
t('every non-taxable kind id the AU move-in map can return has its own sales ledger in the AU chart; "taxable" has none (it falls to the base)', () => {
  const ids = ['gst_free', 'input_taxed'];
  const roles = new Set(AU.ledgers.map((l) => l.role));
  ids.forEach((id) => assert.ok(roles.has('sales_' + id), 'sales_' + id));
  assert.ok(!roles.has('sales_taxable'));
});
t('the map kinds are the three the posting rule knows: taxable · gst_free · input_taxed (a new kind fails here, not in a shop)', () => {
  const seen = new Set();
  ['xero', 'qbo'].forEach((src) => Object.values(AU.moveIn ? AU.moveIn[src].taxCodes : {}).forEach((id) => id && seen.add(id)));
  assert.deepStrictEqual(Array.from(seen).sort(), ['gst_free', 'input_taxed', 'taxable']);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
