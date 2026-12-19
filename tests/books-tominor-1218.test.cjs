'use strict';
// @guard
/* tominor-1218 (the owner 18 Dec, ATHI-DECISIONS 06:40 item 2 + 819a5762d item 5): the major -> minor sites in books.js / books-engines.js go through the ONE rounder
   (books-money-ops.majorToMinor over money.toMinor), and an invoice row's lines are added unrounded and rounded ONCE. Both directions: an off-grain figure (1.005 -> 101,
   -1.005 -> -101, where Math.round(x*100) said 100 / -100) and a normal figure (12.34 -> 1234). Undo the change and the off-grain cases go red. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ops = require('../lib/books-money-ops');
const engines = require('../lib/books-engines');
const receivables = require('../lib/receivables');
const hooks = require('../lib/books-hooks');
let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

it('the one rounder: 1.005 -> 101 and -1.005 -> -101 (half away from zero), a normal 12.34 -> 1234', () => {
  assert.strictEqual(ops.majorToMinor(1.005, 'AUD'), 101);
  assert.strictEqual(ops.majorToMinor(-1.005, 'AUD'), -101);
  assert.strictEqual(ops.majorToMinor(12.34, 'AUD'), 1234);
  assert.strictEqual(ops.majorToMinor(1.255, 'AUD'), 126);
  assert.strictEqual(Math.round(1.005 * 100), 100, 'the old rule, kept here to show what changed');
});
it('the currency decides the scale: JPY 0, KWD 3', () => {
  assert.strictEqual(ops.majorToMinor(1234, 'JPY'), 1234);
  assert.strictEqual(ops.majorToMinor(12.345, 'KWD'), 12345);
});
it('a blank reads 0, never null into a sum; garbage refuses', () => {
  assert.strictEqual(ops.majorToMinor(undefined, 'AUD'), 0);
  assert.strictEqual(ops.majorToMinor(null, 'AUD'), 0);
  assert.strictEqual(ops.majorToMinor('', 'AUD'), 0);
  assert.throws(() => ops.majorToMinor('abc', 'AUD'), (e) => e.code === 'MONEY_AMOUNT_INVALID');
});
it('every cent from 0.00 to 100,000.00 reads as itself (the change moves nothing on the grain)', () => {
  for (let cents = 0; cents <= 10000000; cents++) if (ops.majorToMinor(cents / 100, 'AUD') !== cents) assert.fail('cent ' + cents);
});
it('earlyOffer and interestMinor read the engine amount through it (1.005 -> 101; two documents add 202; a normal 12.34)', () => {
  const was = { early: receivables.earlyDiscount, due: receivables.interestDue };
  try {
    receivables.earlyDiscount = () => ({ eligible: true, amount: 1.005 });
    assert.strictEqual(engines.earlyOffer({ date: '2026-01-01', open_minor: 5000 }, '2026-01-02', 'AUD', { pct: 2, within_days: 10 }).save_minor, 101);
    receivables.earlyDiscount = () => ({ eligible: true, amount: 12.34 });
    assert.strictEqual(engines.earlyOffer({ date: '2026-01-01', open_minor: 5000 }, '2026-01-02', 'AUD', { pct: 2, within_days: 10 }).save_minor, 1234);
    receivables.interestDue = () => ({ amount: 1.005 });
    const docs = [{ outstanding_minor: 100, date: '2026-01-01' }, { outstanding_minor: 100, date: '2026-01-01' }];
    assert.strictEqual(engines.interestMinor(docs, '2026-03-01', 'AUD', { on: true, rate_pct: 12 }), 202);
  } finally { receivables.earlyDiscount = was.early; receivables.interestDue = was.due; }
});
it('an invoice row adds its lines unrounded and rounds the total once: 3 x 0.004 -> 0.01 (a running round gave 0), 3 x -0.004 -> -0.01, 10.10 + 20.20 -> 30.3', () => {
  const rows = (amounts) => hooks.byRateOf({ ItemList: amounts.map((AssAmt) => ({ AssAmt, GstRt: 0 })) }, 'AUD').rows[0];
  assert.strictEqual(rows([0.004, 0.004, 0.004]).taxable, 0.01);
  assert.strictEqual(rows([-0.004, -0.004, -0.004]).taxable, -0.01);
  assert.strictEqual(rows([10.1, 20.2]).taxable, 30.3);
});
it('source pin, by function: the converted sites hold no Math.round(... * scale); the already-minor Math.round(Number(x_minor)) sites stay', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8');
  const bodyOf = (src, name) => { const start = src.indexOf('function ' + name + '('); assert(start >= 0, name); return src.slice(start, src.indexOf('\n}\n', start)); };
  const books = read('books.js'), eng = read('books-engines.js');
  [['appliedMinor', books], ['coverByReceipts', eng], ['earlyOffer', eng], ['interestMinor', eng]].forEach(([name, src]) => {
    const body = bodyOf(src, name);
    assert(!/Math\.round\([^;]*\*\s*scale/.test(body), name + ' rounds with Math.round(x * scale): use majorToMinor');
    assert(/majorToMinor/.test(body), name + ' must call majorToMinor');
  });
  const propose = bodyOf(books, 'proposeFor');
  assert(!/Math\.round\([^;]*\*\s*scale/.test(propose) && /majorToMinor\(suggestion\.on_account/.test(propose), 'proposeFor on_account goes through majorToMinor');
  assert(/Math\.round\(Number\(question\.amount_minor\)/.test(propose), 'amount_minor is already minor and stays a Math.round');
});
console.log('books-tominor-1218\n  ' + pass + ' passed, ' + (process.exitCode ? 'some' : 0) + ' failed · ' + pass + ' checks');
