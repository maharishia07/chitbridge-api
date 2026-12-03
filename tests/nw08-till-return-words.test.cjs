/**
 * nw08-till-return-words.test.cjs — NW-08 (night walk 3 Dec 2026, NIGHT-01 AU, Till · Take a return): all of a credit bill, "Reduce what they owe" chosen, and the panel read
 * "To give back A$1,100.00" with the button "Give back A$1,100.00" although nothing is handed back (the line under it was right: "Takes A$1,100.00 off what they owe").
 * ONE PLACE: retWords(how) gives the total line and the button for the way chosen; the panel and the button both read it.
 * HAND: Reduce what they owe → "Reduce what they owe" / "{total} off what they owe"; cash → "To give back" / "Give back {total}" (unchanged).
 * GUARD: put the fixed "To give back" / "Give back" back into the panel and this goes red.
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'tally-connector', 'till.html'), 'utf8');
const at = html.indexOf('\nfunction retWords(how){');
assert.ok(at >= 0, 'retWords is in the till');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };
const sb = { tx: (s) => s, RET_OWED: 'owed' };
vm.createContext(sb);
vm.runInContext(html.slice(at, html.indexOf('\n}\n', at) + 3), sb);
ok('Reduce what they owe: nothing is given back, and the words say so', () => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.retWords('owed'))), { total: 'Reduce what they owe', button: '{total} off what they owe' });
});
ok('the other direction: cash back still reads "Give back"', () => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(sb.retWords('cash'))), { total: 'To give back', button: 'Give back {total}' });
});
ok('the panel and the button read retWords, never a fixed "Give back"', () => {
  assert.ok(/'<div class="rettotal"><span>' \+ retWords\(RET_HOW\)\.total \+/.test(html));
  assert.ok(/txf\(retWords\(RET_HOW\)\.button, \{ total: money\(m\.total\) \}\)/.test(html));
  assert.ok(!/tx\('To give back'\) \+ '<\/span><b data-testid="till-ret-total">/.test(html));
});
console.log(n + ' passed');
