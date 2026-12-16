// @guard
'use strict';
/**
 * tests/au-move-in-class-choice.test.cjs - MOVEIN-DEPRECIATN-1 / MOVEIN-TYPE-NAMES-1 (15 Dec 2026, AU pack 1.0.11, Athi: "make it a switch rather than changing the type completely, it can be corrected").
 *   - Xero Depreciation lands as an EXPENSE by default and its row carries the switch ({ group, label, chosen }); the person's `group` answer flips it to "reduces fixed assets"
 *   - plain Assets / Liabilities (and an accumulated-depreciation NAME under a Depreciation type) are HELD with the choices, never auto-landed; an answer lands them
 *   - an answer is bound to its line + their code and is refused in words when the class is not one OFFERED, when the row has no choice, or when it is unused
 *   - the display type names real exports write (Non-current Asset, Cash and cash equivalents ...) now land on a group: no "No home" skip
 * Hand figures: the real Xero chart's Depreciation ledgers were 8,954.55 + 4,431.75 + 147.30 + 2,090.00 = 15,623.60 and landed as fixed assets (profit 15,623.60 too high).
 * Mutation: set DEPRECIATN back to non_current_assets in the pack, drop the CONTRA_NAME hold, or let groupPick_ accept a class not offered, and the matching test FAILS.
 * Pure over the planner (the same shape as tests/acc-231-move-in-role-ledgers.test.cjs).
 */
const assert = require('assert');
const MI = require('../lib/move-in');
const E = require('../lib/books-engines');
const AU = require('../lib/reg-au');
const CLASS = require('../lib/move-in-class');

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
const groupOf = (row) => row.data && row.data.group_code;

