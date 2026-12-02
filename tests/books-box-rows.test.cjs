// @guard
'use strict';
/**
 * tests/books-box-rows.test.cjs — lib/books-box-rows.js (W-40): withRowLedgers lists the ledgers a return box was read from, and nothing else.
 * OWNS      one case per rule (role match · already-listed skipped · name from row, else chart, else code · code kept as text · input not changed),
 *           the refusal path (a row of another role is refused, never listed) and fail-closed (no rows / no chart / no roles → the list as given, never a throw).
 * CALLED BY scripts/guards.cjs · CI. No database, no engine: a pure function.
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * ⭐ The module lists; it never sums. Nothing here computes a figure.
 * TRACE     docs/one-figure/bas-g1-drill.json
 * CARD      14-accounting/README
 */
const assert = require('assert');
const { withRowLedgers } = require('../lib/books-box-rows');

const ROLES = ['sales_taxed_other'];
const listed = [{ code: '4000', name: 'Sales' }];
const chart = [{ code: '4290', name: 'Sundry income (chart)' }];

/* rule 1: a row of a wanted role adds its ledger, after the listed ones */
const added = withRowLedgers(listed, ROLES, [{ code: '4290', role: 'sales_taxed_other', name: 'Sundry income' }], chart);
assert.deepStrictEqual(added, [{ code: '4000', name: 'Sales' }, { code: '4290', name: 'Sundry income' }]);

/* rule 2: a code already listed is not listed twice (a numeric code matches its text); a code on two rows is listed once */
const twice = withRowLedgers(listed, ROLES, [{ code: 4000, role: 'sales_taxed_other', name: 'x' }, { code: '4290', role: 'sales_taxed_other' }, { code: '4290', role: 'sales_taxed_other' }], chart);
assert.strictEqual(twice.length, 2);

/* rule 3: the name is the row's, else the chart's, else the code */
const names = withRowLedgers([], ROLES, [
  { code: '4290', role: 'sales_taxed_other' },
  { code: '4999', role: 'sales_taxed_other' },
  { code: '4500', role: 'sales_taxed_other', name: 'From row' }], chart);
assert.deepStrictEqual(names.map((n) => n.name), ['Sundry income (chart)', '4999', 'From row']);

/* rule 4: the code is kept as text */
assert.strictEqual(withRowLedgers([], ROLES, [{ code: 4290, role: 'sales_taxed_other' }], chart)[0].code, '4290');

/* rule 5: the input list is copied, never edited */
const before = JSON.stringify(listed);
withRowLedgers(listed, ROLES, [{ code: '4290', role: 'sales_taxed_other' }], chart);
assert.strictEqual(JSON.stringify(listed), before);

/* refusal path: a row of another role (or with no role) is refused, never listed */
const refused = withRowLedgers(listed, ROLES, [{ code: '5000', role: 'purchases', name: 'Purchases' }, { code: '4290' }], chart);
assert.deepStrictEqual(refused, listed);
assert.deepStrictEqual(withRowLedgers(listed, [], [{ code: '4290', role: 'sales_taxed_other' }], chart), listed);

/* fail-closed: missing input gives the list as given, never a throw */
assert.deepStrictEqual(withRowLedgers(listed, ROLES, undefined, chart), listed);
assert.deepStrictEqual(withRowLedgers(listed, ROLES, null, null), listed);
assert.deepStrictEqual(withRowLedgers([], ROLES, [{ code: '4290', role: 'sales_taxed_other' }], undefined), [{ code: '4290', name: '4290' }]);

console.log('books-box-rows: ok');
