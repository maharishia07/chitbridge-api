#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/bank-finish-1217.test.cjs — bank flow v2 finish (17 Dec 2026), api half: the layout kept per account (b943) and control g (lines parked in Suspense block the sign-off).
 * HAND FIGURES  layout: two files of one account, the older with preset 'cba', the newer with columns date 0, narration 1, debit 2, credit 3 → the account's layout is the NEWER one.
 *               Suspense: October 2026 sign-off (1 to 31 Oct); a park of 50.00 (5000) dated 12 Oct blocks; a park of 20.00 dated 28 Sep (an older month) does not; after the clear (no item) it passes.
 * OWNS      the offline checks of layoutOf / layoutsOf (lib/bank-statement-file.js) and suspenseRefusal (lib/bank-rec-signoff.js) and the wiring of the last into appendStatement.   CALLED BY scripts/guards.cjs.   CARD  16-finance/bank-reconciliation-and-bank-rail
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
const money = (minor) => (minor / 100).toFixed(2);
const item = (date, amount) => ({ ref: 'bank:x', entry_no: 'E' + amount, date, amount_minor: amount, side: 'cr', days_open: 5 });
t('suspense: one 50.00 line parked on 12 Oct blocks the October sign-off with the words and the code', () => {
  const refusal = SO.suspenseRefusal({ items: [item('2026-10-12', 5000)] }, '2026-10-01', '2026-10-31', money, 'AUD');
  assert.strictEqual(refusal.code, 'BANK_SIGNOFF_SUSPENSE');
  assert.strictEqual(refusal.status, 409);
  assert.ok(/1 line is parked in Suspense for this month \(50\.00, oldest 2026-10-12\)/.test(refusal.message), refusal.message);
});
t('suspense: two lines are counted and summed (50.00 + 30.00 = 80.00)', () => {
  const refusal = SO.suspenseRefusal({ items: [item('2026-10-02', 5000), item('2026-10-20', 3000)] }, '2026-10-01', '2026-10-31', money, 'AUD');
  assert.ok(/2 lines are parked in Suspense for this month \(80\.00, oldest 2026-10-02\)/.test(refusal.message), refusal.message);
});
t('suspense: an item parked in September (20.00) does not block October; nothing parked passes', () => {
  assert.strictEqual(SO.suspenseRefusal({ items: [item('2026-09-28', 2000)] }, '2026-10-01', '2026-10-31', money, 'AUD'), null);
  assert.strictEqual(SO.suspenseRefusal(null, '2026-10-01', '2026-10-31', money, 'AUD'), null);
});
t('suspense: the sign-off door asks the gate before it parks or appends (undo the call and this fails)', () => {
  const route = fs.readFileSync(path.join(API, 'routes', 'books.js'), 'utf8'), log = fs.readFileSync(path.join(API, 'lib', 'bank-rec-log.js'), 'utf8');
  const door = route.indexOf('await BANK_LOG.suspenseGate(handle, entity, account, body, curOf(req))');
  assert.ok(door > 0 && door < route.indexOf('lockedWait.heldIfLocked(handle, entity, req.books, body.period_to)'), 'the gate comes before the locked-month wait');
  assert.ok(/await Signoff\.suspenseMustBeCleared\(db, e, account, body\.period_from, body\.period_to, currency\)/.test(log) && !/suspenseMustBeCleared\(db, e, account, from, to, currency\)/.test(log), 'the gate reads the body dates and appendStatement itself stays a plain write');
  assert.strictEqual(typeof require(path.join(API, 'lib', 'bank-rec-log.js')).suspenseGate, 'function');
});
console.log(fail ? fail + ' FAILED' : 'all ok');
process.exitCode = fail ? 1 : 0;
