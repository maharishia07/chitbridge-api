#!/usr/bin/env node
// @guard
/** tests/books-setting-touch-last-check.test.cjs — b956 read as text (offline; the SQL itself ran on a SIT box, see the PR body).
 *  Guards: (1) the UPDATE stamp on books_setting fires only when a column other than last_check changed, and goes through books_touch_key('entity_id');
 *  (2) the INSERT stamp is left alone (b925 owns it); (3) the practice list does not read last_check, which is why skipping it is safe.
 *  MUTANTS (each must fail the check named): drop the WHEN clause → (1); strip only 'last_check' from the OLD side → (1); read last_check in lib/books-practice.js → (3). */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const sql = fs.readFileSync(path.join(root, 'migrations', 'b956_books_setting_touch_skips_last_check.sql'), 'utf8');
const practice = fs.readFileSync(path.join(root, 'lib', 'books-practice.js'), 'utf8');
const code = sql.split('\n').filter((line) => !/^\s*--/.test(line)).join('\n');
let checks = 0;
const it = (what, fn) => { fn(); checks++; console.log('  ok  ' + what); };

it('the update stamp is a row trigger that compares the row without last_check', () => {
  assert.ok(/CREATE TRIGGER books_touch_upd AFTER UPDATE ON public\.books_setting FOR EACH ROW/.test(code));
  assert.ok(/WHEN \(\(to_jsonb\(OLD\) - 'last_check'\) IS DISTINCT FROM \(to_jsonb\(NEW\) - 'last_check'\)\)/.test(code), 'both sides drop last_check');
  assert.ok(/EXECUTE FUNCTION public\.books_touch_key\('entity_id'\)/.test(code));
});
it('the insert stamp is not touched here', () => assert.ok(!/books_touch_ins/.test(code)));
it('the practice list never reads last_check from books_setting', () => {
  assert.ok(/FROM books_setting/.test(practice) || /books_setting/.test(practice), 'the practice list reads books_setting');
  assert.ok(!/last_check/.test(practice), 'if the practice list starts reading last_check, this migration must go');
});
console.log(checks + ' checks passed');
process.exitCode = 0;
