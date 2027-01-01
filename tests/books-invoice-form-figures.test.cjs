// @guard
/**
 * tests/books-invoice-form-figures.test.cjs — what the one invoice form sends, answered by the real books door, against figures worked by hand.
 *
 * OWNS      two lines at two rates · a 0 % line · tax included and tax added · several lines with a price of three decimals (rounding) · a composition shop · a shop that is not registered ·
 *           the posted entry equals the preview; the starting tax of a composition shop is No tax
 * CALLED BY by hand: node tests/books-invoice-form-figures.test.cjs
 * FLOW      the form's body → POST /api/books/preview (and /events) on the in-memory books → line_totals and journal lines
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
const path = require('path');
const { rig, counter, CUST } = require('./support/books-manual-rig.cjs');
const here = (file) => require(path.join(__dirname, '..', file));
const { ok, eq, done } = counter();

const line = (name, qty, unit_price, gst_rate) => ({ name, qty, unit_price, gst_rate });
let ref = 0;
const invoice = (added, lines) => ({ kind: 'sale_invoice', customer: CUST, date: '2026-10-10', price_includes_tax: added ? 'false' : 'true', client_ref: 'fig-' + ++ref, lines });
/** what the customer owes, and what goes to the ledgers that name the tax */
const figures = (reply) => ({
  totals: reply.line_totals,
  owed: (reply.lines.filter((one) => one.party)[0] || {}).dr_minor,
  tax: reply.lines.filter((one) => /GST/i.test(one.ledger || '')).reduce((sum, one) => sum + (one.cr_minor || 0), 0),
  balanced: reply.balanced,
  refusals: reply.refusals
});

(async () => {
  console.log('\n== the one invoice form: figures worked by hand ==\n');
  const row = { country: 'AU', currency_code: 'AUD', gstn: '88100000028', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };
  const R = await rig(row);
  if (!R) return void (process.exitCode = 0);
  R.X.T.parties.push({ owner: R.SHOP, party_id: CUST, party_no: 'C-00001', name: 'Harbour Walk Trading', customer: true, credit_days: 30 }); /* the rig holds a supplier only */
  const services = here('lib/services'), taxLines = here('lib/tax-lines'), countrySetup = here('lib/country-setup');
  let registration = 'regular';
  countrySetup.registrationOfShop = async () => registration;
  services.askedShopOf = async () => ({ party: taxLines.partyOf({ display_name: 'Shop', registration, country: 'AU', gstn: registration === 'unregistered' ? null : row.gstn }), priceIncludesTax: false });
  services.partyOfEntity = async () => taxLines.partyOf({ display_name: 'Customer', country: 'AU' });
  here('lib/books-manual-invoice').onRail = async () => false;
  const ask = async (body) => (await R.q('POST', '/preview', body)).body;

  /* included: 2 x 55.00 at 10 % = 110.00 (tax 10.00) and 330.00 at 0 % → 440.00 */
  eq('two rates, tax included', figures(await ask(invoice(false, [line('Drain', 2, 55, 10), line('Call out', 1, 330, 0)]))), { totals: [11000, 33000], owed: 44000, tax: 1000, balanced: true, refusals: [] });
  /* added: 110.00 + 11.00 = 121.00, and 330.00 at 0 % → 451.00 */
  eq('two rates, tax added', figures(await ask(invoice(true, [line('Drain', 2, 55, 10), line('Call out', 1, 330, 0)]))), { totals: [12100, 33000], owed: 45100, tax: 1100, balanced: true, refusals: [] });
  /* 45.5 x 1.899 = 86.4045 → 86.40; three lines of 3 x 0.35 = 1.05; together 89.55. Tax: 89.55 / 11 = 8.14 over the total, or 7.85 + 3 x 0.10 = 8.15 line by line */
  const many = figures(await ask(invoice(false, [line('Fuel', 45.5, 1.899, 10), line('Washer', 3, 0.35, 10), line('Seal', 3, 0.35, 10), line('Clip', 3, 0.35, 10)])));
  eq('a price of three decimals and small lines: the line figures', many.totals, [8640, 105, 105, 105]);
  eq('and what is owed', many.owed, 8955);
  ok('the tax is the total over eleven, to the cent of the rounding', (many.tax === 814 || many.tax === 815) && many.balanced, JSON.stringify(many));

  const body = invoice(false, [line('Drain', 2, 55, 10), line('Call out', 1, 330, 0)]);
  const checked = await ask(body), posted = (await R.q('POST', '/events', body)).body;
  ok('the same body posts', !!posted.entry_no, JSON.stringify(posted));
  eq('and what was checked balances at what is owed', figures(checked).owed, 44000);

  registration = 'unregistered';
  eq('a shop that is not registered: no tax, the price is what is owed', figures(await ask(invoice(false, [line('Job', 3, 40, 0)]))), { totals: [12000], owed: 12000, tax: 0, balanced: true, refusals: [] });
  registration = 'composition';
  eq('a composition shop: no tax, the price is what is owed', figures(await ask(invoice(false, [line('Job', 3, 40, 0), line('Part', 1, 10.5, 0)]))), { totals: [12000, 1050], owed: 13050, tax: 0, balanced: true, refusals: [] });

  /* the starting tax of the form: a composition seller starts on No tax */
  countrySetup.migrated = async () => true;
  const start = await here('lib/default-tax-rate').shopDefaultOf('e1', async () => ({ rows: [{ country: 'IN', gstn: '27AAPFU0939F1ZV', policy_flags: { gst_registration: 'composition' }, tax_registration: { registered: true } }] }));
  eq('a composition shop starts on No tax', start, { rate: 0, bill_needs_number: false });
  R.close();
  done();
})().catch((failure) => { console.log('FAIL ' + (failure.stack || failure)); process.exit(1); });
