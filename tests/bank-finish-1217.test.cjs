#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/bank-finish-1217.test.cjs — bank flow v2 finish (17 Dec 2026), api half: the layout kept per account (b943) and control g (lines parked in Suspense are said with the sign-off, they do not block it; Athi 28 Dec).
 * HAND FIGURES  layout: two files of one account, the older with preset 'cba', the newer with columns date 0, narration 1, debit 2, credit 3 → the account's layout is the NEWER one.
 *               Suspense: October 2026; one park of 50.00 (5000) → caveat 50.00; 50.00 and 30.00 → caveat 80.00. The signing itself, on a real database: tests/bank-parked-todo.realstack.cjs.
 * OWNS      the offline checks of layoutOf / layoutsOf (lib/bank-statement-file.js) and of the sign-off's Suspense caveat (lib/books-suspense.js).   CALLED BY scripts/guards.cjs.   CARD  16-finance/bank-reconciliation-and-bank-rail
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bank_finish_1217_test_secret_at_least_32_chars';
const path = require('path'), assert = require('assert'), fs = require('fs');
const API = path.join(__dirname, '..');
const BSF = require(path.join(API, 'lib', 'bank-statement-file.js'));
const SO = require(path.join(API, 'lib', 'bank-rec-signoff.js'));
let fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok   ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n         ' + String((e && e.message) || e).slice(0, 400)); } };
const refusedWith = (fn, code) => { try { fn(); } catch (e) { assert.strictEqual(e.code, code); return; } assert.fail('not refused: ' + code); };

t('layout: a preset and a column map are kept as given', () => {
  assert.deepStrictEqual(BSF.layoutOf({ layout: { preset: 'cba', columns: { date: 0, narration: 1, debit: 2, credit: 3 } } }), { preset: 'cba', columns: { date: 0, narration: 1, debit: 2, credit: 3 } });
  assert.strictEqual(BSF.layoutOf({}), null);
  assert.strictEqual(BSF.layoutOf({ layout: {} }), null);
});
t('layout: an unknown key, a field not in the list, a column over 99 and an over-long preset are refused in words', () => {
  refusedWith(() => BSF.layoutOf({ layout: { script: 'x' } }), 'LAYOUT_INVALID');
  refusedWith(() => BSF.layoutOf({ layout: { columns: { password: 1 } } }), 'LAYOUT_INVALID');
  refusedWith(() => BSF.layoutOf({ layout: { columns: { date: 100 } } }), 'LAYOUT_INVALID');
  const many = {}; ['date', 'value_date', 'narration', 'ref', 'cheque_no', 'debit', 'credit', 'amount', 'drcr', 'balance'].forEach((k) => { many[k] = 1; });
  assert.strictEqual(Object.keys(many).length, 10);
  assert.ok(BSF.layoutOf({ layout: { columns: many } }));
  refusedWith(() => BSF.layoutOf({ layout: { preset: 'a'.repeat(41) } }), 'LAYOUT_INVALID');
});
t('layout: the layout key is allowed in the body (not stripped as unknown)', () => {
  const text = 'Date,Description,Debit,Credit\r\n2026-10-01,Opening,,100.00\r\n';
  const sha256 = require('crypto').createHash('sha256').update(text, 'utf8').digest('hex');
  const given = BSF.validate({ account: '1020', period_from: '2026-10-01', period_to: '2026-10-31', currency: 'AUD', sha256, name: 'o.csv', text, layout: { preset: 'cba' } }, 'AUD');
  assert.deepStrictEqual(given.layout, { preset: 'cba' });
});
t('layout: the account\'s layout is its NEWEST file\'s (seq 2 over seq 1), per account', () => {
  const got = BSF.layoutsOf([{ account_id: 'a1', seq: '1', layout: { preset: 'cba' } }, { account_id: 'a1', seq: '2', layout: { columns: { date: 0 } } }, { account_id: 'a2', seq: '1', layout: { preset: 'nab' } }]);
  assert.deepStrictEqual(got.get('a1'), { columns: { date: 0 } });
  assert.deepStrictEqual(got.get('a2'), { preset: 'nab' });
});
t('layout: the migration file adds one nullable jsonb column and nothing else', () => {
  const sql = fs.readFileSync(path.join(API, 'migrations', 'b943_bank_statement_layout.sql'), 'utf8');
  assert.ok(/ADD COLUMN IF NOT EXISTS layout jsonb/.test(sql) && !/NOT NULL/.test(sql.replace(/^--.*$/gm, '')) && !/DROP TABLE|UPDATE |DELETE /.test(sql.replace(/^--.*$/gm, '')));
});
const Sus = require(path.join(API, 'lib', 'books-suspense.js'));
const money = (minor) => (minor / 100).toFixed(2);
const park = (entry_no, posting_date, signed_minor) => ({ entry_no, posting_date, signed_minor, source_ref: null, reverses_no: null, narration: null });
const caveat = (rows) => Sus.caveatOf(Object.assign(Sus.itemsOf(rows, '2026-10-31'), { currency: 'AUD' }), money);
t('suspense: with one 50.00 line parked the sign-off carries it as a caveat and Suspense still shows 50.00', () => {
  const said = caveat([park('MJ/1', '2026-10-12', -5000)]);
  assert.deepStrictEqual([said.count, said.items.map((i) => i.amount_minor), said.shop_total_minor, said.oldest], [1, [5000], -5000, '2026-10-12']);
  assert.ok(said.words.indexOf('50.00') >= 0, said.words);
});
t('suspense: two parked lines are counted and summed (50.00 + 30.00 = 80.00)', () => {
  const said = caveat([park('MJ/1', '2026-10-02', -5000), park('MJ/2', '2026-10-20', -3000)]);
  assert.deepStrictEqual([said.count, said.shop_total_minor, said.oldest], [2, -8000, '2026-10-02']);
  assert.ok(said.words.indexOf('80.00') >= 0, said.words);
});
t('suspense: a parked line is answered for the bank, so the sign-off never refuses for Suspense (Athi 28 Dec)', () => {
  const log = fs.readFileSync(path.join(API, 'lib', 'bank-rec-log.js'), 'utf8'), route = fs.readFileSync(path.join(API, 'routes', 'books.js'), 'utf8');
  assert.strictEqual(typeof SO.suspenseRefusal, 'undefined');
  assert.ok(log.indexOf('suspenseMustBeCleared') < 0 && route.indexOf('suspense_caveat: await withEntity(') > 0);
});
console.log(fail ? fail + ' FAILED' : 'all ok');
process.exitCode = fail ? 1 : 0;
