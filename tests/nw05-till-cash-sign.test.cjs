/**
 * nw05-till-cash-sign.test.cjs — NW-05 (night walk 3 Dec 2026, NIGHT-01 AU, Till): "Starting the day" and "Close the day" asked for "Cash in the drawer ($)" and "Cash counted ($)"
 * while every other figure read A$ (W3-08, the money format decision: a bare "$" cannot be told from USD).
 * ONE RULE: the till's curSym draws the currency's own sign when the locale's symbol is a bare "$" (CBLocale.moneySign), the same rule as the web money field (ui-money.js drawnSign).
 * HAND: AUD → "A$"; INR → "₹" (unchanged); no currency → "".
 * GUARD: put curSym back to CBLocale.symbol alone and AUD reads "$" again: red.
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'tally-connector', 'till.html'), 'utf8');
const at = html.indexOf('\nfunction curSym(){');
assert.ok(at >= 0, 'curSym is in the till');
const body = html.slice(at, html.indexOf('\n}\n', at) + 3);
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };
const signs = { AUD: { symbol: '$', moneySign: 'A$' }, INR: { symbol: '₹', moneySign: '₹' } };
function curSymFor(cur) {
  const sb = { cbQuiet: () => {}, shopCur: () => cur, window: {} };
  sb.window.CBLocale = sb.CBLocale = { symbol: (code) => signs[code].symbol, moneySign: (code) => signs[code].moneySign };
  vm.createContext(sb);
  vm.runInContext(body + '\n;this.__sym = curSym();', sb);
  return sb.__sym;
}
ok('AUD: the drawer and the count say A$, never a bare $', () => assert.strictEqual(curSymFor('AUD'), 'A$'));
ok('the other direction: a sign that is not a bare $ is kept (INR ₹); no currency, no sign', () => {
  assert.strictEqual(curSymFor('INR'), '₹');
  assert.strictEqual(curSymFor(''), '');
});
console.log(n + ' passed');
