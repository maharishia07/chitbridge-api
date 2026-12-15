// @guard
'use strict';
/**
 * tests/books-money-ops.test.cjs — lib/books-money-ops.js sumMinor and diffMinor (and addMinor beside them), from the helper's own rule.
 *
 * OWNS      hand-counted cases for the two sums the books use: a list added in one currency, and a - b. The rule is the file header + the what-lines:
 *           amounts are WHOLE MINOR UNITS; null, undefined and '' read 0; any other non-number REFUSES (MONEY_AMOUNT_INVALID), never reads 0; a part unit refuses;
 *           no currency refuses (MONEY_CURRENCY_MISSING). tests/l16-money-ops.test.cjs holds the golden AUD/JPY/INR rows; this adds the 3-decimal currencies, zero,
 *           negatives, order and the refusals.
 * CALLED BY .github/workflows/ci.yml (the offline @guard set, scripts/guards-discover.cjs)
 * FLOW      fixed rows ──▶ books-money-ops ──▶ compared with the figure worked by hand HERE, as a constant (never a second formula). No database, no network.
 * CARD      14-accounting/README
 *
 * THE HAND COUNT (minor units; JPY has 0 decimals, AUD 2, KWD and BHD 3 - the figure in minor units is a whole number in every one of them):
 *   AUD  100 + 250 + blank + blank                  = 350
 *   JPY  1000 + 2000 - 3000                         = 0 ;  [-7] = -7 ;  5 - 9 = -4 ;  9 - 5 = 4 ;  -5 - (-9) = 4
 *   KWD  1234.500 = 1234500 fils: 1234500 + 500 - 2 = 1234998 ;  1234500 - 500 = 1234000
 *   BHD  999 + 1 = 1000 ;  '1000' - '2500' = -1500
 * Each case below names the one-line change to lib/books-money-ops.js that turns it red.
 */
const assert = require('assert');
const MO = require('../lib/books-money-ops');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };
const codeOf = (fn) => { try { fn(); } catch (error) { return error.code; } return null; };

