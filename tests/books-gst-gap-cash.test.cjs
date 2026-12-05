#!/usr/bin/env node
// @type: unit
// @guard
/**
 * tests/books-gst-gap-cash.test.cjs — a cash-basis shop with an UNPAID invoice is not told "tax short" (laneBankAnswers, 5 Dec 2026; seen on the allocation proof: INV-1 paid, INV-2 unpaid).
 * Contract: on the CASH basis the gap check (lib/books-return-gst-gap) reads its taxable base from the rows the pack's ONE cash reader (returns.basis.read) attributes to the period (the paid share), not from the raw Sales ledger; every other return reads the ledger rows as before.
 * Hand figures (AU, A$): INV-1 1,100.00 paid (net 1,000.00 + GST 100.00), INV-2 1,100.00 unpaid. Ledger Sales = 2,000.00 (both raised); the cash reader's paid rows = 1,000.00; GST collected 1A = 100.00.
 *   raw rows: expected 10% x 2,000.00 = 200.00 vs 100.00 collected = 100.00 SHORT (the false warning); cash rows: 10% x 1,000.00 = 100.00 = collected: nothing said.
 * OWNS      the offline guard of lib/books-box-rows.js rowsForGap.   CALLED BY scripts/guards.cjs.   CARD 14-accounting
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const E = require('../lib/books-engines');
const boxRows = require('../lib/books-box-rows');
const gap = require('../lib/books-return-gst-gap');
const au = E.packs().packFor('AU');
let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ok   ' + name); };
const sales = (cr) => [{ code: '4000', role: 'sales', cr_minor: cr, dr_minor: 0 }];
const boxes = [{ code: '1A', label: 'GST on sales', amount_minor: 10000, roles: ['gst_collected'] }];
const ledger = sales(200000), paid = sales(100000);
const withReader = (read) => Object.assign({}, au, { returns: Object.assign({}, au.returns, { basis: { read } }) });
const cashOpts = { basis: 'cash', cash: { documents: [], allocations: [] } };

ok('the raw ledger rows say "100.00 short" for a shop whose second invoice is unpaid (the false warning this fixes)', () => {
  assert.strictEqual(gap.gapOf(au, ledger, boxes, 'AUD').gap_minor, 10000);
});
ok('cash basis: the gap check reads the rows the pack\'s one cash reader attributes (the paid share): nothing is said', () => {
  const pack = withReader(() => ({ ok: true, rows: paid }));
  assert.deepStrictEqual(boxRows.rowsForGap(pack, ledger, cashOpts), paid);
  assert.strictEqual(gap.gapOf(pack, boxRows.rowsForGap(pack, ledger, cashOpts), boxes, 'AUD'), null);
});
ok('a real shortfall on the PAID share is still said on the cash basis (a paid sale with no tax)', () => {
  const pack = withReader(() => ({ ok: true, rows: sales(100000) }));
  const lowBoxes = [{ code: '1A', label: 'GST on sales', amount_minor: 4000, roles: ['gst_collected'] }];
  assert.strictEqual(gap.gapOf(pack, boxRows.rowsForGap(pack, ledger, cashOpts), lowBoxes, 'AUD').gap_minor, 6000);
});
ok('accrual (no basis), a refusing reader and a pack with no cash reader all read the ledger rows as before', () => {
  const pack = withReader(() => { throw new Error('must not be read on accrual'); });
  assert.deepStrictEqual(boxRows.rowsForGap(pack, ledger, {}), ledger);
  assert.deepStrictEqual(boxRows.rowsForGap(pack, ledger, { basis: 'accrual' }), ledger);
  assert.deepStrictEqual(boxRows.rowsForGap(withReader(() => ({ ok: false, why: 'no cash' })), ledger, cashOpts), ledger);
  assert.deepStrictEqual(boxRows.rowsForGap(Object.assign({}, au, { returns: Object.assign({}, au.returns, { basis: undefined }) }), ledger, cashOpts), ledger);
  assert.deepStrictEqual(boxRows.rowsForGap(null, ledger, cashOpts), ledger);
});
console.log(pass + ' passed');
