'use strict';
// @guard
/* money-hooks-1218: books-hooks adds and subtracts major-unit figures through minor units (sumMajor / diffMajor). On figures that sit on the currency's grain the result must be the
   figure roundMoney(float sum) gave; no ISO currency (a chit that states none) keeps the 2-decimal answer; the source holds no bare sum over a mode map. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const hooks = Object.assign({ roundMoney: require('../lib/books-hooks').roundMoney }, require('../lib/books-hooks-money'));
let seed = 12345;
const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
const grid = (currency) => { const d = { INR: 2, AUD: 2, JPY: 0, KWD: 3, null: 2 }[String(currency)]; return (next() % 2000001 - 1000000) / Math.pow(10, d); };
let checked = 0;
for (const currency of ['INR', 'AUD', 'JPY', 'KWD', null]) {
  for (let i = 0; i < 4000; i++) {
    const values = Array.from({ length: 1 + (next() % 6) }, () => grid(currency));
    assert.strictEqual(hooks.sumMajor(values, currency), hooks.roundMoney(values.reduce((total, value) => total + value, 0), currency), 'sum ' + currency + ' ' + values.join('+'));
    const [first, second] = values.concat([0]);
    assert.strictEqual(hooks.diffMajor(first, second, currency), hooks.roundMoney(first - second, currency), 'diff ' + currency + ' ' + first + '-' + second);
    checked += 2;
  }
}
assert.strictEqual(hooks.sumMajor([0.1, 0.2], 'INR'), 0.3);
assert.strictEqual(hooks.sumMajor([], 'INR'), 0);
const codeOf = (run) => { try { run(); return 'none'; } catch (error) { return error.code; } };
assert.strictEqual(codeOf(() => hooks.sumMajor([1.5, 2.5], 'XYZ')), codeOf(() => hooks.roundMoney(4, 'XYZ'))); /* an unlisted code is refused as before, by the same code */
const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-hooks.js'), 'utf8');
assert(!/const waitingMinor/.test(source), 'waitingMinor held major units: it is waitingMajor');
assert(!/roundMoney\(Object\.keys\([^)]*\)\.reduce/.test(source), 'a mode map is added through sumMajor, not reduce');
console.log('books-hooks-sum-major: ' + checked + ' figures agree\n  ' + checked + ' passed, 0 failed · ' + checked + ' checks');