ok('sumMinor adds the rows through the picker, blanks read 0 (RED if: the total starts at 1 instead of makeMinor(0), or a blank is skipped as NaN)', () => {
  assert.strictEqual(MO.sumMinor([{ d: '100' }, { d: 250 }, { d: null }, { d: '' }], 'AUD', (row) => row.d), 350);
});
ok('sumMinor: an empty, null or missing list is 0 in every currency (RED if: `(list || [])` becomes `list`)', () => {
  ['JPY', 'AUD', 'KWD', 'BHD'].forEach((currency) => {
    assert.strictEqual(MO.sumMinor([], currency), 0);
    assert.strictEqual(MO.sumMinor(null, currency), 0);
    assert.strictEqual(MO.sumMinor(undefined, currency), 0);
  });
});
ok('sumMinor: zero and negative rows (JPY): 1000 + 2000 - 3000 = 0, and a lone -7 stays -7 (RED if: a row is passed through Math.abs)', () => {
  assert.strictEqual(MO.sumMinor([1000, 2000, -3000], 'JPY'), 0);
  assert.strictEqual(MO.sumMinor([-7], 'JPY'), -7);
});
ok('sumMinor in a 3-decimal currency adds fils as whole numbers: KWD 1234500 + 500 - 2 = 1234998, BHD 999 + 1 = 1000 (RED if: the sum is rounded to 2 decimals, or divided by 10)', () => {
  assert.strictEqual(MO.sumMinor([1234500, 500, -2], 'KWD'), 1234998);
  assert.strictEqual(MO.sumMinor([999, 1], 'BHD'), 1000);
});
ok('sumMinor: a row the picker cannot read (undefined) is a blank and reads 0 (RED if: undefined is made to refuse)', () => {
  assert.strictEqual(MO.sumMinor([{}, { a: 4 }], 'JPY', (row) => row.a), 4);
});
ok('sumMinor REFUSES text that is no number, a part unit, NaN and Infinity (MONEY_AMOUNT_INVALID), even after good rows (RED if: minorOf returns 0 for a non-finite figure)', () => {
  assert.strictEqual(codeOf(() => MO.sumMinor([5, 'abc'], 'KWD')), 'MONEY_AMOUNT_INVALID');
  assert.strictEqual(codeOf(() => MO.sumMinor([1.5], 'JPY')), 'MONEY_AMOUNT_INVALID');
  assert.strictEqual(codeOf(() => MO.sumMinor([NaN], 'AUD')), 'MONEY_AMOUNT_INVALID');
  assert.strictEqual(codeOf(() => MO.sumMinor([Infinity], 'BHD')), 'MONEY_AMOUNT_INVALID');
});
ok('diffMinor is first minus second, in that order: 5 - 9 = -4, 9 - 5 = 4 (RED if: the operands of minusMoney are swapped)', () => {
  assert.strictEqual(MO.diffMinor(5, 9, 'JPY'), -4);
  assert.strictEqual(MO.diffMinor(9, 5, 'JPY'), 4);
});
ok('diffMinor: zero and two negatives: 0 - 0 = 0, -5 - (-9) = 4 (RED if: the second operand is added instead of taken away)', () => {
  assert.strictEqual(MO.diffMinor(0, 0, 'AUD'), 0);
  assert.strictEqual(MO.diffMinor(-5, -9, 'AUD'), 4);
});
ok('diffMinor in 3-decimal currencies: KWD 1234500 - 500 = 1234000, BHD "1000" - "2500" = -1500 (database text reads as numbers) (RED if: Number() is dropped and the text is concatenated)', () => {
  assert.strictEqual(MO.diffMinor(1234500, 500, 'KWD'), 1234000);
  assert.strictEqual(MO.diffMinor('1000', '2500', 'BHD'), -1500);
});
ok('diffMinor: null, undefined and "" read 0 (null - undefined = 0, "" - 5 = -5) (RED if: a blank is refused)', () => {
  assert.strictEqual(MO.diffMinor(null, undefined, 'JPY'), 0);
  assert.strictEqual(MO.diffMinor('', 5, 'JPY'), -5);
});
ok('diffMinor REFUSES text, a part unit, NaN and Infinity: MONEY_AMOUNT_INVALID in 0-, 2- and 3-decimal currencies (RED if: minorOf lets a non-finite figure through)', () => {
  ['JPY', 'AUD', 'KWD'].forEach((currency) => {
    assert.strictEqual(codeOf(() => MO.diffMinor('abc', 1, currency)), 'MONEY_AMOUNT_INVALID');
    assert.strictEqual(codeOf(() => MO.diffMinor(1.5, 0, currency)), 'MONEY_AMOUNT_INVALID');
    assert.strictEqual(codeOf(() => MO.diffMinor(NaN, 1, currency)), 'MONEY_AMOUNT_INVALID');
    assert.strictEqual(codeOf(() => MO.diffMinor(1, Infinity, currency)), 'MONEY_AMOUNT_INVALID');
  });
});
ok('a missing currency refuses both sums, never a bare amount (RED if: the currency default becomes "INR")', () => {
  assert.strictEqual(codeOf(() => MO.diffMinor(5, 2)), 'MONEY_CURRENCY_MISSING');
  assert.strictEqual(codeOf(() => MO.sumMinor([5], undefined)), 'MONEY_CURRENCY_MISSING');
});
ok('addMinor is the mirror of diffMinor: -4 + 10 = 6 and KWD 1234500 + 500 = 1235000 (RED if: addMinor calls minusMoney)', () => {
  assert.strictEqual(MO.addMinor(-4, 10, 'JPY'), 6);
  assert.strictEqual(MO.addMinor(1234500, 500, 'KWD'), 1235000);
});
ok('HC-1: minorOf reads a number, a decimal text or a blank; [] false true "0x10" [5] an object and a Date REFUSE (RED if: minorOf goes back to Number(value) alone), through sumMinor, diffMinor, signMinor and isZeroMinor', () => {
  const loose = [[], false, true, '0x10', [5], {}, new Date(0), '1e3', 'abc'];
  loose.forEach((value) => {
    assert.strictEqual(codeOf(() => MO.sumMinor([value], 'AUD')), 'MONEY_AMOUNT_INVALID', 'sumMinor ' + JSON.stringify(value));
    assert.strictEqual(codeOf(() => MO.diffMinor(value, 0, 'AUD')), 'MONEY_AMOUNT_INVALID', 'diffMinor ' + JSON.stringify(value));
    assert.strictEqual(codeOf(() => MO.signMinor(value)), 'MONEY_AMOUNT_INVALID', 'signMinor ' + JSON.stringify(value));
    assert.strictEqual(codeOf(() => MO.isZeroMinor(value)), 'MONEY_AMOUNT_INVALID', 'isZeroMinor ' + JSON.stringify(value));
  });
  assert.strictEqual(MO.sumMinor([100, '250', ' 5 ', '-7', null, ''], 'AUD'), 348, 'the forms the books carry still add: 100 + 250 + 5 - 7');
});
ok('HC-2: sumMinor reads a row\'s own currency: AUD 100 + AUD 50 = 150, but an AUD row and a USD row REFUSE (409 MONEY_CURRENCY_MISMATCH), never added (RED if: the row currency is ignored)', () => {
  assert.strictEqual(MO.sumMinor([{ currency: 'AUD', a: 100 }, { currency: 'AUD', a: 50 }], 'AUD', (row) => row.a), 150);
  assert.strictEqual(codeOf(() => MO.sumMinor([{ currency: 'AUD', a: 100 }, { currency: 'USD', a: 50 }], 'AUD', (row) => row.a)), 'MONEY_CURRENCY_MISMATCH');
  assert.strictEqual(MO.sumMinor([{ a: 100 }, { a: 50 }], 'AUD', (row) => row.a), 150, 'a row that names no currency is read in the books\' own');
});

console.log(n + ' checks');
