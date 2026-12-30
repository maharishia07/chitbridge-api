/**
 * The bank line's two answers for money that is the shop's own ("Sales" with no invoice, and the owner's money put in) are offered where the country pack says so (bank.money_in): AU yes, IN AE NZ no.
 * A sale by its kind (kind bank_sale with supply_kind) is refused where the pack offers no sale. No database.
 */
// @guard
'use strict';
const assert = require('assert');
const regulation = require('../lib/regulation');
const takings = require('../lib/bank-entry-takings');
const { bankSaleEvent } = require('../lib/books-bank-tax');

const CASES = [['AU', 'AUD', true], ['IN', 'INR', false], ['AE', 'AED', false], ['NZ', 'NZD', false]];
const helpers = { modeOf: async () => 'bank', narr: (body, words) => words, sourceRef: () => ({}), own: (x, event) => event };

(async () => {
  let pass = 0;
  for (const [country, cur, yes] of CASES) {
    const pack = regulation.packFor(country);
    const offered = takings.listed([], pack, [], []).map((one) => one.id);
    assert.deepStrictEqual(offered, yes ? ['sale', 'owner_capital'] : [], country + ': the answers offered for money in');
    const x = { s: { country }, cur };
    const sale = bankSaleEvent(x, { supply_kind: 'gst_free', amount_minor: 1000, date: '2026-09-01' }, helpers);
    if (yes) assert.strictEqual((await sale).money_in.minor, 1000, country + ': the sale by its kind is built for the whole figure');
    else await assert.rejects(sale, /not offered for this country/, country + ': a sale by its kind is refused');
    pass++;
  }
  console.log('bank-money-in-countries: ' + pass + ' passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
