/**
 * api-signoffs-no-duplicate-keys.test.cjs - docs/api-signoffs.json carries ONE row per route key (a batch merge once left two, JSON.parse kept the last, a signed route read partial: #1509, 29 Nov 2026).
 * Run: node tests/api-signoffs-no-duplicate-keys.test.cjs
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { duplicateKeys, refuseDuplicates } = require('../tools/signoff-keys.cjs');

let pass = 0, fail = 0;
const t = (name, ok, why) => { if (ok) pass++; else { fail++; console.log('  XX  ' + name + (why ? '\n        ' + why : '')); } };

console.log('\napi-signoffs: one row per key');

/* the duplicate-key fixture: two rows for one route, as a batch merge leaves them (the second has the older hash) */
const FIXTURE = [
  '{',
  ' "version": 1,',
  ' "routes": {',
  '  "GET /api/books/ledger/:account": {"hash":"aaaaaaaaaaaaaaaa","signed_off_by_date":"cb-api 2026-11-20"},',
  '  "POST /api/books/evidence": {"hash":"bbbbbbbbbbbbbbbb","signed_off_by_date":"cb-api 2026-11-21"},',
  '  "GET /api/books/ledger/:account": {"hash":"cccccccccccccccc","signed_off_by_date":"cb-api 2026-11-22"}',
  ' }',
  '}',
  ''
].join('\n');

const dup = duplicateKeys(FIXTURE);
t('the fixture is found: one repeated key', dup.length === 1, JSON.stringify(dup));
t('it names the key and the line of the repeat', dup[0] && dup[0].key === 'GET /api/books/ledger/:account' && dup[0].line === 6, JSON.stringify(dup));
t('JSON.parse would have kept only the last row (why this guard exists)', JSON.parse(FIXTURE).routes['GET /api/books/ledger/:account'].hash === 'cccccccccccccccc');
t('a clean file reports nothing', duplicateKeys(FIXTURE.replace('"GET /api/books/ledger/:account": {"hash":"cccccccccccccccc"', '"GET /api/books/ledger/:other": {"hash":"cccccccccccccccc"')).length === 0);
t('the same key in two different objects is not a repeat', duplicateKeys('{"a":{"hash":"1"},"b":{"hash":"2"}}').length === 0);
t('a key inside a string value is not a key', duplicateKeys('{"about":"\\"hash\\": 1, \\"hash\\": 2","hash":"x"}').length === 0);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signoffs-'));
const bad = path.join(dir, 'api-signoffs.json');
fs.writeFileSync(bad, FIXTURE);
let said = '';
try { refuseDuplicates(bad); } catch (e) { said = e.message; }
t('refuseDuplicates throws in words naming the key and the line', /GET \/api\/books\/ledger\/:account" \(line 6\)/.test(said) && /keep one row per key/.test(said), said);
t('a missing file is left to the caller (no throw)', (() => { try { refuseDuplicates(path.join(dir, 'none.json')); return true; } catch (e) { return false; } })());

/* the real file, and the register tool that reads it */
const REAL = path.join(__dirname, '..', 'docs', 'api-signoffs.json');
t('docs/api-signoffs.json has no repeated key', duplicateKeys(fs.readFileSync(REAL, 'utf8')).length === 0, JSON.stringify(duplicateKeys(fs.readFileSync(REAL, 'utf8'))));
const registerSource = fs.readFileSync(path.join(__dirname, '..', 'tools', 'api-register.cjs'), 'utf8');
t('the register tool refuses a file with a repeated key before it reads it', /readSignoffs = \(\) => \{ require\('\.\/signoff-keys\.cjs'\)\.refuseDuplicates/.test(registerSource));

fs.rmSync(dir, { recursive: true, force: true });
console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
console.log('  ' + (pass + fail) + ' checks');
process.exitCode = fail ? 1 : 0;
