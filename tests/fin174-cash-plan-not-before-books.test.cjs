// @guard
/**
 * tests/fin174-cash-plan-not-before-books.test.cjs — FIN-174 (walk re-check, 10 Dec 2026): Finance > Cash planned a GST return of NZ$2,826.75 "due 28 Feb 2026, overdue" on a shop whose books
 * start in Oct 2026. The cash plan's earlier-returns list had no lower bound; the To do's overdue row did (books-start.isBefore). Both now read the SAME rule.
 * HAND  NZ 2-monthly periods; books start 2026-10-01. A period ending 2026-01-31 (due 28 Feb 2026) is wholly before the books: left out. 2026-09-30 is before too. 2026-10-31 and 2026-12-31 are listed, oldest first.
 *       A closed period is left out as before; a period ending on or after `before` is left out as before; no books start known: nothing is before the books (nothing dropped).
 * FAILS WHEN: the cash plan lists a period that ended before the books start.
 */
'use strict';
const assert = require('assert');
const { endedOwed } = require('../lib/books-cashflow-return');
let checks = 0;
const same = (actual, expected, say) => { checks++; assert.deepStrictEqual(actual, expected, say); };
const row = (period, end, due) => ({ period, end, due });
const periodList = [row('P1', '2026-01-31', '2026-02-28'), row('P2', '2026-09-30', '2026-10-28'), row('P3', '2026-10-31', '2026-11-28'), row('P4', '2026-12-31', '2027-01-28'), row('P5', '2027-02-28', '2027-03-28')];
const ids = (list) => list.map((item) => item.period);

same(ids(endedOwed(periodList, '2027-01-01', new Set(), '2026-10-01')), ['P3', 'P4'], 'books start 1 Oct 2026: the Jan and Sep periods are not listed, Oct and Dec are, oldest first');
same(ids(endedOwed(periodList, '2027-01-01', new Set(['P3']), '2026-10-01')), ['P4'], 'a closed period stays out');
same(ids(endedOwed(periodList, '2026-12-01', new Set(), '2026-10-01')), ['P3'], 'a period ending on or after `before` stays out');
same(ids(endedOwed(periodList, '2027-01-01', new Set(), null)), ['P1', 'P2', 'P3', 'P4'], 'no books start known: nothing is before the books');
same(ids(endedOwed([periodList[3], periodList[2]], '2027-01-01', new Set(), '2026-10-01')), ['P3', 'P4'], 'oldest first whatever the input order');
console.log('fin174-cash-plan-not-before-books: ok · ' + checks + ' checks');
