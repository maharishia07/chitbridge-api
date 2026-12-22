/**
 * fw3-statement-closing.test.cjs — FW3-02 (Fable walk 22 Dec 2026): a kept statement's list row carries its own closing (b922), so the Bank hub compares the next statement's opening with the previous one KEPT.
 * Held here: shown() adds closing_minor only on a list read that selected it (a number, or null = not sent); the add answer (no such column selected) keeps its shape.
 * Pure: no database.
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
'use strict';
const F = require('../lib/bank-statement-file');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };
const base = { id: 'f1', account_id: 'a1', period_from: '2026-12-05', period_to: '2026-12-18', currency: 'AUD', name: 's.csv', size: 10, mime: 'text/csv', kind: 'csv', source: 'owner', overlaps: false };
ok('a list row with a closing shows it as a number', F.shown(Object.assign({}, base, { closing_minor: '1167300' })).closing_minor === 1167300);
ok('a list row with no closing sent shows null, never 0', F.shown(Object.assign({}, base, { closing_minor: null })).closing_minor === null);
ok('an overdrawn closing keeps its sign', F.shown(Object.assign({}, base, { closing_minor: -125000 })).closing_minor === -125000);
ok('a row that did not select the column (the add answer) has no closing_minor key', !('closing_minor' in F.shown(base)));
ok('closingCol is exported for both list readers', typeof F.closingCol === 'function');
console.log('\n  ' + (fail ? '✗' : '✓') + ' ' + pass + ' passed · ' + fail + ' failed\n');
process.exit(fail ? 1 : 0);
