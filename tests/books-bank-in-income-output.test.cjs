/**
 * books-bank-in-income-output.test.cjs — IN-new-4 (13 Dec 2026): money IN coded to an income class on India's books (four tax heads) posts its OUTPUT GST by head through POST /api/books/events (kind other_income),
 * real express + the in-memory ledger. Before: the door took one output_tax_minor and outputHeadOf refused every pack with several heads, so an India income line could not carry its tax.
 * The door works out NO tax: it posts the heads the engine's tax record gave (output_tax_heads_minor) and CHECKS them (supply from tax.supplyType over the shop's state and place_of_supply; heads sum to output_tax_minor).
 * HAND FIGURES (IN, 18% inclusive, INR): 1,180.00 intra = income 1,000.00 + CGST 90.00 + SGST 90.00; inter = income 1,000.00 + IGST 180.00 (shop state 27 Maharashtra).
 * 1,001.00: intra tax 152.70 = CGST 76.35 + SGST 76.35, income 848.30; inter IGST 152.69, income 848.31 (each head is rounded at its own rate: the engine's rule). AU 1,100.00 -> GST 100.00, unchanged.
 * Proves, both directions: the three IN postings above (Dr = Cr, bank figure to the paisa) · place of supply missing = the SHOP's state, tagged assumed and stored (the owner 13 Dec, reverses the 'asked, never assumed' rule; L1-INV-POS); a client's assumed:false is never trusted; a named junk place is refused · heads that do not sum, CGST/SGST with another state, IGST inside the state, unequal halves, a cess head,
 * no heads, an unregistered shop, an unknown state code, a shop number with no state: refused in words, nothing posted · heads sent to a one-head pack or to bank_sale: refused · a replay answers duplicate with the first entry · AU single head unchanged.
 * Run: node tests/books-bank-in-income-output.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * UNIT      lib/books-bank-tax.js ratedOutputTaxOf
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
const { rig, counter, SHOP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();

const IN_SHOP = { country: 'IN', currency_code: 'INR', gstn: '27AAKCS5678M1ZX', timezone: 'Asia/Kolkata', policy_flags: { gst_registration: 'regular' } };
const AU_SHOP = { country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } };

(async () => {
  console.log('\n══ POST /api/books/events — India money in carries its output tax by head (IN-new-4) ══\n');
  const R = await rig(IN_SHOP);
  if (!R) return;
  let { X, q } = R, T = X.T; /* let: the AU half below runs on its own rig, the readers follow */
  const D = '2026-10-05';
  const setup = require('../lib/country-setup');
  const asShop = (row) => { X.db.countryRow = row; setup.forget(SHOP); };
  const standIn = () => { /* the registration answer reads the shop row of the rig now running */
    setup.registrationOfShop = async () => setup.registrationOf({ number: X.db.countryRow.gstn, scheme: X.db.countryRow.policy_flags.gst_registration, tax_registration: null });
    setup.shopTaxNumber = async () => X.db.countryRow.gstn || '';
  };
  standIn();
  const entryOf = (ref) => T.entries.find((e) => e.source_ref === ref);
  const linesOf = (e) => T.lines.filter((l) => l.entry_id === e.entry_id).sort((a, b) => a.line_no - b.line_no).map((l) => [l.code, l.dr_minor, l.cr_minor]);
  const before = () => T.entries.length;
  const income = (extra) => Object.assign({ kind: 'other_income', class: 'sundry_income', date: D, tax_rate: 18, amount: 1000, narration: 'Bank statement: sundry receipt', into: 'bank', output_tax_minor: 18000, output_tax_heads_minor: { cgst: 9000, sgst: 9000 }, place_of_supply: '27' }, extra);
  const sums = (e) => { const ls = linesOf(e); return { dr: ls.reduce((a, l) => a + l[1], 0), cr: ls.reduce((a, l) => a + l[2], 0), crs: ls.filter((l) => l[2] > 0).map((l) => l[2]).sort((a, b) => b - a) }; };

  /* ── 1,180.00 inside the state: 1,000.00 + CGST 90.00 + SGST 90.00 ── */
  const intra = await q('POST', '/events', income({ client_ref: 'in-intra' }));
  ok('intra 1,000.00 net + CGST 90.00 + SGST 90.00 posts (200)', intra.status === 200 && intra.body.ok && !intra.body.duplicate, JSON.stringify(intra.body));
  const a = sums(entryOf('ev:other_income:in-intra') || { entry_id: -1 });
  eq('Dr bank 118000 = Cr 118000; credits 100000 (income) · 9000 (CGST) · 9000 (SGST)', [a.dr, a.cr, a.crs], [118000, 118000, [100000, 9000, 9000]]);
  const count = before();
  const again = await q('POST', '/events', income({ client_ref: 'in-intra' }));
  ok('a replay of the same client_ref answers duplicate:true with the first entry and posts nothing more', again.status === 200 && again.body.duplicate === true && again.body.entry_id === intra.body.entry_id && before() === count, JSON.stringify(again.body));

  /* ── across the state: IGST 180.00 ── */
  const inter = await q('POST', '/events', income({ client_ref: 'in-inter', place_of_supply: '29', output_tax_heads_minor: { igst: 18000 } }));
  ok('inter (buyer in 29) IGST 180.00 posts (200)', inter.status === 200 && inter.body.ok, JSON.stringify(inter.body));
  const b = sums(entryOf('ev:other_income:in-inter') || { entry_id: -1 });
  eq('Dr 118000 = Cr 118000; credits 100000 · 18000 (IGST)', [b.dr, b.cr, b.crs], [118000, 118000, [100000, 18000]]);

  /* ── the odd figure 1,001.00: the paisa differs by supply, each total is the engine's own ── */
  const oddIn = await q('POST', '/events', income({ client_ref: 'in-odd-intra', amount: 848.3, output_tax_minor: 15270, output_tax_heads_minor: { cgst: 7635, sgst: 7635 } }));
  ok('1,001.00 intra: income 848.30 + CGST 76.35 + SGST 76.35 posts', oddIn.status === 200 && oddIn.body.ok, JSON.stringify(oddIn.body));
  const c = sums(entryOf('ev:other_income:in-odd-intra') || { entry_id: -1 });
  eq('…Dr = Cr = 100100', [c.dr, c.cr], [100100, 100100]);
  const oddOut = await q('POST', '/events', income({ client_ref: 'in-odd-inter', amount: 848.31, output_tax_minor: 15269, output_tax_heads_minor: { igst: 15269 }, place_of_supply: '29' }));
  ok('1,001.00 inter: income 848.31 + IGST 152.69 posts', oddOut.status === 200 && oddOut.body.ok, JSON.stringify(oddOut.body));
  const d = sums(entryOf('ev:other_income:in-odd-inter') || { entry_id: -1 });
  eq('…Dr = Cr = 100100', [d.dr, d.cr], [100100, 100100]);

  /* ── refusals: in words, nothing posted ── */
  const refused = async (name, body, codes) => {
    const n = before(), r = await q('POST', '/events', body);
    ok(name + ' → ' + r.status, codes.indexOf(r.status) >= 0 && before() === n && !r.body.ok, JSON.stringify(r.body));
    return r;
  };
  const tagOf = (e) => { const row = T.changes.find((c) => c.table_name === 'journal_entry' && c.field === 'place_of_supply' && c.row_id === e.entry_id); return row ? JSON.parse(row.new) : null; };
  const noPlace = await q('POST', '/events', income({ client_ref: 'in-noplace', place_of_supply: undefined }));
  ok("no place of supply: the shop's state (27) is assumed, CGST + SGST post (200), the answer says assumed", noPlace.status === 200 && noPlace.body.ok && JSON.stringify(noPlace.body.place_of_supply) === JSON.stringify({ state: '27', source: 'shop', assumed: true }), JSON.stringify(noPlace.body));
  eq('…and the entry STORES it: assumed true', tagOf(entryOf('ev:other_income:in-noplace')), { v: 1, state: '27', source: 'shop', assumed: true });
  const lied = await q('POST', '/events', income({ client_ref: 'in-lied', place_of_supply: { state: '27', source: 'given', assumed: false } }));
  ok('a client object { state 27, assumed false } is read for its state only: the entry is a GIVEN place, assumed false', lied.status === 200 && tagOf(entryOf('ev:other_income:in-lied')).source === 'given' && tagOf(entryOf('ev:other_income:in-lied')).assumed === false, JSON.stringify(lied.body));
  const unsaid = await q('POST', '/events', income({ client_ref: 'in-noplace-lie', place_of_supply: { source: 'customer', assumed: false } }));
  ok('a place object with assumed:false and NO state changes nothing (only .state is read): still stored assumed true', unsaid.status === 200 && tagOf(entryOf('ev:other_income:in-noplace-lie')).assumed === true, JSON.stringify(unsaid.body));
  const renamed = await q('POST', '/events', income({ client_ref: 'in-noplace', place_of_supply: '27' }));
  ok('a bank line first assumed, then resent NAMING the same state (27): the same journal replays (duplicate), the answer is the STORED tag (shop, assumed true), one entry', renamed.status === 200 && renamed.body.duplicate === true && JSON.stringify(renamed.body.place_of_supply) === JSON.stringify({ state: '27', source: 'shop', assumed: true }) && T.entries.filter((e) => e.source_ref === 'ev:other_income:in-noplace').length === 1, JSON.stringify(renamed.body));
  const stray = await q('POST', '/events', income({ client_ref: 'in-stray', place_of_supply: undefined, assumed: false }));
  ok('a top-level assumed key is no field of the request contract: refused 422 (the closed body, S33), nothing posted', stray.status === 422 && !entryOf('ev:other_income:in-stray'), JSON.stringify(stray.body));
  await refused('IN-new-5: a bank income with tax and no rate is ASKED its rate, nothing is saved', income({ client_ref: 'in-no-rate', tax_rate: undefined }), [400]);
  await refused('IN-new-5: a rate that is no number, nothing, or over 100 is asked again', income({ client_ref: 'in-bad-rate', tax_rate: 'eighteen' }), [400]);
  await refused('IN-new-5: a rate that does not fit the heads (5% stated, 18% of the net posted) is refused, nothing posted', income({ client_ref: 'in-wrong-rate', tax_rate: 5 }), [400]);
  await refused('IN-new-5: a tax_rate WITHOUT heads or tax stays refused (never ignored)', { kind: 'other_income', class: 'sundry_income', date: D, amount: 1000, into: 'bank', tax_rate: 18, client_ref: 'in-rate-noheads' }, [400, 422]);
  await refused('IN-new-5: a tax_rate with output_tax_minor but NO heads stays refused', income({ client_ref: 'in-rate-notheads', output_tax_heads_minor: undefined }), [400, 422]);
  await refused('heads that do not add to output_tax_minor', income({ client_ref: 'in-sum', output_tax_heads_minor: { cgst: 9000, sgst: 8000 } }), [422]);
  await refused('an odd total with equal halves cannot sum (17999 vs 9000 + 9000)', income({ client_ref: 'in-odd', output_tax_minor: 17999 }), [422]);
  await refused('CGST + SGST sent for a sale in another state', income({ client_ref: 'in-wrong-inter', place_of_supply: '29' }), [422]);
  await refused('IGST sent for a sale inside the state', income({ client_ref: 'in-wrong-intra', output_tax_heads_minor: { igst: 18000 } }), [422]);
  await refused('unequal CGST and SGST (summing right)', income({ client_ref: 'in-unequal', output_tax_heads_minor: { cgst: 10000, sgst: 8000 } }), [422]);
  await refused('a cess head is not a head of a sale line', income({ client_ref: 'in-cess', output_tax_heads_minor: { cgst: 9000, sgst: 9000, cess: 100 }, output_tax_minor: 18100 }), [422]);
  await refused('output_tax_minor with no heads', income({ client_ref: 'in-noheads', output_tax_heads_minor: undefined }), [422]);
  await refused('a heads key alone, with no output_tax_minor', income({ client_ref: 'in-headsalone', output_tax_minor: undefined }), [422]);
  await refused('a head of zero', income({ client_ref: 'in-zero', output_tax_minor: 9000, output_tax_heads_minor: { cgst: 9000, sgst: 0 } }), [400, 422]);
  await refused('a place of supply that is not a state code', income({ client_ref: 'in-badstate', place_of_supply: '99' }), [422]);
  await refused('a place of supply typed as text', income({ client_ref: 'in-textstate', place_of_supply: 'Maharashtra' }), [422]);
  await refused('tax above the net', income({ client_ref: 'in-over', amount: 100 }), [422]);
  await refused('heads on a card settlement sale (bank_sale stays single head)', { kind: 'bank_sale', date: D, amount: 1000, into: 'bank', output_tax_minor: 18000, output_tax_heads_minor: { cgst: 9000, sgst: 9000 }, tax_rate: 18, client_ref: 'in-banksale' }, [400, 422]);
  asShop(Object.assign({}, IN_SHOP, { gstn: null, policy_flags: { gst_registration: 'unregistered' } }));
  await refused('an unregistered shop collects no tax: the tax figure is refused', income({ client_ref: 'in-unreg' }), [422]);
  asShop(Object.assign({}, IN_SHOP, { policy_flags: { gst_registration: 'composition' } }));
  await refused('a composition shop collects no tax: the tax figure is refused', income({ client_ref: 'in-comp' }), [422]);
  asShop(Object.assign({}, IN_SHOP, { gstn: 'ABC' }));
  await refused('a shop number that names no state: refused in words (never defaulted to inside the state)', income({ client_ref: 'in-nostate' }), [422]);
  asShop(IN_SHOP);

  /* ── AU single head: unchanged, and heads are refused there ── */
  /* the pack comes from the books setting's country, not the identities row: an AU shop is its own rig (as tests/books-manual-invoice-igst.test.cjs runAu) */
  R.close();
  const R2 = await rig(AU_SHOP);
  if (!R2) return;
  ({ X, q } = R2); T = X.T; standIn();
  const au = await q('POST', '/events', { kind: 'other_income', class: 'interest_received', date: D, amount: 1000, into: 'bank', output_tax_minor: 10000, client_ref: 'au-1', narration: 'Bank statement: fee income' });
  ok('AU 1,100.00 in: net 1,000.00 + GST 100.00 posts (200)', au.status === 200 && au.body.ok, JSON.stringify(au.body));
  const e = sums(entryOf('ev:other_income:au-1') || { entry_id: -1 });
  eq('…Dr = Cr = 110000, credits 100000 · 10000', [e.dr, e.cr, e.crs], [110000, 110000, [100000, 10000]]);
  await refused('heads sent to a one-head pack are refused, not ignored', { kind: 'other_income', class: 'interest_received', date: D, amount: 1000, into: 'bank', output_tax_minor: 10000, output_tax_heads_minor: { gst: 10000 }, client_ref: 'au-heads' }, [422]);

  R2.close();
  done();
})();
