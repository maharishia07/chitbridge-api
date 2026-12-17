// @guard
/**
 * bas-bridge-1217.test.cjs — the BAS bridge: books GST + named timing lines = the return's GST, every cent (lane bas-vs-books-1217, 17 Dec 2026). Pure: the pending/standing readers are stubbed with the
 * carried totals the made-up AU shop (sit-au, cash basis) gave; the module does the arithmetic.
 * HAND (AUD, shop cfausasd-shop, entries read BEFORE the return): Q1 books 94,932 collected - 83,511 paid = 114.21 (11,421 minor). On cash: GST on 23,000 of receipts 2,091 + walk-in 71,500 = 735.91 collected;
 *   bills unpaid 74,256 and three direct expenses 9,255 with no tax invoice held, so 1B = 0 → BAS 735.91.   Q1: 11,421 - 21,341 (sales unpaid) + 74,256 (bills unpaid) + 9,255 (credit waiting) = 73,591.
 *   Q2: books 4,047 - 191 = 38.56 (3,856); sales unpaid falls 21,341 → 21,127 (+214), bills unpaid-or-waiting falls 83,511 → 74,969 (-8,542), waiting unchanged (0): 3,856 + 214 - 8,542 = -4,472.
 * Q2 ALLOCATIONS (read from the party statements: payments clear the OLDEST invoice first): 44,520 paid 19,400 of the 20 Aug invoice and 25,120 of the 4 Sep invoice, so the 24 Oct invoice stays unpaid. Engine share = round half up of GST x paid / gross, cumulative per document
 *   (reg-au-v106.js share_): 20 Aug 3,855 x 42,400/42,400 less 2,091 = 1,764; 4 Sep 19,364 x 25,120/213,000 = 2,283.6 -> 2,284; 29 Sep 213 (1,300+600+440 = all of 2,340) = 213; 1A = 4,261, 1B 8,733, BAS -4,472. Pending end of Q2 = 17,080 + 4,047 = 21,127.
 * A wrong BAS figure must show as unexplained (ties false), never be forced to tie.
 * MIN unit-per-rule · MIN refusal-path · MIN fail-closed
 * OWNER cb-accounting · CALLS lib/books-return-bridge.js (booksNetOf · bridgeOf) · lib/books-credit-waits.js (waitingAt) · lib/books-return-tax-basis.js
 */
'use strict';
const assert = require('assert');
const Waits = require('../lib/books-credit-waits'), TaxBasis = require('../lib/books-return-tax-basis'), Bridge = require('../lib/books-return-bridge.js');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); fail++; } };
const PACK = { id: 'AU', currency: 'AUD', taxHeads: ['gst'], taxLedgers: { gst: { output: 'gst_collected', input: 'gst_paid' } }, returns: { creditWaits: { cite: 'GST Act 1999 s.29-10(3)' }, basis: { rules: { R1: { cite: 'R1 cite' }, R2: { cite: 'R2 cite' } } } } };
const at = (map) => async (_h, _e, _p, _heads, day) => (map[day] ? { output: { gst: map[day][0] }, input: { gst: map[day][1] } } : null);
const stub = (pending, waiting) => {
  Waits.positionAt = async (_h, _e, _s, _p, span) => ({ day: span.end });
  Waits.waitingAt = (position) => waiting[position.day] || 0;
  Waits.holdBackAt = () => 0;
  TaxBasis.pendingFor = at(pending);
};
const lineOf = (block, code) => (block.lines.find((line) => line.code === code) || {}).amount_minor;
const Q1 = { period: '2026-Q1', start: '2026-07-01', end: '2026-09-30' }, Q2 = { period: '2026-Q2', start: '2026-10-01', end: '2026-12-31' };
const read = async (period, booksNet, net) => (await Bridge.bridgeOf({}, 'e', {}, { pack: PACK, period, currency: 'AUD', booksNet, net_minor: net, asOfDay: '2026-12-17' })).reconciliation;

(async () => {
  await t('booksNetOf: output credits less input debits of the pack\'s own tax roles (Q1 hand 11,421)', () => {
    const rows = [{ role: 'gst_collected', cr_minor: 94932, dr_minor: 0 }, { role: 'gst_paid', cr_minor: 0, dr_minor: 83511 }, { role: 'sales', cr_minor: 999, dr_minor: 0 }];
    assert.strictEqual(Bridge.booksNetOf(PACK, rows, 'AUD'), 11421);
  });
  await t('Q1: books 11,421 + (-21,341) + 74,256 + 9,255 = BAS 73,591, ties', async () => {
    stub({ '2026-09-30': [21341, 83511], '2026-06-30': [0, 0] }, { '2026-09-30': 9255, '2026-06-30': 0 });
    const b = await read(Q1, 11421, 73591);
    assert.strictEqual(b.basis, 'cash'); assert.strictEqual(lineOf(b, 'sales_not_yet_paid'), -21341); assert.strictEqual(lineOf(b, 'bills_not_yet_paid'), 74256); assert.strictEqual(lineOf(b, 'credit_waiting'), 9255);
    assert.strictEqual(b.unexplained_minor, 0); assert.strictEqual(b.ties, true); assert.strictEqual(b.books_net_minor + b.lines.reduce((sum, line) => sum + line.amount_minor, 0), b.bas_net_minor);
    assert.strictEqual(b.lines[0].cite, 'R1 cite');
  });
  await t('Q2: books 3,856 + 214 - 8,542 + 0 = BAS -4,472, ties', async () => {
    stub({ '2026-12-31': [21127, 74969], '2026-09-30': [21341, 83511] }, { '2026-12-31': 9255, '2026-09-30': 9255 });
    const b = await read(Q2, 3856, -4472);
    assert.strictEqual(lineOf(b, 'sales_not_yet_paid'), 214); assert.strictEqual(lineOf(b, 'bills_not_yet_paid'), -8542); assert.strictEqual(lineOf(b, 'credit_waiting'), 0);
    assert.strictEqual(b.ties, true); assert.strictEqual(b.unexplained_minor, 0);
  });
  await t('a return that is 1 cent off the bridge says so: unexplained -1, ties false (never forced)', async () => {
    stub({ '2026-12-31': [21127, 74969], '2026-09-30': [21341, 83511] }, { '2026-12-31': 9255, '2026-09-30': 9255 });
    const b = await read(Q2, 3856, -4473);
    assert.strictEqual(b.unexplained_minor, -1); assert.strictEqual(b.ties, false);
  });
  await t('accrual shop (pending null): no cash lines; the books equal the return when nothing waits', async () => {
    stub({}, {});
    const b = await read(Q1, 500, 500);
    assert.strictEqual(b.basis, 'accrual'); assert.deepStrictEqual(b.lines.map((line) => line.code), ['credit_waiting']); assert.strictEqual(b.ties, true);
  });
  await t('refusal path: a cash shop whose pack cannot read cash (pendingFor refuses) shows NO cash lines and the gap as unexplained, never a forced tie', async () => {
    stub({}, {}); TaxBasis.pendingFor = async () => ({ refusal: 'not read' });
    const b = await read(Q1, 11421, 73591);
    assert.strictEqual(b.basis, 'accrual'); assert.strictEqual(b.unexplained_minor, 62170); assert.strictEqual(b.ties, false);
  });
  await t('a return with no net carries no block (refusal path)', async () => {
    assert.deepStrictEqual(await Bridge.bridgeOf({}, 'e', {}, { pack: PACK, period: Q1, currency: 'AUD', booksNet: 1, net_minor: null }), {});
  });
  console.log(pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
})();