console.log('\nMOVEIN-DEPRECIATN-1 / TYPE-NAMES-1 · the class is a default the person can flip');
t('the adopted pack is AU 1.0.11 or later and carries the choices', () => {
  assert.ok(['1.0.11', '1.0.12'].includes(AU.version), 'the pack is 1.0.11 or 1.0.12 (1.0.12 keeps the 1.0.11 map)');
  assert.strictEqual(typeof AU.moveIn.choicesFor, 'function');
});
t('Xero Depreciation lands as an EXPENSE (operating_expenses) and the row carries the switch with expense chosen', () => {
  const r = at(plan([['416', 'Depreciation - Plant and Equipment', 'Depreciation', 'BAS Excluded']]), 2);
  assert.strictEqual(r.action, 'add');
  assert.strictEqual(AU.moveIn.groupFor('xero', 'Depreciation'), 'operating_expenses');
  assert.deepStrictEqual(r.data.choices.map((c) => [c.group, c.label, c.chosen]), [['operating_expenses', 'expense', true], ['non_current_assets', 'reduces fixed assets', false]]);
});
t('the person flips Depreciation to "reduces fixed assets": it lands under non-current assets, the sentence says so', () => {
  const r = at(plan([['416', 'Depreciation - Plant and Equipment', 'Depreciation', '']], [{ line: 2, ref: '416', action: 'group', value: 'non_current_assets' }]), 2);
  assert.strictEqual(r.action, 'add');
  assert.deepStrictEqual(r.data.choices.map((c) => c.chosen), [false, true]);
  assert.notStrictEqual(r.data.group_code, at(plan([['416', 'Depreciation - Plant and Equipment', 'Depreciation', '']]), 2).data.group_code);
});
t('an accumulated-depreciation NAME under a Depreciation type is HELD (never auto-landed as an expense), the fixed-asset side is the likely one', () => {
  for (const name of ['Accumulated Depreciation - Plant', 'Provision for depreciation', 'Acc. Dep Motor Vehicles']) {
    const r = at(plan([['715', name, 'Depreciation', '']]), 2);
    assert.strictEqual(r.action, 'hold', name);
    assert.strictEqual(r.code, 'group');
    assert.strictEqual(r.data.likely, 'non_current_assets');
    assert.ok(r.data.choices.find((c) => c.group === 'non_current_assets' && c.chosen));
  }
});
t('the other direction: an ordinary Depreciation EXPENSE name is NOT held, and a contra name under another type is not touched', () => {
  assert.strictEqual(at(plan([['416', 'Depreciation - Leasehold Improvements', 'Depreciation', '']]), 2).action, 'add');
  assert.strictEqual(at(plan([['440', 'Accumulated amortisation', 'Fixed Asset', '']]), 2).action, 'add');
});
t('a held accumulated-depreciation row lands once the person picks (either class); a pick outside the offer is refused in words', () => {
  const lines = [['715', 'Accumulated Depreciation - Plant', 'Depreciation', '']];
  const fixed = at(plan(lines, [{ line: 2, ref: '715', action: 'group', value: 'non_current_assets' }]), 2);
  assert.strictEqual(fixed.action, 'add');
  const exp = at(plan(lines, [{ line: 2, ref: '715', action: 'group', value: 'operating_expenses' }]), 2);
  assert.strictEqual(exp.action, 'add');
  assert.notStrictEqual(fixed.data.group_code, exp.data.group_code);
  assert.throws(() => plan(lines, [{ line: 2, ref: '715', action: 'group', value: 'sales' }]), /not one of the classes offered/);
});
t('plain Assets / Liabilities are held and asked (Xero and QuickBooks); an answer lands them', () => {
  for (const [src, type, want] of [['xero', 'Assets', 'non_current_assets'], ['xero', 'Liabilities', 'current_liabilities'], ['qbo', 'Assets', 'current_assets'], ['qbo', 'Liabilities', 'non_current_liabilities']]) {
    const lines = [['900', 'Something', type, '']];
    const held = at(plan(lines, [], src), 2);
    assert.strictEqual(held.action, 'hold', src + type);
    assert.strictEqual(held.data.likely, null);
    const landed = at(plan(lines, [{ line: 2, ref: '900', action: 'group', value: want }], src), 2);
    assert.strictEqual(landed.action, 'add', src + type);
  }
});
t('an answer is bound to its line and their code; one for a row with no choice, or unused, is refused', () => {
  assert.throws(() => plan([['416', 'Depreciation - Plant', 'Depreciation', '']], [{ line: 2, ref: '999', action: 'group', value: 'non_current_assets' }]), /the file changed/);
  assert.throws(() => plan([['300', 'Cash at bank', 'Bank', '']], [{ line: 2, ref: '300', action: 'group', value: 'bank_accounts' }]), /not one of the classes offered/);
  assert.throws(() => plan([['416', 'Depreciation - Plant', 'Depreciation', '']], [{ line: 7, ref: '416', action: 'group', value: 'non_current_assets' }]), /not in this file/);
});
t('display type names real exports write land on a group (no "No home" skip): Xero Non-Current Asset / Current Liability / Fixed Asset, QuickBooks Cash and cash equivalents / Owner\'s equity / Non-current assets', () => {
  const xero = [['1', 'A', 'Non-Current Asset', ''], ['2', 'B', 'Current Liability', ''], ['3', 'C', 'Fixed Asset', ''], ['4', 'D', 'Non-current Liability', ''], ['5', 'E', 'Current Asset', '']];
  const px = plan(xero);
  for (let n = 2; n <= 6; n++) assert.strictEqual(at(px, n).action, 'add', 'xero line ' + n + ' ' + at(px, n).why);
  const qbo = [['1', 'A', 'Cash and cash equivalents', ''], ['2', 'B', "Owner's equity", ''], ['3', 'C', 'Non-current assets', ''], ['4', 'D', 'Current liabilities', ''], ['5', 'E', 'Cost of sales', '']];
  const pq = plan(qbo, [], 'qbo');
  for (let n = 2; n <= 6; n++) assert.ok(at(pq, n).action !== 'skip' || !/No home/.test(at(pq, n).why || ''), 'qbo line ' + n);
});
t('MOVEIN-TYPE-NAMES-1: a type no map knows is ASKED (held with the chart groups), never skipped or guessed; a blank type stays a skip', () => {
  for (const src of ['xero', 'qbo']) {
    const r = at(plan([['1', 'A', 'Mystery type', '']], [], src), 2);
    assert.strictEqual(r.action, 'hold', src);
    assert.strictEqual(r.code, 'group');
    assert.ok(r.data.choices.length >= 8 && r.data.choices.every((c) => c.chosen === false), 'options, none chosen');
  }
  assert.strictEqual(at(plan([['1', 'A', '', '']]), 2).action, 'skip');
});
t('the unknown-type options never offer a control or system home (debtors, creditors, GST, retained earnings, suspense, overdraft): mutation = drop the control filter', () => {
  const r = at(plan([['1', 'A', 'Mystery type', '']]), 2);
  const offered = r.data.choices.map((c) => c.group);
  for (const g of ['trade_debtors', 'trade_creditors', 'gst_and_statutory', 'retained_earnings', 'suspense', 'bank_overdraft']) assert.ok(!offered.includes(g), g);
  for (const g of ['current_assets', 'non_current_assets', 'operating_expenses', 'sales', 'equity']) assert.ok(offered.includes(g), g);
});
t('a pick lands the unknown type under the chosen group; a pick outside the offer, or on a stale ref, is refused', () => {
  const lines = [['77', 'Widget reserve', 'Mystery type', '']];
  const landed = at(plan(lines, [{ line: 2, ref: '77', action: 'group', value: 'non_current_liabilities' }]), 2);
  assert.strictEqual(landed.action, 'add');
  assert.strictEqual(landed.data.group_code, at(plan([['77', 'Widget reserve', 'Non-current Liability', '']]), 2).data.group_code);
  assert.throws(() => plan(lines, [{ line: 2, ref: '77', action: 'group', value: 'trade_debtors' }]), /not one of the classes offered/);
  assert.throws(() => plan(lines, [{ line: 2, ref: '99', action: 'group', value: 'sales' }]), /the file changed/);
});
t('MOVEIN-DEPRECIATN-1 stays: Xero DEPRECIATN lands with operating expenses, not fixed assets', () => {
  const p = plan([['416', 'Depreciation - Plant', 'DEPRECIATN', ''], ['417', 'Depreciation - Vehicles', 'Depreciation', '']]);
  const exp = at(plan([['418', 'Rent', 'Expense', '']]), 2).data.group_code;
  for (const n of [2, 3]) assert.strictEqual(at(p, n).data.group_code, exp);
});

