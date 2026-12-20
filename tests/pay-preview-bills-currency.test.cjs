'use strict';
// @guard
/**
 * tests/pay-preview-bills-currency.test.cjs — THE PAY PREVIEW SAYS WHICH CURRENCY THE OPEN BILLS CARRY (money-std2-1220, CUR-1 D0)
 *
 * OWNS      (1) books-money-ops.sharedCurrency, both ways: one currency across the rows → that code; no rows, a row with no currency, or two currencies → null
 *           (never the shop's, never a guess) · (2) the cost-blind reader keeps `bills_currency` on the preview (a currency is not a cost; the blind answer has the owner's keys) ·
 *           (3) lib/books.js proposeFor answers `bills_currency` through sharedCurrency and routes/books.js sends it on the preview door, so the web's allocation sums (rows with no currency) read it
 * CALLED BY scripts/guards.cjs (enrolled by the @guard marker above)
 * FLOW      the three helpers called directly · the two source files read as text for the wiring
 * CARD      14-accounting/README
 */
const fs = require('fs');
const path = require('path');
const Ops = require('../lib/books-money-ops');
const DV = require('../lib/dues-view');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('   ok   ' + name); }
  else { fail++; console.log('   FAIL ' + name + (detail ? '\n          ' + detail : '')); }
};
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

ok('one currency across the rows is named', Ops.sharedCurrency([{ currency: 'AUD' }, { currency: 'AUD' }]) === 'AUD');
ok('no rows has no currency (null, not the shop\'s)', Ops.sharedCurrency([]) === null && Ops.sharedCurrency(undefined) === null);
ok('a row with no currency makes it null', Ops.sharedCurrency([{ currency: 'AUD' }, { currency: '' }]) === null && Ops.sharedCurrency([{ currency: 'AUD' }, {}]) === null);
ok('two currencies are not one: null', Ops.sharedCurrency([{ currency: 'AUD' }, { currency: 'NZD' }]) === null);
ok('a picker reads the row its own way', Ops.sharedCurrency([{ ccy: 'INR' }], (row) => row.ccy) === 'INR');

const answer = { currency: 'AUD', bills_currency: 'AUD', party: { party_id: 'p', name: 'Kumar' }, proposal: [{ against_ref: 'a', bill_no: '1', due_date: '2026-12-01', open_minor: 101 }], open_minor: 101, words: 'x' };
const blind = DV.blindPayment('preview', answer, 'out', 'supplier');
ok('the cost-blind preview keeps bills_currency and hides the figure', blind.bills_currency === 'AUD' && blind.cost_hidden === true && blind.open_minor === null, JSON.stringify(blind));

ok('proposeFor answers bills_currency through sharedCurrency over the open bills\' own rows', /bills_currency: moneyOps\.sharedCurrency\(items\.filter\(/.test(read('lib/books.js')));
ok('the preview door sends bills_currency to the reader (owner and cut copy)', (read('routes/books.js').match(/bills_currency/g) || []).length >= 3);

const shape = require('../docs/contracts/api-output-shapes.json').routes['POST /api/books/payments/preview'].schema;
ok('the closed output shape lists bills_currency (a text or null), else the allow-list drops it from the answer', !!shape.properties.bills_currency && shape.properties.bills_currency.type.indexOf('null') >= 0 && shape.required.indexOf('bills_currency') < 0);

console.log('\npay-preview-bills-currency: ' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
