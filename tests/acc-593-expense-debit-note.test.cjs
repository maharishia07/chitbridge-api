/**
 * acc-593-expense-debit-note.test.cjs — ACC-593 part 2: a typed expense claims tax only when the shop said it is registered, and a debit note takes back what was claimed on its bill.
 *
 * A shop that never said claimed the tax of a typed expense bill, and a debit note took back tax by today's registration, whatever the bill itself had claimed.
 * Hand-worked (AU GST inside): a bill 110.00 = 100.00 + 10.00; a part note 33.00 = 30.00 + 3.00.
 * Expense with tax, nobody said → the registration question, nothing posted, and the preview says the same · a bill at 0, or no bill → posts · not registered → no tax claimed.
 * Note on a bill that claimed → 3.00 comes back off the claim, whatever the shop says today · note on a bill that claimed nothing → nothing comes off the claim, even if registered now.
 * Run: node tests/acc-593-expense-debit-note.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-manual-bill-tax.js
 */
'use strict';
const { rig, counter, SUPP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();
const AU = (flags) => ({ country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: flags });

/* India, not registered, a note whose price is without tax and no supplier number: asked in words its form can act on (it has no "price includes tax" choice) */
async function india(setup) {
  const R = await rig({ country: 'IN', currency_code: 'INR', gstn: null, timezone: 'Asia/Kolkata', policy_flags: { gst_registration: 'unregistered' } });
  setup.registrationOfShop = async () => 'unregistered';
  await R.X.B.postEntry(R.X.db, R.SHOP, { type: 'purchase_bill', ref: 'IN-1', date: '2026-10-02', currency: 'INR', party: SUPP, by_rate: [{ rate: 0, taxable: 1180, cgst: 0, sgst: 0, igst: 0 }], paid: {} });
  const was = R.X.T.entries.length;
  const note = { kind: 'debit_note', supplier: SUPP, against_ref: 'IN-1', reason: 'other', date: '2026-10-05', lines: [{ name: 'Back', qty: 1, unit_price: 100, gst_rate: 18 }], client_ref: 'DN-IN' };
  const asked = await R.q('POST', '/events', note);
  eq('India, a note without a supplier number: asked, nothing posted', [asked.status, R.X.T.entries.length - was], [400, 0]);
  ok('…in words the note form can act on', /supplier number box/.test(String(asked.body.error)) && /set the rate to 0/.test(String(asked.body.error)) && !/enter the price/i.test(String(asked.body.error)), asked.body.error);
  const whole = await R.q('POST', '/events', Object.assign({}, note, { lines: [{ name: 'Back', qty: 1, unit_price: 118, gst_rate: 0 }], client_ref: 'DN-IN-0' }));
  eq('…and the second way posts', [whole.status, R.X.T.entries.length - was], [200, 1]);
  R.close();
}

(async () => {
  console.log('\n══ ACC-593: the typed expense and the debit note, by what the shop said about registration ══\n');
  const R = await rig(AU({ gst_registration: 'regular' }));
  if (!R) return done();
  const { X, q } = R, T = X.T, setup = require('../lib/country-setup');
  setup.registrationOfShop = async () => {
    const said = X.db.countryRow.policy_flags.gst_registration; /* an ABN alone is no registration: "registered" is what the owner said */
    return setup.registrationOf({ country: 'AU', number: X.db.countryRow.gstn, scheme: said, tax_registration: said && said !== 'unregistered' ? { registered: true } : null });
  };
  const shop = (flags) => { X.db.countryRow = AU(flags); };
  const roleOf = (code) => (T.accounts.find((a) => a.code === code) || {}).role;
  const dr = (role) => T.lines.filter((l) => roleOf(l.code) === role).reduce((total, l) => total + Number(l.dr_minor) - Number(l.cr_minor), 0);
  const bill = (price, rate) => ({ supplier_gstin: '98765432122', my_gstin: '12345679016', price_includes_tax: true, lines: [{ name: 'Goods', qty: 1, unit_price: price, gst_rate: rate }] });
  const send = async (path, body) => {
    const rent = () => T.lines.filter((l) => l.code === '6010').reduce((total, l) => total + Number(l.dr_minor) - Number(l.cr_minor), 0); /* the AU chart's Rent */
    const was = { gst: dr('gst_paid'), entries: T.entries.length, cost: rent() };
    const r = await q('POST', path, body);
    return { status: r.status, code: r.body.code || null, body: r.body, gst: dr('gst_paid') - was.gst, entries: T.entries.length - was.entries, cost: rent() - was.cost };
  };
  const expense = (ref, extra) => Object.assign({ kind: 'expense', class: 'rent', supplier: SUPP, date: '2026-10-02', amount: 110, bill: bill(110, 10), client_ref: ref }, extra);
  const note = (ref, against) => ({ kind: 'debit_note', supplier: SUPP, against_ref: against, reason: 'other', date: '2026-10-05', supplier_gstin: '98765432122', my_gstin: '12345679016', price_includes_tax: true, lines: [{ name: 'Back', qty: 1, unit_price: 33, gst_rate: 10 }], client_ref: ref });

  const claimed = await send('/events', expense('B-REG'));
  eq('registered: the bill claims 10.00, cost 100.00', [claimed.status, claimed.gst, claimed.cost], [200, 1000, 10000]);

  shop({});
  const unsaid = await send('/events', expense('B-UNSAID'));
  eq('nobody said, an expense with tax: asked, nothing posted', [unsaid.status, unsaid.code, unsaid.entries, unsaid.gst], [409, 'TAX_REGISTRATION_UNKNOWN', 0, 0]);
  const seen = await send('/preview', expense('B-UNSAID-P'));
  ok('…and the preview says the same question', /registered for GST\?/.test(JSON.stringify(seen.body)) && seen.entries === 0, JSON.stringify(seen.body).slice(0, 300));
  const nil = await send('/events', expense('B-NIL', { bill: bill(110, 0) }));
  eq('nobody said, a bill at 0: posts', [nil.status, nil.gst], [200, 0]);
  const bare = await send('/events', { kind: 'expense', class: 'rent', paid_from: 'bank', date: '2026-10-02', amount: 110, client_ref: 'B-BARE' });
  eq('nobody said, no bill: posts', [bare.status, bare.gst], [200, 0]);

  const back = await send('/events', note('DN-1', 'B-REG'));
  eq('nobody said today, the bill claimed: the note takes 3.00 back', [back.status, back.gst], [200, -300]);
  shop({ gst_registration: 'unregistered' });
  const still = await send('/events', note('DN-2', 'B-REG'));
  eq('not registered today, the bill claimed: the note takes 3.00 back', [still.status, still.gst], [200, -300]);

  const none = await send('/events', expense('B-NONE'));
  eq('not registered: the bill claims nothing, cost 110.00', [none.status, none.gst, none.cost], [200, 0, 11000]);
  const flat = await send('/events', note('DN-3', 'B-NONE'));
  eq('note on a bill that claimed nothing: nothing comes off the claim', [flat.status, flat.gst], [200, 0]);
  shop({ gst_registration: 'regular' });
  const later = await send('/events', note('DN-4', 'B-NONE'));
  eq('registered now, the bill claimed nothing: nothing comes off the claim', [later.status, later.gst], [200, 0]);
  R.close();
  await india(setup);
  done();
})().catch((e) => { ok('the run finished', false, String((e && e.stack) || e).slice(0, 900)); done(); });