t('the row carries the reference an answer is bound to: their code, else their name (add row and held row)', () => {
  const coded = plan([['416', 'Depreciation - Plant', 'Depreciation', ''], ['715', 'Accumulated Depreciation - Plant', 'Depreciation', '']]);
  assert.strictEqual(at(coded, 2).data.ref, '416');
  assert.strictEqual(at(coded, 3).data.ref, '715');
  const bare = plan([['', 'Accumulated Depreciation - Plant', 'Depreciation', '']]);
  assert.strictEqual(at(bare, 2).data.ref, 'Accumulated Depreciation - Plant');
  const answered = plan([['', 'Accumulated Depreciation - Plant', 'Depreciation', '']], [{ line: 2, ref: at(bare, 2).data.ref, action: 'group', value: 'non_current_assets' }]);
  assert.strictEqual(at(answered, 2).action, 'add');
});

console.log('\nGST control account by name (the QuickBooks AU real export: "GST Liabilities Payable")');
t('QuickBooks "GST Liabilities Payable" is shown as a merge into the GST ledger (role gst_collected), so a cash shop\'s BAS reads it', () => {
  const r = at(plan([['', 'GST Liabilities Payable', 'Current liabilities', '']], [], 'qbo'), 2);
  assert.strictEqual(r.action, 'merge', r.why);
  assert.strictEqual(r.data.code, '2200', 'lands on the pack GST ledger (role gst_collected = 2200)');
  assert.ok(/GST/.test(r.why), r.why);
});
t('the other direction: other tax-looking liabilities (Luxury Car Tax, Income tax payable) are NOT merged into the GST ledger', () => {
  for (const name of ['Luxury Car Tax Liabilities', 'Income tax payable']) {
    const r = at(plan([['', name, 'Current liabilities', '']], [], 'qbo'), 2);
    assert.notStrictEqual(r.action, 'merge', name + ' ' + r.why);
  }
});

console.log('\nlib/move-in-class.js · unit per rule');
const OFFER = { default: 'operating_expenses', options: [{ group: 'operating_expenses', label: 'expense' }, { group: 'non_current_assets', label: 'reduces fixed assets' }] };
const refusal = (reason) => Object.assign(new Error(reason), { refused: true });
const DEPS = { badRequest: refusal, hold_: (line, what, code, sentence, data) => ({ line, what, action: 'hold', code, why: sentence, data }) };
t('classChoice: an older pack with no choicesFor gives null (fail closed to the old behaviour)', () => {
  assert.strictEqual(CLASS.classChoice({}, 'xero', 'Depreciation'), null);
  assert.deepStrictEqual(CLASS.classChoice({ choicesFor: () => OFFER }, 'xero', 'Depreciation'), OFFER);
});
t('groupPick: no answer gives null; an offered class is returned and marked used', () => {
  assert.strictEqual(CLASS.groupPick({ line: 2 }, OFFER, { code: '1', name: 'A' }, DEPS), null);
  const row = { line: 2, answer: { action: 'group', ref: '1', value: 'non_current_assets' } };
  assert.strictEqual(CLASS.groupPick(row, OFFER, { code: '1', name: 'A' }, DEPS), 'non_current_assets');
  assert.strictEqual(row.answer.used, true);
});
t('groupPick refuses a class not offered, a changed file, and any answer when there is no choice (refusal path, fail closed)', () => {
  const ask = (value, ref, choice) => () => CLASS.groupPick({ line: 2, answer: { action: 'group', ref, value } }, choice, { code: '1', name: 'A', what: 'A' }, DEPS);
  assert.throws(ask('sales', '1', OFFER), /not one of the classes offered/);
  assert.throws(ask('non_current_assets', '9', OFFER), /the file changed/);
  assert.throws(ask('non_current_assets', '1', null), /not one of the classes offered/);
});
t('needsPick: no default waits; an expense default waits only for a contra name; a picked row never waits', () => {
  assert.strictEqual(CLASS.needsPick({ default: null, options: OFFER.options }, null, 'X'), true);
  assert.strictEqual(CLASS.needsPick(OFFER, null, 'Accumulated Depreciation'), true);
  assert.strictEqual(CLASS.needsPick(OFFER, null, 'Depreciation expense'), false);
  assert.strictEqual(CLASS.needsPick(OFFER, 'non_current_assets', 'Accumulated Depreciation'), false);
  assert.strictEqual(CLASS.needsPick(null, null, 'X'), false);
});
t('holdForClass marks the fixed-asset side likely for a contra name and none otherwise', () => {
  assert.strictEqual(CLASS.holdForClass(DEPS, 2, 'A', 'Xero', 'Depreciation', OFFER, 'Acc. Dep Plant').data.likely, 'non_current_assets');
  assert.strictEqual(CLASS.holdForClass(DEPS, 2, 'A', 'Xero', 'Assets', { default: null, options: OFFER.options }, 'Thing').data.likely, null);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
