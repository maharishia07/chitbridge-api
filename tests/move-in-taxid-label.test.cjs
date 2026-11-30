// @guard
/**
 * tests/move-in-taxid-label.test.cjs — bizINAE-new-3: the move-in column picker names the tax-number column by the shop's PACK, never always "ABN".
 * OWNS      guess(kind, headers, undefined, pack): AU → ABN · AE → TRN · IN → Tax ID (GSTIN is its own column, so one name is never shown twice); no pack → the generic label as before.
 * CALLED BY scripts/guards.cjs (discovered by the marker above) · CI. No DB, no network.
 * FLOW      a shop's pack ──▶ move-in.guess ──▶ fields[].label
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * NOT YET   routes/books.js passes the shop's pack to guess (MI.guess at the preflight door); that file is held by bank (#1581), so the one-argument wiring follows it.
 */
'use strict';
const assert = require('assert');
const MI = require('../lib/move-in');
const packOf = (country) => require('../lib/books').packOf({ country });
const labelFor = (pack) => MI.guess('contacts', ['Name', 'Tax number'], undefined, pack).fields.find((field) => field.key === 'abn').label;
let fail = 0;
const t = (name, fn) => { try { fn(); console.log('   ok   ' + name); } catch (e) { fail++; console.log('   FAIL ' + name + ' - ' + e.message); } };
t('AU shop: the tax-number column is ABN', () => assert.strictEqual(labelFor(packOf('AU')), 'ABN'));
t('AE shop: TRN, not ABN', () => assert.strictEqual(labelFor(packOf('AE')), 'TRN'));
t('IN shop: Tax ID (GSTIN is its own column), not ABN', () => assert.strictEqual(labelFor(packOf('IN')), 'Tax ID'));
t('no pack given: the generic label is unchanged', () => assert.strictEqual(labelFor(undefined), 'ABN'));
console.log(fail ? fail + ' failed' : 'all passed');
process.exitCode = fail ? 1 : 0;
