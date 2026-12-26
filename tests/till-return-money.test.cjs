#!/usr/bin/env node
'use strict';
// @type: contract
// @guard
/**
 * till-return-money.test.cjs - a return on the till gives back what was PAID for the lines: their taxable value and tax. With the shop's prices before tax a 220.00 bill was refunded 200.00.
 *
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the hand cases of the return's money over the till master's own functions (retLineOf, retRateOf, retBack, retLeft, retPriorOf, retMoney, retCardShort, creditNoteSplit, dayFigures)
 * CALLED BY scripts/guards-list.cjs (by the @guard marker)
 * FLOW      lift the functions out of tools/tally-connector/till.html → a bill as the counter holds it (before tax: net has no tax) → read the money, then the day
 * CARD      09-counter/returns
 */
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'tools', 'tally-connector', 'till.html'), 'utf8').replace(/\r\n/g, '\n');
/** the source of one top-level function of the page */
function lift(name) {
  const start = PAGE.indexOf('\nfunction ' + name + '(');
  assert.ok(start >= 0, name + ' is not in the page');
  let depth = 0, at = PAGE.indexOf('{', start);
  for (; at < PAGE.length; at++) { if (PAGE[at] === '{') depth++; else if (PAGE[at] === '}' && --depth === 0) break; }
  return PAGE.slice(start + 1, at + 1) + '\n';
}
const round = (value) => Math.round(Number(value) * 100) / 100;
const till = { rmoney: round, r2: round, window: {}, RET_FOR: null, RET_QTY: null, RET_PRIOR: null, retKindOf: () => undefined, money: (value) => Number(value).toFixed(2),
  tx: (words) => words, txf: (words, values) => words.replace(/\{(\w+)\}/g, (all, key) => values[key]) };
till.shopMinor = (value) => Math.round(Number(value) * 100);
vm.createContext(till);
vm.runInContext(['firstStated', 'retLineOf', 'retPaidFor', 'retRateOf', 'retPriorOf', 'retLeft', 'retBack', 'retMoney', 'retCardShort', 'retStopWords', 'creditNoteSplit', 'dayFigures'].map((name) => (name === 'firstStated' ? '' : lift(name))).join(''), till);

