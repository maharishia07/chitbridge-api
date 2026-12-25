// @guard
'use strict';
/**
 * tests/acc-253-round-line.test.cjs — ACC-253: the line of a seller-priced round carries price and quantity, never a total of its own.
 * OWNS      the proof for lib/chit-proposal.js priceLines: what the round's money comes to (worked by the real engine) and that the line holds no `total`
 * CALLED BY scripts/guards.cjs
 * FLOW      one issued line + the seller's override → priceLines → lib/tax-lines invoiceFor (the one engine) → the line's figure
 * CARD      14-accounting/README
 * Hand-computed, no tax on the lines: JPY 3 x 33.5 = 100.5, the yen has no decimals = 101 · AUD 3 x 3.335 = 10.005 = 10.01 · 4 x 25.00 less 10.00 = 90.00.
 */
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const assert = require('assert');
const { priceLines } = require('../lib/chit-proposal');
const taxLines = require('../lib/tax-lines');

let n = 0;
const ok = (cond, name) => {
  assert(cond, name);
  n++;
  console.log('   ok   ' + name);
};
/** the one line of a round: the issued line (with the total it had then) under the seller's override */
function roundLine(issued, override) {
  const copy = { lines: [issued], live: [{ live: issued, original: issued }] };
  return priceLines(copy, [Object.assign({ line_index: 0 }, override)]).lines[0];
}
/** what the round shows: the engine's invoice, read into the header's money block exactly as priceMoney does */
const figureOf = (line, currency) =>
  Number(require('../routes/chits').moneyOfInvoice(invoiceOf(line, currency), currency).total);
const invoiceOf = (line, currency) =>
  taxLines.invoiceFor({ lines: [line], seller: { Country: 'AU' }, buyer: { Country: 'AU' }, currency }).invoice;

const item = (extra) => Object.assign({ particulars: 'Thing', name: 'Thing', unit: 'nos', quantity: 1, price: 30, total: 30, gst_rate: 0 }, extra);
const cases = [
  ['JPY 3 x 33.5 = 101', item({}), { price: 33.5, quantity: 3 }, 'JPY', 101],
  ['AUD 3 x 3.335 = 10.01', item({}), { price: 3.335, quantity: 3 }, 'AUD', 10.01],
  ['4 x 25 less the line discount 10 = 90', item({ price: 25, quantity: 4, discount: 10, total: 90 }), { price: 25 }, 'AUD', 90]
];
console.log('\nACC-253 · a priced round: the engine works the line out');
for (const [name, issued, override, currency, expected] of cases) {
  const line = roundLine(issued, override);
  const got = figureOf(line, currency);
  ok(got === expected, name + ' (the engine says ' + got + ')');
  if (!process.env.PIN_ONLY) ok(!('total' in line), name + ': the line carries no total of its own (' + line.total + ')');
}
console.log('\n  ' + n + ' checks, all green');
process.exitCode = 0; /* routes/chits holds timers */
