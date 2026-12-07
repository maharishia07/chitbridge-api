// @guard
/**
 * tests/acc468-fy-start-guard.test.cjs — ACC-468 guard: no lib/ or routes/ file reads or computes a financial-year start outside lib/books-fy-month.js
 * (code only; allow-list in tools/fy-start-scan.cjs; a ratchet baseline holds the readers that still exist — a count may only go DOWN, a new file may not appear).
 * After you REMOVE a hit, lower the baseline with: node tools/fy-start-scan.cjs --write
 */
'use strict';
const assert = require('assert');
const fs = require('fs'), path = require('path');
const { scan } = require('../tools/fy-start-scan.cjs');
const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, 'acc468-fy-start-baseline.json'), 'utf8'));
const now = scan();
for (const [file, n] of Object.entries(now)) assert.ok(baseline[file] !== undefined && n <= baseline[file], file + ' reads or computes a year start itself (' + n + ' hits, baseline ' + (baseline[file] || 0) + ') — call lib/books-fy-month.js fyMonthOf instead');
for (const [file, n] of Object.entries(baseline)) assert.ok((now[file] || 0) <= n, file + ' baseline too high — lower it with tools/fy-start-scan.cjs --write');
/* the money readers stand on the ONE resolver */
for (const file of ['lib/books.js', 'lib/till-summary.js', 'lib/country-setup.js', 'lib/books-practice.js']) assert.ok(/books-fy-month/.test(fs.readFileSync(path.join(__dirname, '..', file), 'utf8')), file + ' must read the year start through books-fy-month');
console.log('acc468-fy-start-guard: ok · ' + (Object.keys(now).length + Object.keys(baseline).length + 4) + ' checks over ' + Object.keys(now).length + ' files on the baseline');