/** a bill as the counter holds it: each line's shelf amount (net), taxable value and tax */
const line = (qty, net, taxable, tax) => ({ name: 'Item', qty, net, taxable, tax, gst_rate: 10 });
const bill = (lines, tax, payments) => ({ no: 'C1/1', lines, tax, payments: payments || [] });
/** what the sheet would hand back: the bill, how many of each line, and the notes already issued */
function giveBack(sold, quantities, notes) {
  Object.assign(till, { RET_FOR: sold, RET_QTY: quantities, RET_PRIOR: { 'C1/1': notes || [] } });
  return till.retMoney();
}
const noteOf = (result) => ({ lines: result.lines, total: -result.total, refunds: [{ how: 'Cash', amount: result.total }] });
let failures = 0;
/** one hand case */
const eq = (name, got, want) => {
  const same = JSON.stringify(got) === JSON.stringify(want);
  console.log((same ? '  ok ' : '  FAIL ') + name + (same ? '' : '\n       got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want)));
  if (!same) failures++;
};

const onTop = giveBack(bill([line(1, 200, 200, 20)], 20), [1]);
eq('prices before tax: 200.00 + 20.00 gives back 220.00, tax 20.00', [onTop.total, onTop.tax], [220, 20]);
eq('the paper adds up: the line 200.00, GST 20.00, given back 220.00', [-onTop.lines[0].net, -onTop.lines[0].tax, onTop.total], [200, 20, 220]);
eq('one of two 100.00: 110.00', giveBack(bill([line(2, 200, 200, 20)], 20), [1]).total, 110);
eq('200.00 less 10%: 198.00', giveBack(bill([line(1, 180, 180, 18)], 18), [1]).total, 198);
const before = { lines: [{ from_line: 0, qty: -1, net: -100, taxable: -100, tax: -10 }], total: -100, refunds: [{ how: 'Cash', amount: 100 }] };
eq('one already returned with 100.00 given before the repair: the second gives 110.00', giveBack(bill([line(2, 200, 200, 20)], 20), [1], [before]).total, 110);
eq('tax inside the price: 220.00 gives back 220.00, one of two 110.00', [giveBack(bill([line(2, 220, 200, 20)], 20), [2]).total, giveBack(bill([line(2, 220, 200, 20)], 20), [1]).total], [220, 110]);
eq('tax not decided: the invoice total of the line, never 200 + 0', giveBack(bill([line(1, 200, 200, null)], 0), [1]).total, 200);
eq('a shop that charges no tax, set to "on top": 200.00', giveBack(bill([line(1, 200, 200, 0)], 0), [1]).total, 200);
const thirds = bill([line(3, 99.99, 99.99, 10)], 10), notes = [];
for (let turn = 0; turn < 3; turn++) notes.push(noteOf(giveBack(thirds, [1], notes)));
eq('3 x 33.33 + 10% returned one at a time: 36.66, 36.66, 36.67', notes.map((note) => -note.total), [36.66, 36.66, 36.67]);
eq('a bill that carries tax whose line says neither figure is refused, not guessed', [giveBack(bill([{ name: 'Old', qty: 1, net: 200 }], 20), [1]).total, giveBack(bill([{ name: 'Old', qty: 1, net: 200 }], 20), [1]).unknown.name], [0, 'Old']);
const nameless = giveBack(bill([line(1, 200, 200, 20), { qty: 1, net: 50 }], 20), [1, 1]);
eq('a line with no name and no figures beside a good one stops the whole return, never counted as 0.00', [nameless.total, /for this item,/.test(till.retStopWords(nameless))], [0, true]);
eq('the sheet reads the bill, never the shop\'s price setting of today', /taxIncluded|price_includes_tax/.test(lift('retMoney') + lift('retLineOf') + lift('retPaidFor')), false);

const split = bill([line(1, 200, 200, 20)], 20, [{ how: 'Card', amount: 100 }, { how: 'Cash', amount: 120 }]);
Object.assign(till, { RET_PRIOR: {} });
eq('a card that paid 100.00 cannot take 220.00 back; cash can', [/100\.00/.test(till.retCardShort(split, 'Card', 220)), till.retCardShort(split, 'Card', 100), till.retCardShort(split, 'Cash', 220)], [true, '', '']);
Object.assign(till, { RET_PRIOR: { 'C1/1': [{ refunds: [{ how: 'Card', amount: 60 }], lines: [] }] } });
eq('what already went back to the card counts: 40.00 is left on it', [till.retCardShort(split, 'Card', 40), /40\.00/.test(till.retCardShort(split, 'Card', 41))], ['', true]);

Object.assign(till, { RET_PRIOR: {} });
const rounded = Object.assign(bill([line(1, 10.02, 9.11, 0.91)], 0.91, [{ how: 'Card', amount: 10.01 }]), { round_off: -0.01 });
eq('lines 10.02 charged 10.01 by card: everything back goes through; 10.03 does not', [till.retCardShort(rounded, 'Card', 10.02), till.retCardShort(rounded, 'Card', 10.03) !== ''], ['', true]);
eq('payments not held on this counter: not known, so no card stop', till.retCardShort(bill([line(1, 200, 200, 20)], 20), 'Card', 220), '');
/** a bill read back from ChitBridge with no frozen invoice: the line says only its net */
const bare = (lines, tax, total, roundOff) => Object.assign(bill(lines, tax), { total, round_off: roundOff });
const pens = bare([{ name: 'Pen', qty: 2, net: 236, gst_rate: 18 }], 36, 236);
eq('no invoice, tax inside (2 x 118 = 236): everything back 236.00, one back 118.00', [giveBack(pens, [2]).total, giveBack(pens, [1]).total], [236, 118]);
eq('no invoice, lines 100 + 100, tax 20, total 220: refused, no guess', [giveBack(bare([{ name: 'A', qty: 1, net: 100 }, { name: 'B', qty: 1, net: 100 }], 20, 220), [1, 1]).total, Boolean(giveBack(bare([{ name: 'A', qty: 1, net: 100 }, { name: 'B', qty: 1, net: 100 }], 20, 220), [1, 1]).unknown)], [0, true]);
eq('the same with the invoice figures on the lines: 220.00', giveBack(bare([line(1, 100, 100, 10), line(1, 100, 100, 10)], 20, 220), [1, 1]).total, 220);
eq('lines 10.02 with round_off -0.01 make 10.01: the net is given', giveBack(bare([{ name: 'C', qty: 1, net: 10.02 }], 0.91, 10.01, -0.01), [1]).total, 10.02);
const sale = { total: 220, payments: [{ how: 'Cash', amount: 220 }] };
eq('a sale of 220.00 fully returned leaves 0.00 in the day (200.00 given left 20.00)', [till.dayFigures([sale, Object.assign({ kind: 'credit_note' }, noteOf(onTop))]).total,
  till.dayFigures([sale, { kind: 'credit_note', total: -200, refunds: [{ how: 'Cash', amount: 200 }] }]).total], [0, 20]);
process.exitCode = failures ? 1 : 0;
