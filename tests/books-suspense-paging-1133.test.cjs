#!/usr/bin/env node
// @guard
// @type: unit
/**
 * books-suspense-paging-1133.test.cjs — the Suspense aged list pages correctly (REQ-1133a, lanePage 2 Dec 2026)
 * HAND CASES: 250 parked items, 100 a page → pages 1..3 hold 100, 100, 50; every item once, in the api's order (open first, then cleared, oldest first); no gap, no duplicate at a boundary; items_total = 250 on every page; a page past the end answers none, never a repeat.
 * OWNS      the proof that lib/books-suspense pageOf walks the whole list by ?page, so a screen that follows pages reaches every row.
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW      250 items ──▶ pageOf(items, 100, n) for n = 1..4 ──▶ concatenated = the unpaged order
 * CARD      16-finance/README
 *
 *   node tests/books-suspense-paging-1133.test.cjs
 */
'use strict';
const path = require('path');
const { pageOf } = require(path.join(__dirname, '..', 'lib', 'books-suspense.js'));
let fail = 0;
const t = (name, ok, extra) => { if (!ok) fail++; console.log('  ' + (ok ? 'ok  ' : 'FAIL') + ' ' + name + (ok ? '' : ' ' + (extra || ''))); };

const items = [];
for (let n = 1; n <= 250; n++) items.push({ ref: 'MJ/' + String(n).padStart(6, '0'), open_minor: n % 3 === 0 ? 0 : 100 * n, amount_minor: 100 * n });
const unpaged = pageOf(items, 500, 1).parked;
t('unpaged answer holds all 250', unpaged.length === 250);
const pages = [1, 2, 3, 4].map((n) => pageOf(items, 100, n));
t('pages are 100, 100, 50, 0', pages.map((p) => p.parked.length).join() === '100,100,50,0', pages.map((p) => p.parked.length).join());
t('items_total is 250 on every page', pages.every((p) => p.items_total === 250));
t('page number is echoed', pages.map((p) => p.page).join() === '1,2,3,4');
const walked = pages.flatMap((p) => p.parked).map((i) => i.ref);
t('every row exactly once', new Set(walked).size === 250 && walked.length === 250);
t('in the unpaged order, no gap across a boundary', walked.join() === unpaged.map((i) => i.ref).join());
const sum = (list) => list.reduce((acc, i) => acc + i.open_minor, 0);
t('open total of the pages equals the unpaged figure', sum(pages.flatMap((p) => p.parked)) === sum(unpaged));
t('a bad page number is page 1', pageOf(items, 100, 'x').page === 1 && pageOf(items, 100, 0).page === 1);
console.log(fail ? '\n' + fail + ' FAILED' : '\nall ok');
process.exitCode = fail ? 1 : 0;
