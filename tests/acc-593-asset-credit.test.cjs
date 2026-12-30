/**
 * acc-593-asset-credit.test.cjs — ACC-593: an asset added by hand claims tax only when the shop said it is registered (POST /api/books/assets).
 *
 * It claimed the tax of an asset bill whatever the shop had said: a shop not registered got 2,000.00 of GST paid and an asset at 20,000.00 for a van that cost it 22,000.00.
 * Hand-worked, van 22,000.00 with GST inside, or 20,000.00 + 10% on top: not registered or composition → cost 22,000.00, no GST, bank 22,000.00, register 22,000.00 ·
 * registered → 20,000.00 + 2,000.00, register 20,000.00 · nobody said → refused with the registration question, nothing posted · nobody said and a bill at 0 → posts.
 * India, price without tax and no supplier number: the tax cannot be worked out, so it is asked (asset and expense door), never the net posted.
 * A door with nobody to ask (the till day) still posts for a shop that never answered. The doors that build a tax event are named below with their state.
 * Run: node tests/acc-593-asset-credit.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-manual-bill-tax.js
 */
'use strict';
const fs = require('fs'), path = require('path');
const { rig, counter, SHOP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();
const AU = (flags) => ({ country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: flags });

/* every function of lib/books*.js that puts tax on an event (or reads it), and what it does about a shop that is not registered or never said */
const DOORS = {
  'books-period.js:assetPrice': 'asks (through addAsset)', 'books-period.js:addAsset': 'asks',
  'books-manual-bill-tax.js:expenseFromBill': 'asks (called by BUILD.expense: the typed expense and the supplier bill)',
  'books-manual.js:heldNames': 'asks (the lines read under this name are BUILD.expense, which starts right after it: the typed expense and the supplier bill)',
  'books-hooks-use.js:assetTaxedCosts':'exempt: reads the rows for the register cost, puts no tax on an event',
  'books-hooks-use.js:costOfRows': 'exempt: adds the rows up for the register cost, puts no tax on an event', 'books-hooks-use.js:withoutCredit': 'asks (called by withBuyerCredit and the return reader)', 'books-hooks-use.js:rcmOnEvents': 'asks (withBuyerCredit, after it)',
  'books-rcm-note.js:ledgersOf': 'exempt: finds the reverse-charge ledgers, puts no tax on an event', 'books-rcm-note.js:invoiceOf': 'exempt: reads the booked bill, puts no tax on an event',
  'books-rcm-note.js:fromBooks': 'exempt: reads the booked reverse-charge lines, puts no tax on an event',
  'books-rcm-note.js:rewrite': 'follows the booked bill: claims only what claimedOn says the bill claimed (ACC-628)',
  'books-hooks-use.js:expenseEvent': 'asks (withBuyerCredit reads input_tax too)',
  'books-hooks-use.js:assetEvent': 'asks (withBuyerCredit), and the register takes the ledger\'s cost',
  'books-hooks-use.js:resaleEvent': 'asks (withBuyerCredit)',
  'books-hooks.js:receiptPostEvent': 'asks (withBuyerCredit)', 'books-hooks.js:expenseVerdict': 'asks (withBuyerCredit)',
  'books-hooks.js:supplierNoteVerdict': 'asks (withBuyerCredit)', 'books-hooks.js:boughtCounterBillVerdict': 'asks (withBuyerCredit)',
  'books-hooks.js:returnEventOf': 'exempt: till and sales have their own rule', 'books-hooks.js:debitNoteVerdict': 'exempt: till and sales have their own rule',
  'books-hooks.js:walkinVerdict': 'exempt: till and sales have their own rule', 'books-hooks.js:ownCounterBillVerdict': 'exempt: till and sales have their own rule',
  'books-hooks.js:invoiceVerdict': 'exempt: till and sales have their own rule', 'books-manual-invoice.js:saleInvoice': 'exempt: sales have their own rule',
  'books-sale-credit-note.js:saleCreditNote': 'exempt: sales have their own rule', 'books-bank-sale.js:bankCustomerSale': 'exempt: sales have their own rule',
  'books-bank-return.js:bankSalesReturn': 'exempt: sales have their own rule',
  'books-bank-tax.js:bankLineTax': 'OPEN FIN-208: the bank line', 'books-bank-tax.js:withBankTax': 'OPEN FIN-208: the bank line', 'books-bank-tax.js:withContraFee': 'OPEN FIN-208: the bank line',
  'books-bank-tax.js:withBankOutputTax': 'exempt: sales have their own rule', 'books-bank-tax.js:bankSaleEvent': 'exempt: sales have their own rule'
};
/* books-period.js: tax PAYMENTS and reads of them; exempt: paying the tax office claims nothing */
const NOT_AN_EVENT = ['gstBalances', 'setOffOf', 'minorMap', 'namedPayments', 'gstStillOwed', 'closeCarryOf', 'storedPayment', 'gstPay'];
/* doors that name no tax key, found by their own words. Reversal, move-in and opening balances copy figures already in a book: exempt */
const BY_WORDS = [
  ['books-action.js', '.checkedEvent(store, books, built.ev, handle)', 'the accountant\'s journal asks before a tax account when it is prepared'],
  ['books-action.js', '.checkedEvent(store, books, event, handle)', 'and asks again when it is approved'],
  ['books-manual.js', 'noteCreditOf(x, held', 'the debit note takes back what was claimed on its bill'],
  ['books-manual.js', 'billTax.noCreditOf(x, event)', 'the typed expense asks']
];
const KEY = /(^|[\s{,.(])(input_tax|fee_input_tax|output_tax|by_rate|rcm)\s*(:|=(?![=>]))/;
const sourceOf = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', name), 'utf8');

function doorsInSource() {
  const found = new Set();
  fs.readdirSync(path.join(__dirname, '..', 'lib')).filter((name) => /^books.*\.js$/.test(name)).forEach((name) => {
    let inside = '(top)';
    sourceOf(name).split('\n').forEach((line) => {
      const named = line.match(/^(?:async )?function (\w+)|^const (\w+) = (?:async )?(?:\(|function)/);
      if (named) inside = named[1] || named[2];
      const code = line.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '');
      if (/^\s*\*/.test(line) || !KEY.test(code) || (name === 'books-period.js' && NOT_AN_EVENT.includes(inside))) return;
      found.add(name + ':' + inside);
    });
  });
  return Array.from(found);
}
function guard() {
  const found = doorsInSource();
  eq('guard: every function that puts tax on an event is named with its state', found.filter((door) => !DOORS[door]), []);
  eq('guard: no named door has gone', Object.keys(DOORS).filter((door) => !found.includes(door)), []);
  BY_WORDS.forEach(([file, words, state]) => ok('guard: ' + state, sourceOf(file).includes(words)));
  ok('guard: the asset door asks through the one function', /noCreditOf\(x, event\)/.test(sourceOf('books-period.js')));
}

/* STAND-IN: the in-memory store has no asset register table */
function standInRegister() {
  const Assets = require('../lib/books-assets'), held = [];
  Assets.need = async () => {};
  Assets.add = async (handle, entity, row) => {
    const kept = Object.assign({ asset_id: 'a' + (held.length + 1), accumulated_minor: 0 }, row);
    held.push(kept);
    return kept;
  };
  return held;
}

/* India, not registered, price WITHOUT tax and no supplier number: CGST + SGST or IGST cannot be told, so it is asked and the net is never posted (asset and expense door) */
async function india(setup) {
  const shopRow = { country: 'IN', currency_code: 'INR', gstn: null, timezone: 'Asia/Kolkata', policy_flags: { gst_registration: 'unregistered' } };
  const R = await rig(shopRow);
  const held = standInRegister(), T = R.X.T;
  setup.registrationOfShop = async () => 'unregistered';
  const bill = (inc) => ({ price_includes_tax: inc, lines: [{ name: 'Van', qty: 1, unit_price: 20000, gst_rate: 18 }] });
  const klass = require('../lib/reg-in').depreciation.assetClasses[0].class;
  const asset = (inc, ref) => R.q('POST', '/assets', { name: ref, class: klass, date: '2026-10-05', how: 'bank', bill: bill(inc), client_ref: ref });
  const expense = (inc, ref) => R.q('POST', '/events', { kind: 'expense', class: 'rent', paid_from: 'bank', date: '2026-10-05', amount: 20000, bill: bill(inc), client_ref: ref });
  const supplierBill = (inc, ref) => R.q('POST', '/events', Object.assign({ kind: 'supplier_bill', supplier: '33333333-3333-4333-8333-333333333333', class: 'rent', date: '2026-10-05', client_ref: ref }, bill(inc)));
  for (const [word, send] of [['asset', asset], ['expense', expense], ['supplier bill', supplierBill]]) {
    const was = T.entries.length;
    const r = await send(false, 'net-' + word);
    eq('India, price without tax, no supplier number: ' + word + ' asked, nothing posted', [r.status, T.entries.length - was], [400, 0]);
    ok(word + ': the question says the tax cannot be worked out', /cannot be worked out/.test(String(r.body.error)), r.body.error);
  }
  const whole = await asset(true, 'gross');
  eq('India, the same price with tax inside posts whole', [whole.status, held.map((row) => row.cost_minor)], [200, [2000000]]);
  R.close();
}

(async () => {
  console.log('\n══ ACC-593: an asset added by hand, by what the shop said about registration ══\n');
  guard();
  const R = await rig(AU({ gst_registration: 'unregistered' }));
  if (!R) return done();
  const held = standInRegister();
  const { X, q } = R, T = X.T, setup = require('../lib/country-setup');
  setup.registrationOfShop = async () => {
    const said = X.db.countryRow.policy_flags.gst_registration; /* an ABN alone is no registration: "registered" is what the owner said */
    return setup.registrationOf({ country: X.db.countryRow.country, number: X.db.countryRow.gstn, scheme: said, tax_registration: said && said !== 'unregistered' ? { registered: true } : null });
  };
  const shop = (flags) => { X.db.countryRow = AU(flags); };
  const roleOf = (code) => (T.accounts.find((a) => a.code === code) || {}).role;
  const dr = (role) => T.lines.filter((l) => roleOf(l.code) === role).reduce((total, l) => total + Number(l.dr_minor) - Number(l.cr_minor), 0);
  const klass = require('../lib/reg-au').depreciation.assetClasses[0].class;
  const van = (price, inc, rate) => ({ supplier_gstin: '98765432122', my_gstin: '12345679016', price_includes_tax: inc, lines: [{ name: 'Van', qty: 1, unit_price: price, gst_rate: rate }] });
  let n = 0;
  const add = async (bill) => {
    const was = { gst: dr('gst_paid'), bank: dr('bank'), entries: T.entries.length, rows: held.length };
    const r = await q('POST', '/assets', { name: 'Van ' + ++n, class: klass, date: '2026-10-05', how: 'bank', bill, client_ref: 'van-' + n });
    const cost = held.length > was.rows ? held[held.length - 1].cost_minor : null;
    return { status: r.status, code: r.body.code, error: r.body.error, gst: dr('gst_paid') - was.gst, bank: was.bank - dr('bank'), entries: T.entries.length - was.entries, cost };
  };
  const posted = (a) => [a.status, a.cost, a.gst, a.bank];

  for (const [word, flags] of [['not registered', { gst_registration: 'unregistered' }], ['composition', { gst_registration: 'composition' }]]) {
    shop(flags);
    eq(word + ', 22000.00 with GST inside: cost 22000.00, no GST', posted(await add(van(22000, true, 10))), [200, 2200000, 0, 2200000]);
    eq(word + ', 20000.00 + GST on top: cost 22000.00, no GST', posted(await add(van(20000, false, 10))), [200, 2200000, 0, 2200000]);
  }
  shop({ gst_registration: 'regular' });
  eq('registered, with GST inside: 20000.00 + 2000.00', posted(await add(van(22000, true, 10))), [200, 2000000, 200000, 2200000]);
  eq('registered, on top: 20000.00 + 2000.00', posted(await add(van(20000, false, 10))), [200, 2000000, 200000, 2200000]);

  shop({});
  const unsaid = await add(van(22000, true, 10));
  eq('nobody said, a bill with tax: asked, nothing posted', [unsaid.status, unsaid.code, unsaid.entries, unsaid.gst, unsaid.cost], [409, 'TAX_REGISTRATION_UNKNOWN', 0, 0, null]);
  ok('the question is the registration one', /registered for GST\?/.test(String(unsaid.error)), unsaid.error);
  eq('nobody said, a bill at 0: posts', posted(await add(van(500, true, 0))), [200, 50000, 0, 50000]);

  /* a door with nobody to ask: the till day of a shop that never answered still closes */
  const day = await X.B.postEntry(X.db, SHOP, { type: 'walkin_day', ref: 'TD-593', date: '2026-10-06', currency: 'AUD', modes: { cash: 110 }, by_rate: [{ rate: 10, taxable: 100, gst: 10 }] });
  eq('nobody said: the till day still posts', day.ok, true);

  R.close();
  await india(setup);
  done();
})().catch((e) => { ok('the run finished', false, String((e && e.stack) || e).slice(0, 900)); done(); });
