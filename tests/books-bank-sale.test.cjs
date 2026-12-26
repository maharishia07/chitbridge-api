/**
 * books-bank-sale.test.cjs — W-56 (walk 3 Dec 2026, SIT run on sit-au): a card / EFTPOS settlement paid into the bank that was never recorded as sales is posted as SALES through the existing
 * bank-line door POST /api/books/events (kind bank_sale), real express + the in-memory ledger. The engine's proposal is the walk-in sales entry (walkin_day); before this kind no door could post it
 * (422 UNKNOWN_FIELD on modes / by_rate, and the Add sheet said "Not added from a bank line yet").
 * HAND FIGURES (AU, 10% GST inclusive, AUD): bank figure 550.00 = net 500.00 (amount) + tax 50.00 (output_tax_minor 5000): Dr 1500 Bank 550.00 · Cr 4000 Sales 500.00 · Cr 2200 GST collected 50.00;
 * a shop with no tax to collect posts Dr 1500 550.00 · Cr 4000 550.00.
 * Proves, both directions: the kind posts exactly those lines and a Sales voucher · a replay of the client_ref answers duplicate:true and posts nothing more · with tax_rate "0" and no figure it is all sales, with neither a registered shop is asked ·
 * every refusal in words with no entry (tax above net, zero, fraction, an unregistered / composition shop's tax, input_tax_minor on it) · the entry is the one the till's own rule makes (RULES.walkin_day).
 * Run: node tests/books-bank-sale.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-manual.js bank_sale · lib/books-bank-tax.js outputTaxOf
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const { rig, counter, SHOP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

const REGISTERED = { country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };

(async () => {
  console.log('\n══ POST /api/books/events — card takings as sales (W-56) ══\n');
  const R = await rig(REGISTERED);
  if (!R) return;
  const { X, q } = R, T = X.T;
  const D = '2026-10-05';
  const setup = require('../lib/country-setup');
  setup.registrationOfShop = async () => setup.registrationOf({ number: X.db.countryRow.gstn, scheme: X.db.countryRow.policy_flags.gst_registration, tax_registration: null });
  const asShop = (row) => { X.db.countryRow = row; setup.forget(SHOP); };
  const entryOf = (ref) => T.entries.find((e) => e.source_ref === ref);
  const linesOf = (e) => T.lines.filter((l) => l.entry_id === e.entry_id).sort((a, b) => a.line_no - b.line_no).map((l) => [l.code, l.dr_minor, l.cr_minor]);
  const sale = (extra) => Object.assign({ kind: 'bank_sale', date: D, amount: 500, narration: 'Bank statement: EFTPOS SETTLEMENT 02DEC', into: 'bank', output_tax_minor: 5000, tax_rate: 10 }, extra);
  const before = () => T.entries.length;

  /* ── the walk figure: 550.00 in the bank = 500.00 sales + 50.00 GST ── */
  const first = await q('POST', '/events', sale({ client_ref: 'bs-1' }));
  ok('bank_sale net 500.00 + output_tax_minor 5000 posts (200)', first.status === 200 && first.body.ok && first.body.kind === 'bank_sale' && !first.body.duplicate, JSON.stringify(first.body));
  const entry = entryOf('ev:bank_sale:bs-1');
  ok('the entry exists under the bank-line source ref', !!entry, JSON.stringify(T.entries.map((e) => e.source_ref)));
  eq('Dr 1500 Bank 550.00 · Cr 4000 Sales 500.00 · Cr 2200 GST collected 50.00 (the bank figure, to the cent)', linesOf(entry), [['1500', 55000, 0], ['4000', 0, 50000], ['2200', 0, 5000]]);
  ok('it is the till\'s own walk-in sales entry, a Sales voucher (not a journal)', entry.event_type === 'walkin_day', JSON.stringify(entry));
  const E = require('../lib/books-engines');
  const salesSeries = (require('../lib/books').packOf ? E.packs().VOUCHER_SERIES.Sales : null);
  ok('the entry number is in the SALES series the till walk-in entry takes, not MJ (' + entry.entry_no + ')', !!salesSeries && String(entry.entry_no).split('/')[0] === salesSeries && !/^MJ[/]/.test(entry.entry_no), JSON.stringify(entry));
  const journal = await q('POST', '/events', { kind: 'other_income', class: 'interest_received', into: 'bank', date: D, amount: 20, narration: 'Interest', client_ref: 'bs-mj' });
  ok('a typed entry of the owner (other income) still takes MJ', journal.status === 200 && /^MJ[/]/.test((entryOf('ev:other_income:bs-mj') || {}).entry_no || ''), JSON.stringify(journal.body));
  const ls = linesOf(entry);
  eq('Dr = Cr', ls.reduce((t, l) => t + l[1], 0), ls.reduce((t, l) => t + l[2], 0));

  /* ── a replay posts nothing more ── */
  const count = before();
  const again = await q('POST', '/events', sale({ client_ref: 'bs-1' }));
  ok('the same client_ref answers duplicate:true with the first entry', again.status === 200 && again.body.duplicate === true && again.body.entry_id === first.body.entry_id, JSON.stringify(again.body));
  eq('…and posted nothing more', before(), count);

  /* ── no tax key: a REGISTERED shop is asked (FIN-208: never a silent sale without GST); it says "none" with tax_rate "0" ── */
  const unsaidTax = before(), silent = await q('POST', '/events', sale({ client_ref: 'bs-silent', amount: 550, output_tax_minor: undefined, tax_rate: undefined }));
  ok('a registered shop with no output_tax_minor is asked, nothing posted', silent.status === 400 && before() === unsaidTax && /or say there is none/.test(JSON.stringify(silent.body)), JSON.stringify(silent.body));
  const flat = await q('POST', '/events', sale({ client_ref: 'bs-flat', amount: 550, output_tax_minor: undefined, tax_rate: '0' }));
  ok('with tax_rate "0" and no tax figure ("there is none") it posts (200)', flat.status === 200 && flat.body.ok, JSON.stringify(flat.body));
  eq('…Dr 1500 550.00 · Cr 4000 550.00, no tax line', linesOf(entryOf('ev:bank_sale:bs-flat')), [['1500', 55000, 0], ['4000', 0, 55000]]);

  /* ── refusals: in words, nothing posted ── */
  const refused = async (name, body, codes) => {
    const n = before(), r = await q('POST', '/events', body);
    ok(name + ' → ' + r.status, codes.indexOf(r.status) >= 0 && before() === n && !r.body.ok, JSON.stringify(r.body));
    return r;
  };
  for (const [name, value] of [['zero', 0], ['negative', -200], ['a fraction', 1.5], ['text', '200'], ['null', null], ['true', true]])
    await refused('output_tax_minor ' + name + ' is refused', sale({ client_ref: 'bs-bad-' + name, output_tax_minor: value }), [400, 422]);
  const over = await refused('tax above the net (60000 on 500.00) is refused', sale({ client_ref: 'bs-over', output_tax_minor: 60000 }), [422]);
  ok('…in words, naming nothing posted', /Nothing was posted/.test(JSON.stringify(over.body)), JSON.stringify(over.body));
  await refused('input_tax_minor on a sale is refused', sale({ client_ref: 'bs-in', output_tax_minor: undefined, input_tax_minor: 200 }), [422]);
  asShop(Object.assign({}, REGISTERED, { gstn: null, policy_flags: { gst_registration: 'unregistered' } }));
  await refused('an unregistered shop collects no tax: the tax figure is refused', sale({ client_ref: 'bs-unreg' }), [422]);
  const noTax = await q('POST', '/events', sale({ client_ref: 'bs-unreg-flat', amount: 550, output_tax_minor: undefined, tax_rate: undefined }));
  ok('…but the same takings with no tax figure post as all sales', noTax.status === 200 && noTax.body.ok, JSON.stringify(noTax.body));
  asShop(Object.assign({}, REGISTERED, { policy_flags: { gst_registration: 'composition' } }));
  await refused('a composition shop collects no tax: the tax figure is refused', sale({ client_ref: 'bs-comp' }), [422]);
  asShop(REGISTERED);
  await refused('an unknown key is still refused (no modes, by_rate or currency)', sale({ client_ref: 'bs-modes', modes: { bank: 550 }, by_rate: [] }), [400, 422]);

  R.close();
  done();
})();
