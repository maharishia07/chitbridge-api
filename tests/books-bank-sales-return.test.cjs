/**
 * books-bank-sales-return.test.cjs — a REFUND PAID TO A CUSTOMER from an outgoing bank line posts as a SALES RETURN (the owner, 4 Dec 2026; design docs/16-finance/DESIGN-BANK-REFUND-TO-CUSTOMER-2026-12-04.md),
 * through the existing bank-line door POST /api/books/events (kind bank_sales_return) and the engine's existing `return` event with refund bank. Before this the run posted it as sundry expense 6190 with input tax claimed.
 * HAND FIGURES (one refund per country, the circle-4-country run's own row C1; gross = what left the bank):
 *   AU  550.00 at 10% GST  = 500.00 + 50.00   → Dr 4090 Sales returns 500.00 · Dr 2200 GST collected 50.00 · Cr 1500 Bank 550.00
 *   AE  525.00 at 5% VAT   = 500.00 + 25.00   → Dr 4090 500.00 · Dr output VAT 25.00 · Cr 1500 525.00
 *   NZ  575.00 at 15% GST  = 500.00 + 75.00   → Dr 4090 500.00 · Dr GST 75.00 · Cr bank 575.00
 *   IN  590.00 at 18% GST  = 500.00 + CGST 45.00 + SGST 45.00 (a customer with no number: the shop's own state) or IGST 90.00 (a customer in another state)
 * Proves, both directions, in all four countries: the entry is exactly those lines (sales fall AND the tax collected falls; the bank pays the gross) and is a Sales voucher · with no rate the whole figure is a sales return with no tax line ·
 * a replay of the client_ref posts nothing more · every refusal is in words and posts nothing (no customer, a supplier, a stranger, a rate the pack lacks, a rate from a shop that collects no tax, an amount that is not whole).
 * 13 Dec 2026 (the owner): a refund names its sale in EVERY country: with no against_ref it is refused 422 REFUND_NEEDS_SALE (events and preview), nothing posted; named, it posts and the cap holds. The AU/AE/NZ cases below name a paid sale (the books' own read, answered here).
 * Run: node tests/books-bank-sales-return.test.cjs   (BOOKS_ENGINES_SRC=<chitbridge-engines/src>)
 * CARD      16-finance/README
 * UNIT      lib/books-bank-return.js · lib/books-manual.js bank_sales_return · lib/books-refund-cap.js · lib/books-event-guard.js
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 */
// @guard
'use strict';
require('../lib/country-setup-missing').requireAnswers = async () => null; /* W-28: these in-memory shops are not about the switch-on rule */
const { rig, counter, SHOP, CUST, SUPP } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();
require('../lib/books-refund-cap').creditedOnSales = async () => ({}); /* CREDITNOTE-1223: the refund door also asks "has this sale a keyed credit note" (REFUND_SALE_CREDITED); these in-memory shops have none and their fake handle cannot answer that SQL (the real one: tests/au-keyed-credit-note.realstack.cjs CN-3) */

const SHOPS = {
  AU: { country: 'AU', currency_code: 'AUD', gstn: '12345679016', timezone: 'Australia/Sydney', policy_flags: { gst_registration: 'regular' } },
  AE: { country: 'AE', currency_code: 'AED', gstn: '100234567800003', timezone: 'Asia/Dubai', policy_flags: { gst_registration: 'regular' } },
  NZ: { country: 'NZ', currency_code: 'NZD', gstn: '49091850', timezone: 'Pacific/Auckland', policy_flags: { gst_registration: 'regular' } },
  IN: { country: 'IN', currency_code: 'INR', gstn: '33AAAAA0000A1Z9', timezone: 'Asia/Kolkata', policy_flags: { gst_registration: 'regular' } } /* a GSTIN whose last character checks out (the harness's own does not) */
};
const D = '2026-10-05';

