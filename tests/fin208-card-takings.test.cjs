// @guard
'use strict';
/**
 * tests/fin208-card-takings.test.cjs — FIN-208: card takings on a bank line are never a silent sale without GST. By hand, Australia, 550.00 paid into the bank:
 * registered and told → sales 500.00, GST 50.00; registered and not told → asked, nothing posted; registered and "none" (tax_rate "0") → sales 550.00; the batch door asks in the same case with the same words; not registered → sales 550.00, no GST;
 * nobody said the registration → the one registration question, nothing posted, with a tax figure or without one.
 * Run: node tests/fin208-card-takings.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-bank-tax.js
 */
const { rig, counter } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

(async () => {
  console.log('\n══ FIN-208: card takings, by what the shop said about registration ══\n');
  const AU = (flags) => ({ country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: flags });
  const R = await rig(AU({ gst_registration: 'regular' }));
  if (!R) return done();
  const { X, q } = R, T = X.T, setup = require('../lib/country-setup');
  setup.registrationOfShop = async () => {
    const said = X.db.countryRow.policy_flags.gst_registration;
    return setup.registrationOf({ country: 'AU', number: X.db.countryRow.gstn, scheme: said, tax_registration: said && said !== 'unregistered' ? { registered: true } : null });
  };
  const shop = (flags) => { X.db.countryRow = AU(flags); };
  const credit = (code) => T.lines.filter((l) => l.code === code).reduce((total, l) => total + Number(l.cr_minor) - Number(l.dr_minor), 0);
  const send = async (ref, extra) => {
    const was = { sales: credit('4000'), gst: credit('2200'), entries: T.entries.length };
    const r = await q('POST', '/events', Object.assign({ kind: 'bank_sale', amount: 550, into: 'bank', date: '2026-10-02', client_ref: ref }, extra));
    return { status: r.status, code: r.body.code || null, words: String(r.body.error || ''), entries: T.entries.length - was.entries, sales: credit('4000') - was.sales, gst: credit('2200') - was.gst };
  };
  const figures = (r) => [r.status, r.entries, r.sales, r.gst];

  eq('registered and told: sales 500.00 + GST 50.00', figures(await send('C-1', { amount: 500, output_tax_minor: 5000, tax_rate: '10' })), [200, 1, 50000, 5000]);
  const silent = await send('C-2', {});
  eq('registered and not told: nothing posted', figures(silent), [400, 0, 0, 0]);
  ok('…and asked for the GST or "none"', /Say the GST inside these card takings, or say there is none/.test(silent.words), silent.words);
  eq('registered, "there is none": sales 550.00', figures(await send('C-3', { tax_rate: '0' })), [200, 1, 55000, 0]);
  eq('a tax figure of 0 is not a word for "none": refused', figures(await send('C-3b', { output_tax_minor: 0 })).slice(1), [0, 0, 0]);

  /* the batch door: the same cases, the same words as the single door */
  const line = (ref, extra) => Object.assign({ kind: 'bank_sale', amount: 550, into: 'bank', date: '2026-10-02', client_ref: ref }, extra);
  const batch = async (events) => (await q('POST', '/events/batch', { events })).body.results || [];
  const both = await batch([line('B-1', {}), line('B-2', { tax_rate: '0' })]);
  eq('batch: nothing said is refused, "none" posts', both.map((one) => [one.ok, one.code || null]), [[false, silent.code], [true, null]]);
  eq('…in the single door\'s words', String((both[0] || {}).detail || ''), silent.words);

  shop({ gst_registration: 'unregistered' });
  eq('not registered: sales 550.00, no GST', figures(await send('C-4', {})), [200, 1, 55000, 0]);

  shop({});
  for (const [why, ref, extra] of [['no tax figure', 'C-5', {}], ['"none"', 'C-6', { tax_rate: '0' }]]) {
    const asked = await send(ref, extra);
    eq('nobody said, ' + why + ': the registration question, nothing posted', [asked.code, asked.entries, asked.sales], ['TAX_REGISTRATION_UNKNOWN', 0, 0]);
  }
  R.close();
  done();
})().catch((e) => { ok('the run finished', false, String((e && e.stack) || e).slice(0, 900)); done(); });
