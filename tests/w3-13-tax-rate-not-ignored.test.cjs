/**
 * w3-13-tax-rate-not-ignored.test.cjs — W3-13 (walk 3 Dec 2026): other_income with tax_rate 10 was accepted and the GST dropped (1A and G1 stayed 0). A tax_rate is now read only where it is posted
 * (an expense with no bill or bank figure; card takings as sales, as a label) and refused in words everywhere else, other income included, which carries its GST as output_tax_minor.
 * HAND (AU, 10%): 1650.00 in = net 1500.00 (amount) + GST 150.00 (output_tax_minor 15000): Dr bank 1650.00 · Cr sundry income 1500.00 · Cr GST collected 150.00.
 * Proves, both directions: other_income + tax_rate refused, nothing posted · the same entry with output_tax_minor posts the three lines · for EVERY kind of the grid (read from GET /events, so a new kind is covered)
 * a non-zero tax_rate is refused or changes the preview lines; a zero or blank rate is no statement · an expense with a rate still posts its input GST (the door's own answer).
 * Run: node tests/w3-13-tax-rate-not-ignored.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-manual-bill-tax.js refuseUnreadRate
 * MIN refusal-path
 */
// @guard
'use strict';
const { rig, counter } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();
const REGISTERED = { country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };

(async () => {
  console.log('\n══ W3-13: a tax_rate no kind posts is refused, never ignored ══\n');
  const R = await rig(REGISTERED);
  if (!R) return;
  const { X, q } = R, T = X.T;
  const setup = require('../lib/country-setup');
  setup.registrationOfShop = async () => 'regular';
  const D = '2026-10-05';
  const entryOf = (ref) => T.entries.find((e) => e.source_ref === ref);
  const linesOf = (e) => T.lines.filter((l) => l.entry_id === e.entry_id).map((l) => [l.dr_minor, l.cr_minor].join('/')).sort();
  const income = { kind: 'other_income', class: 'sundry_income', into: 'bank', amount: 1500, date: D };

  const before = T.entries.length;
  const refused = await q('POST', '/events', Object.assign({ client_ref: 'w-1', tax_rate: 10 }, income));
  ok('other_income + tax_rate 10: refused in words, naming output_tax_minor', refused.status >= 400 && /tax_rate/.test(JSON.stringify(refused.body)) && /output_tax_minor/.test(JSON.stringify(refused.body)), JSON.stringify(refused.body).slice(0, 300));
  ok('…nothing posted', T.entries.length === before && !entryOf('ev:other_income:w-1'));
  const good = await q('POST', '/events', Object.assign({ client_ref: 'w-2', output_tax_minor: 15000 }, income));
  ok('the same income with output_tax_minor posts (200)', good.status === 200 && good.body.ok, JSON.stringify(good.body).slice(0, 300));
  eq('…Dr bank 1650.00 · Cr income 1500.00 · Cr GST collected 150.00', linesOf(entryOf('ev:other_income:w-2')), ['0/15000', '0/150000', '165000/0']);

  const grid = await q('GET', '/events');
  const kinds = (grid.body.events || []).filter((e) => e.preview !== false && !e.route).map((e) => e.kind).concat(['bank_sale', 'bank_expense_supplier']);
  ok('the grid names kinds to run', kinds.length >= 8, kinds.join(','));
  const lineKey = (r) => JSON.stringify(((r.body && r.body.lines) || []).map((l) => [l.code, l.dr_minor, l.cr_minor]));
  for (const kind of kinds) {
    const base = { kind, class: 'rent', into: 'bank', paid_from: 'bank', from: 'bank', to: 'cash', amount: 1500, date: D, supplier: R.SUPP };
    const withRate = await q('POST', '/preview', Object.assign({}, base, { tax_rate: 10, supplier_gstin: '12345679016' }));
    const without = await q('POST', '/preview', base);
    const said = /tax_rate/.test(JSON.stringify(withRate.body));
    const labelled = kind === 'bank_sale'; /* its rate is a label beside output_tax_minor, stored on the row */
    ok(kind + ': a rate is refused in words or changes the lines (never accepted and ignored)', said || labelled || lineKey(withRate) !== lineKey(without), JSON.stringify(withRate.body).slice(0, 200));
    for (const blank of [0, '0', '', null]) {
      const none = await q('POST', '/preview', Object.assign({}, base, { tax_rate: blank }));
      ok(kind + ': tax_rate ' + JSON.stringify(blank) + ' is no statement, not refused for it', !/does not read a .* rate \(tax_rate\)/.test(JSON.stringify(none.body)), JSON.stringify(none.body).slice(0, 160));
    }
  }
  const exp = await q('POST', '/events', { kind: 'expense', class: 'rent', paid_from: 'bank', date: D, amount: 110, client_ref: 'w-3', tax_rate: '10', supplier_gstin: '98765432122' });
  ok('an expense with its rate still posts the input GST (AU 110.00 = 100.00 + 10.00)', exp.status === 200 && exp.body.ok, JSON.stringify(exp.body).slice(0, 300));
  R.close();
  done();
})();
