#!/usr/bin/env node
// @type: unit
/**
 * tests/bank-source-ref.test.cjs — R7-07: a Day book entry made from a bank line names that line (bank_line), so the auditor goes from the entry to the statement.
 * Contract: bank_line carries the statement line's key (and the bank account's code) for every source_ref form a bank door writes; any other entry carries null; the entry already carries made_by and recorded_at.
 * OWNS      the offline guard of lib/bank-source-ref.js and the Day book entry's bank_line.   CALLED BY scripts/guards.cjs.   CARD 14-accounting
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const sourceRef = require('../lib/bank-source-ref'); /* a static require, so the trace graph sees which test reaches the module */
const path = require('path');
const lib = (name) => require(path.join(__dirname, '..', 'lib', name));
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ok   ' + name); };
const FP = 'a1b2c3d4e5f60718293a4b5c';
ok('every bank source_ref form names its statement line', () => {
  const read = sourceRef.bankLineOf;
  assert.deepStrictEqual(read('ev:expense:bank:' + FP + '-6'), { fingerprint: FP, place: 6 });
  assert.deepStrictEqual(read('manual:bank:' + FP + '-12'), { fingerprint: FP, place: 12 });
  assert.deepStrictEqual(read('manual:bank:9f8e7d:3'), { file_hash: '9f8e7d', line_no: 3 });
  assert.deepStrictEqual(read('ev:other_income:bank:' + FP + '-1'), { fingerprint: FP, place: 1 });
});
ok('an entry from anywhere else has no bank line: refused as a bank ref, it fails closed to null (never invented)', () => {
  const read = sourceRef.bankLineOf;
  for (const ref of [null, '', 'walkin:till1:2026-10-01', 'pay:7f', 'ev:expense:abc', 'jet:1']) assert.strictEqual(read(ref), null, String(ref));
});
ok('the Day book entry carries bank_line, the bank account, who made it and when', () => {
  const line = { entry_id: 'e1', entry_no: 'MJ/2026-27/000006', posting_date: '2026-10-21', event_type: 'expense', narration: 'ACCOUNT KEEPING FEE', source_ref: 'ev:expense:bank:' + FP + '-6', by_name: 'Pat Lee', currency: 'AUD', recorded_at: '2026-11-29T02:30:00.000Z', dr_minor: 5000, cr_minor: 0 };
  const entries = lib('books-daybook').entriesOf([Object.assign({ line_no: 1, code: '6100', account_role: 'expense' }, line), Object.assign({ line_no: 2, code: '1100', account_role: 'bank', account_bank: true, dr_minor: 0, cr_minor: 5500 }, line)], new Map(), null);
  assert.strictEqual(entries.length, 1);
  assert.deepStrictEqual(entries[0].bank_line, { via: 'posted', file_name: null, line_no: 6, date: null, how: null, account_code: '1100' });
  assert.strictEqual(entries[0].made_by, 'Pat Lee');
  assert.ok(/^2026-11-29T02:30/.test(String(entries[0].recorded_at)), String(entries[0].recorded_at));
});
ok('Day book (Fable finding 4, 22 Dec): a SECOND bank ledger (no role) gives the statement link, a Sales line never does', () => {
  const line = { entry_id: 'e5', entry_no: 'MJ/2026-27/000009', posting_date: '2026-10-21', event_type: 'payment_received', narration: 'Receipt', source_ref: 'ev:payment_received:bank:' + FP + '-9', currency: 'AUD' };
  const second = lib('books-daybook').entriesOf([Object.assign({ line_no: 1, code: '1600', account_role: null, account_bank: true, dr_minor: 50000, cr_minor: 0 }, line), Object.assign({ line_no: 2, code: '1200', account_role: 'debtors', account_bank: false, dr_minor: 0, cr_minor: 50000 }, line)], new Map(), null);
  assert.strictEqual(second[0].bank_line && second[0].bank_line.account_code, '1600', 'ledger B (role null) is the statement account');
  const sales = lib('books-daybook').entriesOf([Object.assign({ line_no: 1, code: '4000', account_role: 'sales', account_bank: false, dr_minor: 0, cr_minor: 100 }, line)], new Map(), null);
  assert.ok(!sales[0].bank_line || !sales[0].bank_line.account_code, 'a line that is no bank ledger is never the statement account');
});
ok('an entry with no bank source has bank_line null, with no account code invented', () => {
  const entries = lib('books-daybook').entriesOf([{ entry_id: 'e2', entry_no: 'SV/1', posting_date: '2026-10-21', event_type: 'sale_bill', source_ref: 'walkin:t1:2026-10-21', line_no: 1, code: '1100', account_role: 'bank', account_bank: true, currency: 'AUD', dr_minor: 100, cr_minor: 0 }], new Map(), null);
  assert.strictEqual(entries[0].bank_line, null);
});
ok('ONE reader: the reconciliation exceptions count a bank line posted by either door (manual:bank: from /entries, ev:<kind>:bank: from /events)', () => {
  const posted = (ref, no) => ({ entry_id: 'id' + no, entry_no: 'MJ/' + no, source_ref: ref, posting_date: '2026-10-21', total_minor: 5000, currency: 'AUD' });
  const found = lib('bank-rec-log').exceptionsOf([posted('manual:bank:' + FP + '-6', 1), posted('ev:expense:bank:' + FP + '-7', 2), posted('ev:other_income:bank:9f8e7d:3', 3)], []);
  assert.deepStrictEqual(found.map((x) => x.entry_no + '@' + (x.place == null ? x.line_no : x.place)), ['MJ/1@6', 'MJ/2@7', 'MJ/3@3']);
  assert.strictEqual(sourceRef.bankRefIn('ev:expense:bank:' + FP + '-7'), 'bank:' + FP + '-7');
  assert.strictEqual(sourceRef.bankRefIn('manual:bank:9f8e7d:3'), 'bank:9f8e7d:3');
  assert.strictEqual(sourceRef.bankRefIn('pay:7f'), null);
  assert.ok(!/POSTED_REF|EVENT_REF/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'bank-rec-log.js'), 'utf8')), 'bank-rec-log holds no pattern of its own for a bank ref');
});
ok('SRC-1: the pay: door reads the payment ref; hostile refs stay unsourced (fail closed)', () => {
  assert.deepStrictEqual(sourceRef.bankLineOf('pay:7f', 'bank:' + FP + '-4'), { fingerprint: FP, place: 4 });
  assert.strictEqual(sourceRef.bankRefIn('pay:7f', 'bank:' + FP + '-4'), 'bank:' + FP + '-4');
  for (const [ref, pay] of [['pay:7f', null], ['pay:7f', 'cheque 12'], ['ev:x:bank:' + FP.slice(1) + '-1', null], ['manual:bank:zz', null], ['manual:fee', null]]) assert.strictEqual(sourceRef.bankLineOf(ref, pay), null, ref + '|' + pay);
});
ok('SRC-1: /attention counts a bank-line entry as sourced by ONE rule (the SQL embeds the JS pattern); undo it and a bank fee is no_source again', () => {
  const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', name), 'utf8');
  const sql = sourceRef.postedFromBankLineSql('je');
  assert.ok(sql.includes(sourceRef.FORMS_SOURCE) && /books_payment/.test(sql) && /client_ref LIKE 'bank:%'/.test(sql), sql);
  assert.ok(/nodoc:[^\n]*AND NOT \$\{BANK_LINE\}/.test(read('books-evidence.js')), 'nodoc excludes the bank line');
  assert.ok(/BANK_LINE = require\('\.\/bank-source-ref'\)\.postedFromBankLineSql\('je'\)/.test(read('books-evidence.js')), 'books-evidence holds no pattern of its own');
  assert.ok(/postedFromBankLineSql\('en'\)/.test(read('bank-rec-log.js')) && !/LIKE 'manual:bank/.test(read('bank-rec-log.js')), 'bank-rec-log reads the same predicate');
});
ok('IN2-F1: a transfer (contra) posted from a statement line IS sourced by that line: the Day book entry names it, the SQL rule embeds it', () => {
  assert.deepStrictEqual(sourceRef.bankLineOf('contra:bank:' + FP + '-4'), { fingerprint: FP, place: 4 });
  assert.strictEqual(sourceRef.bankRefIn('contra:bank:9f8e7d:3'), 'bank:9f8e7d:3');
  assert.strictEqual(sourceRef.bankLineOf('contra:ev:e11'), null, 'a contra with a plain client ref is not from a bank line');
  const base = { entry_id: 'c1', entry_no: 'CV/2026-27/000001', posting_date: '2026-10-22', event_type: 'contra', narration: 'Moved from cash to bank', source_ref: 'contra:bank:' + FP + '-4', by_name: 'Pat Lee', currency: 'AUD' };
  const entries = lib('books-daybook').entriesOf([Object.assign({ line_no: 1, code: '1100', account_role: 'bank', account_bank: true, dr_minor: 9000, cr_minor: 0 }, base), Object.assign({ line_no: 2, code: '1000', account_role: 'cash', dr_minor: 0, cr_minor: 9000 }, base)], new Map(), null);
  assert.deepStrictEqual(entries[0].bank_line, { via: 'posted', file_name: null, line_no: 4, date: null, how: null, account_code: '1100' });
  assert.ok(sourceRef.postedFromBankLineSql('je').includes('contra'), 'the SQL pattern is built from the same door list');
});
ok('IN2-F1 GUARD: every door builds its source_ref through sourceRefOf; no lib or route spells manual: / contra: / ev: + ref itself', () => {
  assert.strictEqual(sourceRef.sourceRefOf('manual', 'bank:' + FP + '-1'), 'manual:bank:' + FP + '-1');
  assert.strictEqual(sourceRef.sourceRefOf('contra', 'bank:' + FP + '-1'), 'contra:bank:' + FP + '-1');
  assert.strictEqual(sourceRef.sourceRefOf('ev', 'bank:' + FP + '-1', 'expense'), 'ev:expense:bank:' + FP + '-1');
  assert.strictEqual(sourceRef.sourceRefOf('contra', ''), null);
  assert.throws(() => sourceRef.sourceRefOf('wire', 'x'));
  for (const door of Object.keys(sourceRef.DOOR_PREFIXES)) assert.ok(sourceRef.bankLineOf(sourceRef.sourceRefOf(door, 'bank:' + FP + '-2', 'expense')), door + ' door is read');
  const spelled = [];
  for (const dir of ['lib', 'routes']) for (const name of fs.readdirSync(path.join(__dirname, '..', dir))) {
    if (!name.endsWith('.js') || name === 'bank-source-ref.js') continue;
    fs.readFileSync(path.join(__dirname, '..', dir, name), 'utf8').split(String.fromCharCode(10)).forEach((text, n) => { if (/['"`](?:manual|contra|ev):?['"`]? *[+]/.test(text)) spelled.push(dir + '/' + name + ':' + (n + 1)); });
  }
  assert.deepStrictEqual(spelled, [], 'a door builds a bank-line source_ref by hand (use bank-source-ref.sourceRefOf): ' + spelled.join(', '));
});
console.log('\n  ' + pass + ' passed · ' + pass + ' checks');