async function country(code, want) {
  console.log('\n══ ' + code + ' — a refund to a customer is a sales return ══\n');
  const R = await rig(SHOPS[code]);
  if (!R) return;
  const { X, q } = R, T = X.T;
  const setup = require('../lib/country-setup');
  let REG = 'regular';
  setup.registrationOfShop = async () => REG;
  setup.shopTaxNumber = async () => (SHOPS[code] || { gstn: '33AAAAA0000A1Z5' }).gstn; /* the in-memory shop holds its number on the identities row only */
  X.T.parties.push({ owner: SHOP, party_id: CUST, party_no: 'P-00001', name: 'Priya Retail', customer: true, credit_days: 0 });
  const pack = require('../lib/country').packFor(code);
  const codeOf = () => '4090'; /* the sales-returns ledger of every pack (role sales_returns) */
  const entryOf = (ref) => T.entries.find((e) => e.source_ref === ref);
  const linesOf = (e) => T.lines.filter((l) => l.entry_id === e.entry_id).sort((a, b) => a.line_no - b.line_no).map((l) => [l.code, l.dr_minor, l.cr_minor]);
  /* each refund names its OWN paid sale (a stand-in sale per client_ref, so the cap of one never limits another); {against_ref: undefined} names none */
  const saleOfRef = {};
  const freshSale = (ref) => (saleOfRef[ref] = saleOfRef[ref] || '0a1b2c3d-0000-4000-8000-' + String(100000000000 + Object.keys(saleOfRef).length));
  const body = (ref, extra) => Object.assign({ kind: 'bank_sales_return', date: D, amount: want.gross / 100, narration: 'REFUND TO CUSTOMER INV 2003', party_id: CUST, tax_rate: want.rate, client_ref: ref, against_ref: freshSale(ref) }, extra);
  const send = (ref, extra) => q('POST', '/events', body(ref, extra));
  const needsSale = async (name, extra) => {
    const n = before(), ref = (extra && extra.client_ref) || code + '-nosale', r = await send(ref, Object.assign({ client_ref: ref, against_ref: undefined }, extra)), text = JSON.stringify(r.body);
    ok(name + ' → 422 REFUND_NEEDS_SALE, nothing posted', r.status === 422 && text.indexOf('REFUND_NEEDS_SALE') >= 0 && before() === n && !entryOf('ev:bank_sales_return:' + ref), text);
    ok('…in words that say what to do', /Choose the sale this refund is for, or credit the customer's account with a credit note\./.test(text) && /Nothing was posted\./.test(text), text);
    return r;
  };
  const before = () => T.entries.length;
  const refused = async (name, body) => {
    const n = before(), r = await send(body.client_ref, body);
    ok(name + ' → ' + r.status + ', nothing posted', r.status >= 400 && before() === n && !r.body.ok && !entryOf('ev:bank_sales_return:' + body.client_ref), JSON.stringify(r.body));
    return r;
  };

  const capCase = async (cc, what, ref, heldNow, half, keyed) => {
    const Store = require('../lib/books-store'), bad = require('../lib/books-bad-debt');
    const was = Store.inputTaxOfChits, wasSale = bad.saleOfParty;
    Store.inputTaxOfChits = async (db, e, ids, roles, from, to, by) => (keyed ? (by === 'entry' && ids[0] === ref ? { [ref]: heldNow } : {}) : { [ref]: heldNow });
    bad.saleOfParty = async (handle, entity, party, typed) => ({ ref: typed, entry_id: keyed ? typed : null, open: 0 });
    const name = (n) => cc + '-cap-' + ref.slice(-3) + '-' + n;
    const countNow = before(), noRef = await send(undefined, { against_ref: ref, amount: half / 100, tax_rate: undefined });
    ok('a refund naming a sale with no client_ref is asked for in words (400), nothing posted', noRef.status === 400 && before() === countNow && /client_ref|reference/i.test(JSON.stringify(noRef.body)), JSON.stringify(noRef.body));
    const one = await send(name(1), { against_ref: ref, amount: half / 100, tax_rate: undefined });
    ok(what + ': the first half is refunded (' + half + ')', one.status === 200 && one.body.ok, JSON.stringify(one.body));
    const other = '0a1b2c3d-0000-4000-8000-0000000000ff', owing = '0a1b2c3d-0000-4000-8000-0000000000fe';
    const baseRead = Store.inputTaxOfChits;
    Store.inputTaxOfChits = async (...args) => Object.assign(await baseRead(...args), args[2].map(String).indexOf(other) >= 0 ? { [other]: { debtors: 1000 } } : {}); /* the untouched sale's own debtor line (the picker reads the sale's gross, not the row's face) */
    const pickerItems = keyed ? [ref.toUpperCase(), ref].map((one) => ({ ref: one, against_ref: one, entry_id: ref })) : [];
    const asked = (rows) => require('../db').withEntity(SHOP, (handle) => require('../lib/books-party-bills').addRefundable(handle, SHOP, rows, { x: { entity: SHOP, s: { country: cc }, cur: 'INR' }, items: pickerItems })); /* the picker's list: ?refundable=1 */
    const rows1 = [{ ref: ref.toUpperCase(), owed_minor: 0, amount_minor: heldNow.debtors }, { ref: other, owed_minor: 0, amount_minor: 1000 }, { ref: owing, owed_minor: 500, amount_minor: 500 }];
    await asked(rows1);
    eq('the picker: the sale half refunded shows what is left (the row ref in capitals finds the same sale), an untouched sale its face, a sale that still owes null', rows1.map((r) => r.refundable_minor), [heldNow.debtors - half, 1000, null]);
    const two = await send(name(2), { against_ref: ref, amount: half / 100, tax_rate: undefined });
    ok('…the second half is refunded too', two.status === 200 && two.body.ok, JSON.stringify(two.body));
    const replay = await send(name(2), { against_ref: ref, amount: half / 100, tax_rate: undefined });
    ok('…a replay of the second half answers duplicate (never read as one more refund)', replay.status === 200 && replay.body.duplicate === true, JSON.stringify(replay.body));
    const rows2 = [{ ref: ref, owed_minor: 0, amount_minor: heldNow.debtors }];
    await asked(rows2);
    eq('...fully refunded: the picker shows 0', rows2[0].refundable_minor, 0);
    const third = await refused('…one more cent-unit is refused: nothing left to refund', { client_ref: name(3), against_ref: ref, amount: 0.01, tax_rate: undefined });
    ok('…422 with the code in the problem body', third.status === 422 && (third.body.code === 'REFUND_ABOVE_SALE' || (third.body.error && third.body.error.code === 'REFUND_ABOVE_SALE')), JSON.stringify(third.body));
    ok('…in words with the code, naming the limit and 0.00 left', JSON.stringify(third.body).indexOf('REFUND_ABOVE_SALE') >= 0 && /This refund is more than is left to refund on .+ \(.*0\.00 left\)\. Nothing was posted\./.test(JSON.stringify(third.body)), JSON.stringify(third.body));
    const first = entryOf('ev:bank_sales_return:' + name(1));
    T.entries.push({ entry_id: 'rev-' + name(1), entity_id: first.entity_id, reverses_entry_id: first.entry_id, source_ref: null, event_type: 'reversal', lines: [] }); /* the first refund is reversed: its amount can be refunded again */
    const again = await send(name(4), { against_ref: ref, amount: half / 100, tax_rate: undefined });
    ok('…a reversed refund frees its amount: refunding it again posts', again.status === 200 && again.body.ok, JSON.stringify(again.body));
    await refused('…and past that it is refused again', { client_ref: name(5), against_ref: ref, amount: 0.01, tax_rate: undefined });
    const readBack = await require('../db').withEntity(SHOP, (handle) => require('../lib/books-refund-cap').refundedOnSale(handle, SHOP, ref)); /* the ONE reader of "already refunded against sale X" (the web's later figure) */
    eq('…the one reader says two halves are refunded (the reversed one counts nothing)', readBack, 2 * half);
    Store.inputTaxOfChits = was; bad.saleOfParty = wasSale;
  };
  /* Athi 13 Dec: a return takes the ORIGINAL sale's tax kind: an in-state sale (CGST + SGST) refunded after the customer's number names another state still splits CGST + SGST */
  const sameKindCase = async () => {
    const Store = require('../lib/books-store'), bad = require('../lib/books-bad-debt'), was = Store.inputTaxOfChits, wasSale = bad.saleOfParty;
    const REF = '0a1b2c3d-0000-4000-8000-000000000005';
    Store.inputTaxOfChits = async () => ({ [REF]: { output_cgst: -4500, output_sgst: -4500, debtors: 59000 } });
    bad.saleOfParty = async (handle, entity, party, typed) => ({ ref: typed, entry_id: null, open: 0 });
    const customer = T.parties.find((p) => p.party_id === CUST), keep = customer.gstin;
    customer.gstin = '27AAAAA0000A1Z5'; /* another state than the shop's 33 */
    const r = await send('IN-samekind', { against_ref: REF, tax_rate: undefined });
    customer.gstin = keep;
    ok('an in-state sale refunded for a customer whose number now names another state posts', r.status === 200 && r.body.ok, JSON.stringify(r.body));
    eq('…as CGST 45.00 + SGST 45.00 (the sale\'s own kind), never IGST', linesOf(entryOf('ev:bank_sales_return:IN-samekind')).filter((l) => l[1] > 0).map((l) => l[1]).sort((a, b) => a - b), [4500, 4500, 50000]);
    Store.inputTaxOfChits = was; bad.saleOfParty = wasSale;
  };

  /* the refund picker's rows (?refundable=1) carry the ORIGINAL sale's tax facts: kind · supply · gross_minor · day, read by the one reader the door posts by. Each case stands one sale in the books (held = its debtor + tax lines, invoice = its chit's lines, day = its posting day) */
  const pickerFacts = async (sales, refunded) => {
    const Store = require('../lib/books-store'), saleRead = require('../lib/books-sale-read'), cap = require('../lib/books-refund-cap');
    const was = [Store.inputTaxOfChits, saleRead.entryDaysOf, saleRead.invoicesOfChits, cap.refundedOnSales];
    const idOf = (n) => '0a1b2c3d-0000-4000-8000-0000000007' + String(n).padStart(2, '0'), entryOf2 = (n) => '0a1b2c3d-0000-4000-8000-00000000e7' + String(n).padStart(2, '0');
    Store.inputTaxOfChits = async (db, e, ids, roles, from, to, by) => { const out = {}; sales.forEach((one, n) => { if (by !== 'entry' && ids.map(String).indexOf(idOf(n)) >= 0 && one.held) out[idOf(n)] = one.held; }); return out; };
    saleRead.entryDaysOf = async (db, e, ids) => { const out = {}; sales.forEach((one, n) => { if (ids.map(String).indexOf(entryOf2(n)) >= 0) out[entryOf2(n)] = one.day; }); return out; };
    saleRead.invoicesOfChits = async (db, e, ids) => { const out = {}; sales.forEach((one, n) => { if (one.invoice && ids.map(String).indexOf(idOf(n)) >= 0) out[idOf(n)] = one.invoice; }); return out; };
    cap.refundedOnSales = async () => { const out = {}; Object.keys(refunded || {}).forEach((n) => { out[idOf(n)] = refunded[n]; }); return out; };
    const rows = sales.map((one, n) => ({ ref: idOf(n), owed_minor: one.owed || 0, amount_minor: one.face || 0 }));
    const items = sales.map((one, n) => ({ ref: idOf(n), against_ref: idOf(n), entry_id: entryOf2(n) }));
    await require('../db').withEntity(SHOP, (handle) => require('../lib/books-party-bills').addRefundable(handle, SHOP, rows, { x: { entity: SHOP, s: { country: code }, cur: SHOPS[code].currency_code }, items }));
    Store.inputTaxOfChits = was[0]; saleRead.entryDaysOf = was[1]; saleRead.invoicesOfChits = was[2]; cap.refundedOnSales = was[3];
    return rows;
  };
  const factsOf = (row) => ({ kind: row.kind, supply: row.supply, gross_minor: row.gross_minor, day: row.day });

  if (code === 'IN') {
    /* India (several tax heads): a taxed return is given back only against the sale it came from, whose own heads are copied (CGST + SGST or IGST). The in-memory ledger holds no posted sale here, so this run proves the refusals and the untaxed path; the split against a real sale is the SIT run's (circle4c C1). */
    await needsSale('a taxed refund that names no sale is refused in India (the credit note cites the original invoice)');
    await needsSale('...and so is one with no rate (every country names its sale)', { client_ref: 'IN-nosale-flat', tax_rate: undefined });
    await refused('a sale that is not in the books is refused', { client_ref: 'IN-noref', against_ref: '88888888-8888-4888-8888-888888888888' });
    await refused('a supplier is refused', { client_ref: 'IN-supp', party_id: SUPP });
    /* against a posted sale (the books' own read, answered here as the books answer it): its heads and rate are copied, its payment is checked, its gross caps the refund */
    const SALE = '0a1b2c3d-0000-4000-8000-000000000001', Store = require('../lib/books-store'), bad = require('../lib/books-bad-debt');
    const realRead = Store.inputTaxOfChits, realSale = bad.saleOfParty, saleRead = require('../lib/books-sale-read'), realDays = saleRead.entryDaysOf;
    let held = {}, owing = 0;
    const SALE2 = '0a1b2c3d-0000-4000-8000-000000000002', CHIT3 = '0a1b2c3d-0000-4000-8000-000000000003', CHIT4 = '0a1b2c3d-0000-4000-8000-000000000004'; /* one sale per case: the cap is per sale */
    Store.inputTaxOfChits = async () => ({ [SALE]: held, [SALE2]: held, [CHIT3]: held, [CHIT4]: held });
    const ENTRY = '0a1b2c3d-0000-4000-8000-0000000000e1', ENTRY_B = '0a1b2c3d-0000-4000-8000-0000000000e3', ENTRY_C = '0a1b2c3d-0000-4000-8000-0000000000e4', ENTRY_D = '0a1b2c3d-0000-4000-8000-0000000000e5'; /* keyed sale invoices' entry ids (they have no chit): one per case */
    const ENTRIES = [ENTRY, ENTRY_B, ENTRY_C, ENTRY_D];
    let dayOf = null; /* the sale's posting day, when the sale is a keyed entry */
    bad.saleOfParty = async (handle, entity, party, ref) => ({ ref, entry_id: ENTRIES.indexOf(ref) >= 0 ? ref : null, open: owing }); /* the books' own naming of the sale among THIS customer's rows, answered here */
    saleRead.entryDaysOf = async (db, e, ids) => Object.fromEntries(ids.map((id) => [String(id).toLowerCase(), dayOf])); /* the batch day read, answered here: one day for every entry */
    const debits = (ref) => linesOf(entryOf('ev:bank_sales_return:' + ref)).filter((l) => l[1] > 0).map((l) => l[1]).sort((a, b) => a - b);
    held = { debtors: 59000 };
    const flatIn = await send('IN-flat', { against_ref: CHIT4, tax_rate: undefined });
    ok('a paid sale that carried no tax: the refund names it, posts as a sales return with no tax line', flatIn.status === 200 && flatIn.body.ok && linesOf(entryOf('ev:bank_sales_return:IN-flat')).length === 2, JSON.stringify(flatIn.body));
    held = { output_igst: -9000, debtors: 59000 };
    const inter = await send('IN-igst', { against_ref: SALE, tax_rate: undefined });
    ok('a paid inter-state sale (IGST 90.00 on 590.00): the refund posts', inter.status === 200 && inter.body.ok, JSON.stringify(inter.body));
    eq('…Dr sales returns 500.00 · Dr IGST 90.00 (no CGST or SGST) · Cr bank 590.00', debits('IN-igst'), [9000, 50000]);
    held = { output_cgst: -4500, output_sgst: -4500, debtors: 59000 };
    const intra = await send('IN-intra', { against_ref: SALE2 });
    ok('a paid in-state sale: the refund posts, the same rate named agrees', intra.status === 200 && intra.body.ok, JSON.stringify(intra.body));
    eq('…Dr sales returns 500.00 · Dr CGST 45.00 · Dr SGST 45.00', debits('IN-intra'), [4500, 4500, 50000]);
    await refused('a rate that is not the sale\'s is refused', { client_ref: 'IN-wrongrate', against_ref: SALE, tax_rate: '12' });
    await refused('a refund above the sale is refused', { client_ref: 'IN-over', against_ref: SALE, amount: 700 });
    owing = 59000;
    const unpaid = await refused('a sale the customer still owes is refused (credit the account instead, L13)', { client_ref: 'IN-unpaid', against_ref: SALE });
    ok('…in words that name the credit note', /credit/i.test(JSON.stringify(unpaid.body)) && /not paid/i.test(JSON.stringify(unpaid.body)), JSON.stringify(unpaid.body));
    /* FIN-new-3 (13 Dec): a KEYED sale invoice has no chit; its ENTRY id names it (the Bank sheet sends chit_id || entry_id). The books' own read is answered here by entry id; the SQL itself is the SIT run's. */
    const chitOnly = {};
    Store.inputTaxOfChits = async (db, e, ids, roles, from, to, by) => (by === 'entry' && ENTRIES.indexOf(String(ids[0]).toLowerCase()) >= 0 ? { [String(ids[0]).toLowerCase()]: held } : chitOnly);
    owing = 0;
    dayOf = null;
    held = { output_cgst: -4500, output_sgst: -4500, debtors: 59000 };
    const keyedIntra = await send('IN-keyed-intra', { against_ref: ENTRY });
    ok('a keyed in-state sale invoice named by its entry id: the refund posts', keyedIntra.status === 200 && keyedIntra.body.ok, JSON.stringify(keyedIntra.body));
    eq('…Dr sales returns 500.00 · Dr CGST 45.00 · Dr SGST 45.00 · Cr bank 590.00 (the sale\'s own heads)', debits('IN-keyed-intra'), [4500, 4500, 50000]);
    held = { output_igst: -9000, debtors: 59000 };
    const keyedInter = await send('IN-keyed-igst', { against_ref: ENTRY_B });
    ok('a keyed inter-state sale invoice: posts', keyedInter.status === 200 && keyedInter.body.ok, JSON.stringify(keyedInter.body));
    eq('…Dr sales returns 500.00 · Dr IGST 90.00 only', debits('IN-keyed-igst'), [9000, 50000]);
    await refused('an unknown entry id is refused', { client_ref: 'IN-keyed-unknown', against_ref: '0a1b2c3d-0000-4000-8000-0000000000e2' });
    await refused('a number no row of the customer holds (INV-C1) is refused', { client_ref: 'IN-keyed-number', against_ref: 'INV-C1' });
    held = { output_cgst: -4500, output_sgst: -4500, debtors: 59000 };
    bad.saleOfParty = async (handle, entity, party, ref) => ({ ref, entry_id: null, open: null });
    await refused('a keyed sale of ANOTHER customer (the named customer holds no such invoice) is refused', { client_ref: 'IN-keyed-other', against_ref: ENTRY });
    bad.saleOfParty = async (handle, entity, party, ref) => ({ ref, entry_id: ENTRY, open: 59000 });
    await refused('a keyed sale the customer still owes is refused (L13)', { client_ref: 'IN-keyed-owing', against_ref: ENTRY });
    /* the rate is the one in force on the SALE's day: a 12% sale of Aug 2025 (the menu had 12 until 21 Sep 2025) is returned now; the same 12% dated after the cut is refused */
    bad.saleOfParty = async (handle, entity, party, ref) => ({ ref, entry_id: ref, open: 0 });
    held = { output_cgst: -600, output_sgst: -600, debtors: 11200 };
    dayOf = '2025-08-15';
    const old12 = await send('IN-keyed-12', { against_ref: ENTRY_C, amount: 112, tax_rate: undefined });
    ok('a 12% keyed sale of Aug 2025 refunded now: posts', old12.status === 200 && old12.body.ok, JSON.stringify(old12.body));
    eq('…Dr sales returns 100.00 · Dr CGST 6.00 · Dr SGST 6.00', debits('IN-keyed-12'), [600, 600, 10000]);
    dayOf = '2026-10-01';
    await refused('the same 12% sale dated after the rate left the list is refused', { client_ref: 'IN-keyed-12-late', against_ref: ENTRY_D, amount: 112, tax_rate: undefined });
    await capCase('IN', 'a chit-born sale 1,180.00 (IN intra 1,000.00 + CGST 90.00 + SGST 90.00)', CHIT3, { output_cgst: -9000, output_sgst: -9000, debtors: 118000 }, 59000);
    await capCase('IN', 'a keyed sale 1,180.00 (IN intra, the same figures)', ENTRY_D, { output_cgst: -9000, output_sgst: -9000, debtors: 118000 }, 59000, true);
    await sameKindCase();
    /* the picker's rows: each refundable row carries the original sale's tax facts (kind null when it cannot be read, never a default) */
    const D5 = '2026-10-05', lines18 = { ItemList: [{ GstRt: 18 }] };
    const inRows = await pickerFacts([
      { held: { output_cgst: -4500, output_sgst: -4500, debtors: 59000 }, invoice: lines18, day: D5, face: 59000 },
      { held: { output_igst: -9000, debtors: 59000 }, invoice: lines18, day: D5, face: 59000 },
      { held: { debtors: 59000 }, invoice: { ItemList: [{ GstRt: 0, _nil_kind: 'nil' }] }, day: D5, face: 59000 },
      { held: { output_cgst: -4500, output_sgst: -4500, debtors: 59000 }, invoice: { ItemList: [{ GstRt: 18 }, { GstRt: 5 }] }, day: D5, face: 59000 },
      { held: { output_igst: -1, debtors: 20 }, day: D5, face: 20 },
      { held: null, day: D5, face: 500 },
      { held: { output_igst: -9000, debtors: 40000 }, invoice: lines18, day: D5, face: 59000 },
      { owed: 500, face: 500 }
    ], { 6: 10000 });
    eq('picker: an IN intra 590.00 sale: gst_18, intra, its debtor line, its posting day', factsOf(inRows[0]), { kind: 'gst_18', supply: 'intra', gross_minor: 59000, day: D5 });
    eq('picker: an IN inter 590.00 sale: gst_18, inter', factsOf(inRows[1]), { kind: 'gst_18', supply: 'inter', gross_minor: 59000, day: D5 });
    eq('picker: a nil sale: kind nil, no supply (no tax legs)', factsOf(inRows[2]), { kind: 'nil', supply: null, gross_minor: 59000, day: D5 });
    eq('picker: a sale whose invoice mixes 18% and 5% lines: kind null (never one rate)', inRows[3].kind, null);
    eq('picker: a tiny sale where 3%, 5% and 12% all land within the tolerance: kind null, never the first match', inRows[4].kind, null);
    eq('picker: a sale the books do not hold: gross, kind, supply null and nothing refundable', [inRows[5].gross_minor, inRows[5].kind, inRows[5].supply, inRows[5].refundable_minor], [null, null, null, 0]);
    eq('picker: a credit-noted sale (debtor line 400.00 of a 590.00 face) with 100.00 refunded: 300.00 left, by the debtor line the door caps on', [inRows[6].gross_minor, inRows[6].refundable_minor], [40000, 30000]);
    ok('picker: a bill that still owes carries none of the four keys and refundable null', inRows[7].refundable_minor === null && !('kind' in inRows[7]) && !('gross_minor' in inRows[7]), JSON.stringify(inRows[7]));
    /* the door and the picker read ONE reader: saleOf of a sale equals salesOf of it, minus the function */
    const Rd = require('../lib/books-bank-return'), xIn = { entity: SHOP, s: { country: 'IN' }, cur: 'INR' }, strip = (sale) => JSON.parse(JSON.stringify(sale));
    held = { output_cgst: -4500, output_sgst: -4500, debtors: 59000 };
    Store.inputTaxOfChits = async (db, e, ids, roles, from, to, by) => (by === 'entry' ? {} : { [CHIT3]: held }); /* a chit-born sale: the keyed cases above left a read that holds no chit */
    bad.saleOfParty = async (handle, entity, party, ref) => ({ ref, entry_id: null, open: 0 });
    const viaDoor = await Rd.saleOf(xIn, CUST, CHIT3), viaBatch = await require('../db').withEntity(SHOP, async (handle) => (await Rd.salesOf(xIn, handle, [await bad.saleOfParty(handle, SHOP, CUST, CHIT3)]))[0]);
    eq('the door\'s saleOf equals the batch salesOf of the same sale (one reader)', strip(viaDoor), strip(viaBatch));
    Store.inputTaxOfChits = realRead;
    bad.saleOfParty = realSale;
    saleRead.entryDaysOf = realDays;
    R.close();
    return;
  }
  /* the books' own read of a paid sale, answered here: a stand-in sale (id 0a1b2c3d-...-1...) is paid, holds the pack's tax (or none, see UNTAXED) and its gross; any other id is no invoice of this customer */
  const Store0 = require('../lib/books-store'), bad0 = require('../lib/books-bad-debt'), stand = (id) => String(id).indexOf('0a1b2c3d-0000-4000-8000-1') === 0, UNTAXED = new Set();
  const role0 = pack.taxLedgers[pack.taxHeads[0]].output;
  Store0.inputTaxOfChits = async (db, e, ids) => { const out = {}; ids.filter(stand).forEach((id) => { out[String(id).toLowerCase()] = UNTAXED.has(id) ? { debtors: want.gross } : { [role0]: -want.tax[0], debtors: want.gross }; }); return out; };
  bad0.saleOfParty = async (handle, entity, party, typed) => (stand(typed) ? { ref: typed, items: [], entry_id: null, open: 0 } : { ref: typed, items: [], entry_id: null, open: null });
  await needsSale('a refund that names no sale is refused in ' + code);
  await needsSale('...also with no rate', { client_ref: code + '-nosale-flat', tax_rate: undefined });
  const noSalePreview = await q('POST', '/preview', body(code + '-nosale-pv', { against_ref: undefined }));
  ok('...and the preview answers the same refusal as a question (200, ok false, the code, no lines)', noSalePreview.status === 200 && noSalePreview.body.ok === false && noSalePreview.body.code === 'REFUND_NEEDS_SALE' && !(noSalePreview.body.lines || []).length, JSON.stringify(noSalePreview.body));
  const first = await send(code + '-1');
  ok('the refund posts (200) as kind bank_sales_return', first.status === 200 && first.body.ok && first.body.kind === 'bank_sales_return' && !first.body.duplicate, JSON.stringify(first.body));
  const entry = entryOf('ev:bank_sales_return:' + code + '-1');
  ok('the entry exists under the bank-line source ref', !!entry, JSON.stringify(T.entries.map((e) => e.source_ref)));
  const lines = entry ? linesOf(entry) : [];
  const bank = lines.filter((l) => l[2] === want.gross);
  ok('the bank pays the gross ' + want.gross + ' (Cr)', bank.length === 1, JSON.stringify(lines));
  eq('Dr sales returns (' + codeOf('sales_returns') + ') = the NET ' + want.net + ': sales FALL', lines.filter((l) => l[0] === codeOf('sales_returns')).map((l) => [l[1], l[2]]), [[want.net, 0]]);
  eq('the output tax is given back (Dr) by the pack\'s rule: ' + JSON.stringify(want.tax), lines.filter((l) => l[0] !== codeOf('sales_returns') && l[1] > 0).map((l) => l[1]).sort((a, b) => a - b), want.tax.slice().sort((a, b) => a - b));
  ok('…and no tax line is a credit (nothing claimed as input tax)', !lines.some((l) => l[0] !== bank[0][0] && l[2] > 0), JSON.stringify(lines));
  eq('Dr = Cr', lines.reduce((t, l) => t + l[1], 0), lines.reduce((t, l) => t + l[2], 0));
  ok('it is a sales return event on a Sales voucher, not a journal', entry && entry.event_type === 'return' && !/^MJ[/]/.test(entry.entry_no), JSON.stringify(entry));

  const count = before();
  const again = await send(code + '-1');
  ok('the same client_ref answers duplicate:true with the first entry', again.status === 200 && again.body.duplicate === true && again.body.entry_id === first.body.entry_id, JSON.stringify(again.body));
  eq('…and posted nothing more', before(), count);

  UNTAXED.add(freshSale(code + '-flat'));
  const flat = await send(code + '-flat', { tax_rate: undefined });
  ok('with no rate it posts (200)', flat.status === 200 && flat.body.ok, JSON.stringify(flat.body));
  eq('…the whole figure is a sales return, no tax line', linesOf(entryOf('ev:bank_sales_return:' + code + '-flat')).map((l) => [l[1], l[2]]).sort().join('|'), [[want.gross, 0], [0, want.gross]].sort().join('|'));
  const preview = await q('POST', '/preview', body(code + '-pv'));
  ok('preview shows the same lines and posts nothing', preview.status === 200 && preview.body.ok && preview.body.lines.length === lines.length && !entryOf('ev:bank_sales_return:' + code + '-pv'), JSON.stringify(preview.body));

  const named = await send(code + '-name', { narration: undefined });
  ok('with no words of its own the entry names the customer (the return has no party line, so the narration carries it)', named.status === 200 && /Priya Retail/.test((entryOf('ev:bank_sales_return:' + code + '-name') || {}).narration || ''), JSON.stringify(entryOf('ev:bank_sales_return:' + code + '-name')));
  await refused('a sale id that is not an id is refused', { client_ref: code + '-badref', against_ref: 'INV 2003' });
  await refused('a sale that is not in the books is refused (nothing to return it against)', { client_ref: code + '-noref', against_ref: '88888888-8888-4888-8888-888888888888' });
  const shared = require('../lib/books-bank-return').ANSWER_OF_KIND;
  ok('the Bank sheet answer id and the api kind are one list: sales_return -> bank_sales_return (the engines guard reads this, once the engine lists it)', shared.sales_return === 'bank_sales_return', JSON.stringify(shared));
  await refused('no customer is asked for', { client_ref: code + '-nocust', party_id: undefined });
  await refused('a supplier is refused (a supplier refund is not a sales return)', { client_ref: code + '-supp', party_id: SUPP });
  await refused('a stranger id is refused', { client_ref: code + '-strange', party_id: '99999999-9999-4999-8999-999999999999' });
  await refused('a rate the pack does not have is refused', { client_ref: code + '-rate', tax_rate: '7.5' });
  await refused('an amount with a fraction of a cent is refused', { client_ref: code + '-frac', amount: 550.005 });
  await refused('zero is refused', { client_ref: code + '-zero', amount: 0 });
  REG = 'unregistered';
  await refused('a shop that collects no tax gives none back: a rate is refused', { client_ref: code + '-unreg' });
  UNTAXED.add(freshSale(code + '-unreg-flat'));
  const unregFlat = await send(code + '-unreg-flat', { tax_rate: undefined });
  ok('…but the same refund with no rate posts as all sales return', unregFlat.status === 200 && unregFlat.body.ok, JSON.stringify(unregFlat.body));
  REG = 'regular';

  {
    const head = pack.taxHeads[0], role = pack.taxLedgers[head].output;
    await capCase(code, 'a sale of ' + 2 * want.gross + ' (' + code + ', tax ' + 2 * want.tax[0] + ')', '0a1b2c3d-0000-4000-8000-000000000009', { [role]: -2 * want.tax[0], debtors: 2 * want.gross }, want.gross);
  }
  if (code === 'AU') { /* the picker's rows in a one-head country: taxable, gst_free, and a zero-rated sale that names no kind is null */
    const role = pack.taxLedgers[pack.taxHeads[0]].output, D5 = '2026-10-05';
    const auRows = await pickerFacts([
      { held: { [role]: -5000, debtors: 55000 }, invoice: { ItemList: [{ GstRt: 10 }] }, day: D5, face: 55000 },
      { held: { debtors: 55000 }, invoice: { ItemList: [{ GstRt: 0 }], _cb: { kinds: [{ line: 0, kind: 'gst_free' }] } }, day: D5, face: 55000 },
      { held: { debtors: 55000 }, invoice: { ItemList: [{ GstRt: 0 }] }, day: D5, face: 55000 }
    ]);
    eq('picker: an AU 550.00 sale at 10%: taxable, no supply', factsOf(auRows[0]), { kind: 'taxable', supply: null, gross_minor: 55000, day: D5 });
    eq('picker: an AU GST-free sale: gst_free', factsOf(auRows[1]), { kind: 'gst_free', supply: null, gross_minor: 55000, day: D5 });
    eq('picker: an AU sale with no tax whose invoice names no kind: kind null (the engine refuses, never a default)', auRows[2].kind, null);
  }
  R.close();
}

const CASES = {
  AU: { gross: 55000, net: 50000, rate: '10', tax: [5000] },
  AE: { gross: 52500, net: 50000, rate: '5', tax: [2500] },
  NZ: { gross: 57500, net: 50000, rate: '15', tax: [7500] },
  IN: { gross: 59000, net: 50000, rate: '18', tax: [4500, 4500] }
};
/* one country per process: the in-memory store and the module cache belong to one shop (the rig is built once per run); the bare run starts the four */
/* the ONE place of the rule (a guard that fails when it is undone): the builder refuses a refund with no against_ref before anything else of the sale, and no country branch decides it */
{
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'books-bank-return.js'), 'utf8');
  const asked = /function requireSale\(body\) \{\n  if \(!body\.against_ref\) throw refuse\(NAME_THE_SALE, 'REFUND_NEEDS_SALE'\);/.test(src) && /requireSale\(body\);/.test(src);
  const branchy = /refuseUnnamedSale|taxHeads[^\n]*against_ref|against_ref[^\n]*taxHeads/.test(src);
  if (!asked || branchy) { console.log('  ✗ the refund must name its sale through ONE country-free rule (requireSale)'); process.exitCode = 1; }
}
const only = process.env.BSR_COUNTRY;
if (!only) {
  let bad = 0;
  for (const code of Object.keys(CASES)) bad += require('child_process').spawnSync(process.execPath, [__filename], { env: Object.assign({}, process.env, { BSR_COUNTRY: code }), stdio: 'inherit', windowsHide: true }).status ? 1 : 0;
  console.log('\n  ' + (bad ? '✗ ' + bad + ' country run(s) failed' : '✓ all four countries'));
  process.exitCode = bad ? 1 : 0;
} else {
  country(only, CASES[only]).then(done);
}
