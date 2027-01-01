/**
 * books-event-words.test.cjs — every field of every tile of GET /events has its own word, in every country, and the typed lines have headings.
 * Proves: no tile can reach a screen with a field shown as its key ("doc_no", "customer": the owner's walk, 1 Jan 2027); the preview answers each typed line's total from the engine.
 * HAND FIGURES (AU 10% inclusive): lines 2 x 55.00 and 1 x 330.00 -> 110.00 and 330.00.
 * Run: the api test runner on a SIT box or CI
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-event-words.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const { rig, counter, CUST } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

const SHOPS = [['AU', 'AUD'], ['IN', 'INR'], ['AE', 'AED'], ['NZ', 'NZD']];

function everyTileHasWords(country, currency) {
  const events = require('../lib/books-manual').catalogue({ country, currency_code: currency, policy_flags: {} }).events;
  const bare = [];
  for (const entry of events) for (const field of entry.fields || []) {
    if (!field.label || field.label === field.key) bare.push(entry.kind + '.' + field.key);
    if (field.key === 'lines' && entry.kind !== 'journal' && !(field.columns && Object.values(field.columns).every(Boolean))) bare.push(entry.kind + '.lines headings');
  }
  eq(country + ': every field of ' + events.length + ' tiles has a word', bare, []);
}

async function lineTotals() {
  const row = { country: 'AU', currency_code: 'AUD', gstn: '88100000028', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };
  const R = await rig(row);
  if (!R) return;
  const services = require('../lib/services'), taxLines = require('../lib/tax-lines');
  require('../lib/country-setup').registrationOfShop = async () => 'regular';
  services.askedShopOf = async () => ({ party: taxLines.partyOf({ display_name: 'Shop', registration: 'regular', country: 'AU', gstn: row.gstn }), priceIncludesTax: false });
  services.partyOfEntity = async () => taxLines.partyOf({ display_name: 'Customer', country: 'AU' });
  require('../lib/books-manual-invoice').onRail = async () => false;
  const said = await R.q('POST', '/preview', { kind: 'sale_invoice', customer: CUST, date: '2026-10-05', price_includes_tax: true, client_ref: 'words-1', lines: [{ name: 'A', qty: 2, unit_price: 55, gst_rate: 10 }, { name: 'B', qty: 1, unit_price: 330, gst_rate: 10 }] });
  eq('the preview answers each line total from the engine', said.body.line_totals, [11000, 33000]);
  ok('and nothing is posted', !R.X.T.entries.some((entry) => /words-1/.test(entry.source_ref || '')));
  R.close();
}

/** the table itself: a kind's own word first, the shared one next, and nothing made up for a field it does not know */
function theTable() {
  const words = require('../lib/books-event-words');
  eq("a kind's own word beats the shared one", [words.wordsFor('sale_invoice', 'date'), words.wordsFor('expense', 'date')], ['Invoice date', 'Date']);
  eq('a field without a word has none (never its key)', words.wordsFor('expense', 'no_such_field'), null);
  eq('and its tile field is left without a label', words.fieldWithWords('expense', { key: 'no_such_field' }, 'GST'), { key: 'no_such_field' });
  eq("a label the pack gave is kept, a note's price column is a difference", [words.fieldWithWords('debit_note', { key: 'lines', label: 'Given' }, 'VAT').label, words.lineColumns('debit_note', 'VAT').unit_price, words.lineColumns('debit_note', 'VAT').gst_rate], ['Given', 'Rate difference', 'VAT %']);
}

(async () => {
  theTable();
  for (const [country, currency] of SHOPS) everyTileHasWords(country, currency);
  await lineTotals();
  done();
})();
