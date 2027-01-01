/**
 * books-manual-bill-tax.js — A TYPED BILL'S TAX, on the pack's own heads (split out of books-manual.js, whose size row may not grow).
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      taxedInvoice(x, bill, currency, opts) · billHeads(x, bill, currency) · billInputTax(x, heads) · expenseFromBill(x, body, event, meta, credit) · BLOCKED (the s.17(5) heads)
 * CALLED BY lib/books-manual.js BUILD (expense bill · the difference of a credit or debit note)
 * FLOW      the typed lines → books-tax-lines invoiceFor (the engine, rated per line) → heads → the pack's own input_tax heads; a figure with no head to carry it waits in words
 * CARD      14-accounting/README
 */
'use strict';
const books = require('./books');
const periodLib = require('./books-period');

const { ask: inputQuestion, refuse } = periodLib; /* the books' one input question and one refusal in words (lib/books-period) */
/**
 * a typed bill's lines through the tax engine (tax-lines.invoiceFor) — THE one place a keyed-in bill is taxed; the expense's heads and the
 * debit note's rows both read it. → the engine's invoice. The tax word is the country's (tax-shelf.taxWordOf: GST, VAT …, else "tax").
 * ⚠️ Both states are needed: the tax engine says "nothing assumed" and returns no tax when it cannot tell CGST + SGST from IGST — so that is asked, not posted.
 * `o.taxed` false (every line at 0 %) asks for no tax number: a local supplier with none can still be noted.
 */
function taxedInvoice(x, bill, currency, opts) {
  const taxLines = require('./tax-lines');
  /* CTRY-94: a typed bill is a local one — both parties are in the shop's country; the engines no longer read India when none is said */
  const shopCountry = (x.s && x.s.country) || null;
  const taxWord = require('./tax-shelf').taxWordOf(shopCountry);
  const lines = Array.isArray(bill.lines) ? bill.lines : [];
  if (!lines.length) throw inputQuestion('Add the lines of ' + opts.what + '.');
  const creditRule = require('./tax-credit-rule');
  /* R7-05: a CLAIM on a one-head pack asks the supplier's number only when the ONE rule (tax-credit-rule) says this gross needs it — the same answer as the bank door's tax-invoice ask; the amount is known after the engine */
  const later = opts.taxWhy === 'claim' && !creditRule.splitBySupplier(require('./country').packFor(shopCountry));
  const numbers = taxNumbersOf(bill, opts, taxWord, shopCountry, later);
  const buyer = buyerOf(taxLines, numbers, shopCountry);
  const result = taxLines.invoiceFor(invoiceArgsOf(taxLines, { lines, bill, buyer, currency, opts, numbers, shopCountry }));
  if (result.unrated) throw inputQuestion('Every line of ' + opts.what + ' needs its ' + taxWord + ' rate.');
  askIfSupplierIdNeeded(result.invoice, { later, numbers, shopCountry, currency, bill, opts, taxWord });
  askIfTaxNotWorkedOut(result.invoice, { lines, bill, numbers, shopCountry, taxWord, note: opts.purpose === 'debit_note' });
  return result.invoice;
}
/**
 * ACC-593: the price is typed WITHOUT tax, a line has a rate, and the engine levied nothing (India: no supplier number, so CGST + SGST or IGST cannot be told).
 * Posting then would post the net while more was paid, so it is asked. A price that includes the tax is the whole money paid and posts as it is.
 */
function askIfTaxNotWorkedOut(invoice, given) {
  if (require('./books-input').flagOf(given.bill.price_includes_tax, 'price_includes_tax') === true) return;
  if (!given.lines.some((line) => Number(line.gst_rate) > 0)) return;
  const heads = require('./tax-lines').heads(invoice);
  if (['cgst', 'sgst', 'igst', 'cess', 'vat'].some((head) => Number(heads[head]) > 0)) return;
  const word = require('./tax-shelf').taxIdWordOf(given.shopCountry);
  const typeNumber = "Type the supplier's " + word + ' in the supplier number box above';
  const missing = inputQuestion('The ' + given.taxWord + ' cannot be worked out from a price without ' + given.taxWord + '. ' + howToSay(given, typeNumber));
  if (!given.numbers.theirs) missing.needs = 'supplier_gstin';
  throw missing;
}
/** what the form in hand can do about it: a bill form can also say the price includes the tax; a debit note's form has no such choice, so its other way is the whole amount at a rate of 0 */
function howToSay(given, typeNumber) {
  if (given.note) return (given.numbers.theirs ? 'Type' : typeNumber + ', or type') + ' the whole difference, ' + given.taxWord + ' included, as the price and set the rate to 0.';
  return (given.numbers.theirs ? 'Enter' : typeNumber + ', or enter') + ' the price with ' + given.taxWord + ' included.';
}
/** the deferred ask: the supplier's number is needed only when the one tax-credit rule says so for this bill's own gross and day */
function askIfSupplierIdNeeded(invoice, given) {
  if (!given.later || !given.opts.taxed || given.numbers.theirs) return;
  const cash = require('./books-cashflow');
  const grossMinor = cash.toMinor(require('./tax-lines').heads(invoice).total, given.currency);
  const day = String(given.bill.date || '').slice(0, 10) || undefined;
  if (require('./tax-credit-rule').creditRule(require('./country').packFor(given.shopCountry), grossMinor, day).supplier_id_needed) throw supplierNumberQuestion(given.opts, given.taxWord, given.shopCountry);
}
/** what the tax engine is asked to build an invoice from: the lines, both parties, the money, the bill's own day, the purpose and its number */
function invoiceArgsOf(taxLines, given) {
  const { lines, bill, buyer, currency, opts, numbers, shopCountry } = given;
  return {
    lines,
    seller: taxLines.partyOf({ gstn: numbers.theirs || null, display_name: String(bill.supplier_name || 'Supplier'), country: shopCountry }),
    buyer,
    currency,
    priceIncludesTax: require('./books-input').flagOf(bill.price_includes_tax, 'price_includes_tax') === true,
    at: bill.date || null,
    bill_day: taxLines.billDayOf({ billed_at: bill.date }, opts.purpose, null, null), /* CTRY-139: the supplier's bill date (a day already); a note is never banded: the ONE rule */
    purpose: opts.purpose,
    chit_id: bill.doc_no || null
  };
}
/** the shop as the buyer of a typed bill: its own tax number, the place of supply (the number's state, else the one typed) */
function buyerOf(taxLines, numbers, shopCountry) {
  return Object.assign(taxLines.partyOf({ gstn: numbers.mine || null, display_name: 'Shop', country: shopCountry }), { Pos: numbers.pos, State: taxLines.stateOfGstin(numbers.mine) || numbers.pos });
}
/** the question asked when a taxed bill has no supplier tax number: the pack's word for the number, and the field the screen sends the person to */
function supplierNumberQuestion(opts, taxWord, country) {
  const missing = inputQuestion("The supplier's " + require('./tax-shelf').taxIdWordOf(country) + ' is needed to ' + opts.taxWhy + ' ' + taxWord + '. Type it in the supplier number box above.'); /* C-F-06: the pack's word for the number (ABN, not "GST number") */
  missing.needs = 'supplier_gstin';
  return missing;
}
/** ACC-517: a typed or stored tax number as the pack writes it (an ABN typed 12 345 679 016 is 12345679016): THE one cleaner, profile.taxIdNormal, so a spaced number is checked, taxed and kept in one form; "" when none */
const cleanNumber = (country, text) => require('./profile').taxIdNormal(country, String(text || '').trim());
/** a supplier tax number that fails the pack's check is refused in words, and nothing is posted */
function refuseJunkSupplierNumber(theirs, country) {
  const refused = require('./profile').taxIdRefusal(country, theirs);
  if (refused) throw refuse("The supplier's " + require('./tax-shelf').taxIdWordOf(country) + ' is not right: ' + refused.why + ' Nothing was posted.');
}
/** the supplier's number is asked before the engine only for a taxed bill with none whose need is not left to the one credit rule (R7-05) */
const askedNow = (opts, theirs, later) => opts.taxed && !theirs && !later;
/** the two tax numbers and the place of supply a typed bill names — asked for only when the lines carry tax (opts.taxed) */
function taxNumbersOf(bill, opts, taxWord, country, later) {
  const theirs = cleanNumber(country, bill.supplier_gstin),
    mine = String(bill.my_gstin || '').trim();
  /* V-F-06 (IN-F-09 widened to the bill door): the supplier's number goes through the ONE check (profile.taxIdRefusal: GSTIN shape, state code, check character; an ABN, a TRN by the pack) — a junk number never becomes nil tax */
  if (theirs) refuseJunkSupplierNumber(theirs, country);
  if (askedNow(opts, theirs, later)) throw supplierNumberQuestion(opts, taxWord, country);
  const pos = String(bill.place_of_supply || '').trim() || require('./tax-lines').stateOfGstin(mine);
  if (opts.taxed && !pos) throw inputQuestion('Your ' + taxWord + ' number (or the place of supply) is needed to split the ' + taxWord + '.');
  return { theirs, mine, pos };
}
/** the bill's tax lines → heads, never summed here */
function billHeads(x, bill, currency, credit) {
  return require('./tax-lines').heads(billInvoice(x, bill, currency, credit));
}
/** the engine's invoice of a typed bill: its heads are billHeads, its lines' own totals are lineTotalsOf */
const billInvoice = (x, bill, currency, credit) => taxedInvoice(x, bill, currency, { taxed: claimsTax(bill, credit), what: 'the bill', taxWhy: 'claim' });
/** each typed line's total as the engine worked it (tax included), minor units in the order typed: the preview shows it beside the line so no page ever adds or multiplies */
const lineTotalsOf = (invoice, currency) => (invoice.ItemList || []).map((item) => require('./books-cashflow').toMinor(item.TotItemVal, currency));
/** the tax inside (or on) one bill's amounts, by the pack's own splitter → { heads (the engine's figures, major units), split (on the pack's own tax heads) }: the card return and the asset sale read it */
function inclusiveSplit(x, bill) {
  const heads = billHeads(x, bill, x.cur);
  return { heads, split: billInputTax(x, heads) };
}
/** the heads a by_rate row can carry its tax on: India's four, or the pack's single head */
const ROW_HEADS = ['cgst', 'sgst', 'igst', 'cess', 'gst', 'vat'];
/** ACC-593: does one of OUR events carry tax: a by_rate row, a tax given by head (input, fee input, output) or reverse-charge rows */
function carriesTax(event) {
  const above = (figures) => Object.values(figures || {}).some((figure) => Number(figure) > 0);
  if ((event.by_rate || []).some((row) => ROW_HEADS.some((head) => Number(row[head]) > 0))) return true;
  return above(event.input_tax) || above(event.fee_input_tax) || above(event.output_tax) || !!(event.rcm && event.rcm.length);
}
/**
 * R16 F1 + ACC-593: what the shop's registration says about claiming tax (the ONE answer, tax-facts.taxStandingOn over country-setup.registrationOfShop).
 * → { input_credit: false } for a shop that cannot claim (a purchase event carries it and the engine puts the tax in the cost), else {}.
 * Given the `event` a person is typing: when nobody has said whether the shop is registered and the event carries tax, it REFUSES with the registration question (nothing is read as yes).
 */
async function noCreditOf(x, event) {
  const setup = require('./country-setup');
  const answer = await setup.registrationOfShop(x.entity);
  const standing = require('./tax-facts').taxStandingOn({ answer });
  if (event && standing.ask && carriesTax(event)) throw registrationQuestion(setup, x.s && x.s.country);
  return standing.claims === 'no' ? { input_credit: false } : {};
}
/**
 * ACC-593 · A DEBIT NOTE TAKES BACK WHAT WAS CLAIMED ON THE ORIGINAL BILL: the bill's own purchase entries say it. Claimed → the note's tax comes back off the claim;
 * nothing claimed (not registered then, blocked, no tax) → the note's tax comes off the cost. A bill no purchase entry of ours booked (an opening balance) cannot say: today's registration answers, and asks.
 * → { input_credit: false } or {}. `held` is books-debit-check.holds' answer.
 */
async function noteCreditOf(x, held, event) {
  const claimed = await claimedOn(x, (held && held.entry_ids) || []);
  if (claimed === null) return noCreditOf(x, event);
  return claimed ? {} : { input_credit: false };
}
/** did these purchase entries claim input tax (the pack's input ledgers, debit less credit above nil)? null when none of them is a purchase or an expense */
async function claimedOn(x, entryIds) {
  if (!entryIds.length) return null;
  return require('../db').withEntity(x.entity, async (handle) => {
    const chart = await books.chartOf(handle, x.entity), store = require('./books-store'), moneyOps = require('./books-money-ops');
    const input = new Set((books.packOf(x.s).taxHeads || []).map((head) => (books.packOf(x.s).taxLedgers[head] || {}).input).filter((role) => chart.byRole.has(role)).map((role) => String(chart.byRole.get(role).account_id)));
    const found = [];
    for (const id of entryIds) found.push(await store.entry(handle, x.entity, id));
    const bills = found.filter((entry) => entry && (entry.event_type === 'purchase_bill' || entry.event_type === 'expense'));
    if (!bills.length) return null;
    const lines = [].concat(...bills.map((entry) => entry.lines)).filter((line) => input.has(String(line.account_id)));
    if (!lines.length) return false;
    const cash = require('./books-cashflow');
    const parts = lines.map((line) => ({ amount: cash.fromMinor(moneyOps.diffMinor(Number(line.dr_minor), Number(line.cr_minor), x.cur), x.cur), currency: x.cur }));
    return moneyOps.signMinor(cash.toMinor(require('./money').sum(parts).amount, x.cur)) === 1; /* the value type's own sum: one bill, one currency */
  });
}
/** the registration question in the pack's word for its tax, under the registered code the screens branch on */
function registrationQuestion(setup, country) {
  const ask = setup.registrationAsk(country);
  return refuse(ask.question + ' Answer it in Settings → Country setup. Nothing was posted.', ask.code);
}
/** ACC-593: an asset's cost in the register, the SAME figure the ledger takes: the taxable part, plus the tax when the shop claims none (the by_rate rows, never the bill total with its round-off) */
function assetCostMinor(event, price, currency) {
  if (event.input_credit !== false) return price.cost;
  const parts = [].concat(...price.by_rate.map((row) => ['taxable'].concat(ROW_HEADS).map((head) => ({ amount: Number(row[head]) || 0, currency }))));
  return require('./books-cashflow').toMinor(require('./money').sum(parts).amount, currency); /* the value type's own sum: one bill, one currency */
}
/**
 * R16 F1 · does this bill ask for the supplier's number and the place: ONLY when a claim can be made. `credit` is tax-facts.inputCreditOf(the shop's registration): false (unregistered, composition) claims nothing, so nothing is asked;
 * true or null (unknown stays asked, as before) go on. Then a bill whose every line says an explicit rate of 0 has no tax to claim; a blank or missing rate is still asked its rate (the engine says unrated).
 */
function claimsTax(bill, credit) {
  if (credit === false) return false;
  const lines = Array.isArray(bill.lines) ? bill.lines : [];
  return !lines.length || lines.some((line) => line.gst_rate === undefined || line.gst_rate === null || line.gst_rate === '' || Number(line.gst_rate) !== 0);
}
/**
 * the bill's tax → the engine's input_tax, on the pack's OWN heads. India's split rides cgst/sgst/igst/cess; a one-tax country (AU GST) rides tax-lines.heads `vat` (the invoice's TaxVal), which
 * is the pack's one head. A tax figure with no head to carry it waits in words, never posts at net (the same rule as the chit door, books-hooks strayTaxKey).
 */
function billInputTax(x, heads) {
  const tax = { cgst: heads.cgst, sgst: heads.sgst, igst: heads.igst, cess: heads.cess };
  if (!heads.vat) return tax;
  const pack = books.packOf(x.s);
  if (!Array.isArray(pack.taxHeads) || pack.taxHeads.length !== 1) throw refuse("This bill's tax has no tax head in this country's books to post to, so it waits, and nothing was posted.");
  tax[pack.taxHeads[0]] = heads.vat;
  return tax;
}

/** ACC-488: the shop's OWN tax number and place of supply, read in ONE place (country-setup.shopTaxNumber) for every typed bill and note: the expense form, the supplier bill, the debit note */
async function shopTaxFacts(x) {
  const shopNumber = await require('./country-setup').shopTaxNumber(x.entity);
  return { my_gstin: shopNumber, place_of_supply: shopNumber ? undefined : x.s && x.s.country };
}
/**
 * ACC-517 · the supplier's tax number of a typed bill, from ONE source: what was typed wins, else the picked supplier's own stored number (the party's tax ids, the same reader the Bank sheet uses).
 * A stored number goes through the same check as a typed one; one that fails is not used, so the bill asks for it. The number is never copied onto the bill by this function. → the number or undefined.
 */
async function supplierNumberOf(x, body) {
  const typed = cleanNumber((x.s && x.s.country) || '', body.supplier_gstin);
  return typed || (await storedNumberOf(x, String(body.supplier || body.party_id || '')));
}
/** the picked supplier's stored number when it passes the pack's check; undefined when there is none, no supplier, or it is junk (the bill then asks) */
async function storedNumberOf(x, partyId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(partyId)) return undefined;
  const country = (x.s && x.s.country) || '';
  const PartyTaxIds = require('./party-tax-ids');
  const held = await require('../db').withEntity(x.entity, (handle) => PartyTaxIds.taxIdsByParty(handle, x.entity, [partyId]));
  const stored = PartyTaxIds.taxIdOf(held.get(partyId), require('./profile').taxIdWordOf(country), null);
  return stored && !require('./profile').taxIdRefusal(country, stored) ? cleanNumber(country, stored) : undefined;
}
/** the words the entry's narration adds when the number came from the supplier's record, not from the form: the auditor sees where the credit's supplier number came from */
function recordNote(x, body, number) {
  const word = require('./tax-shelf').taxIdWordOf((x.s && x.s.country) || ''); /* the pack's own word for the number */
  return number && !String(body.supplier_gstin || '').trim() ? ' (' + word + ' from the supplier record)' : '';
}
/**
 * AE-F-18 · the plain Pay-expense form's own tax answer: `tax_rate` (the percent INCLUDED in the amount typed, one of the pack's rates) with the supplier's tax number (`supplier_gstin`)
 * becomes a one-line typed bill, priced tax-inclusive, and goes down the SAME door as a typed bill (taxedInvoice → the tax engine → heads → input tax). Nothing is worked out here:
 * the rate is the person's pick from the pack's own list, the split is the engine's. A rate of 0 or none = the ordinary expense, no bill built. → the bill, or null.
 */
async function expenseBillOf(x, body, klass, date) {
  const rate = pickedRate(x, body, date);
  if (!rate) return null;
  const gross = periodLib.toRupees(periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much was it?' }), x.cur);
  return Object.assign(await shopTaxFacts(x), { supplier_gstin: await supplierNumberOf(x, body), supplier_name: body.supplier_name, price_includes_tax: true, date, lines: [{ name: klass, qty: 1, unit_price: gross, gst_rate: rate }] });
}
/** the rate the person picked from the pack's list: null for none or 0 (the ordinary expense); a bad or foreign rate is refused in words */
function pickedRate(x, body, date) {
  const rate = body.tax_rate == null || body.tax_rate === '' ? null : Number(body.tax_rate);
  if (rate == null) return null;
  if (!Number.isFinite(rate) || rate < 0) throw refuse('The rate is a percentage from the list, for example 5.');
  if (rate === 0) return null;
  refuseForeignRate(x, rate, date);
  refuseBadSupplierNumber(x, body);
  return rate;
}
/** a rate that is not on the pack's list for that day is refused, naming the list */
function refuseForeignRate(x, rate, date) {
  const rates = packRatesOf(x, date);
  if (rates.indexOf(rate) < 0) throw refuse('That rate is not one of ' + require('./tax-shelf').taxWordOf(x.s && x.s.country) + "'s: " + rates.filter((r) => r > 0).join(', ') + '. Nothing was posted.');
}
/** IN-F-09: the supplier's number goes through the same check as a party's or the shop's (GSTIN: shape, state code, check character) — its first two digits are the state that decides CGST + SGST or IGST */
function refuseBadSupplierNumber(x, body) {
  const supplierNumber = String(body.supplier_gstin || '').trim();
  const refused = supplierNumber ? require('./profile').taxIdRefusal(x.s && x.s.country, supplierNumber) : null;
  if (refused) throw refuse("The supplier's number is not right: " + refused.why + ' Nothing was posted.');
}
/**
 * the country pack's own rate list (every rate the pack names, 0 included) for the shop's country. IN-F-09: where the pack DATES its menu (India: rate_menu) the list is the menu in force on `asOf` (the
 * bill's own day; none = the row still open), through tax-packs.menuAsOf — the one reader, the same list the till and the item sheet offer (IN-F-04); else the pack's flat list.
 */
function packRatesOf(x, asOf) {
  const pack = require('./country').packFor(x.s && x.s.country);
  const tax = pack && pack.tax;
  if (!tax) return [];
  const menu = Array.isArray(tax.rate_menu) && tax.rate_menu.length ? (asOf === undefined ? require('./tax-packs').menuAsOf(tax) : require('./tax-packs').menuAsOf(tax, asOf)) : null;
  const rates = menu && Array.isArray(menu.rates) ? menu.rates : Array.isArray(tax.rates) ? tax.rates : [];
  return rates.filter((r) => typeof r === 'number');
}
/** AE-F-18: the expense form's tax answer, in the pack's words, for a country whose tax is ONE head (VAT · GST): the rates the pack names above nothing, and the supplier's tax number; [] when the pack has none */
function expenseTaxFields(settings) {
  const pack = books.packOf(settings);
  const rates = packRatesOf({ s: settings }).filter((r) => r > 0);
  /* IN-F-09: a pack with several heads (India: CGST · SGST · IGST) asks the same two questions; the engine splits them by the two states (billInputTax carries every head) */
  if (pack.fallback || !Array.isArray(pack.taxHeads) || !pack.taxHeads.length || !rates.length) return [];
  const word = require('./tax-shelf').taxWordOf(settings && settings.country);
  const taxIdWord = require('./country').taxId(require('./country').packFor(settings.country)).word || 'tax number';
  return [
    { key: 'tax_rate', kind: 'choice', required: false, label: word + ' in the amount', options: [{ v: '0', l: 'No ' + word }].concat(rates.map((r) => ({ v: String(r), l: r + '% ' + word + ' included' }))) },
    { key: 'supplier_gstin', kind: 'text', required: false, label: "Supplier's " + taxIdWord + ' (for the ' + word + ')' }
  ];
}
/**
 * G-F-06 (walk G): a body that names a tax amount under a key no entry kind reads (vat_minor, vat, gst_minor, tax_minor …; the keys inside the event object escape the closed body list) lost its VAT
 * without a word and posted the whole amount as expense. The door's own tax answers are tax_rate (percent included, with the supplier's number), bill, input_tax_minor (a bank line), output_tax_minor,
 * tax_invoice; any other key that names a tax is refused in words, nothing posted.
 */
const OWN_TAX_KEYS = ['tax_rate', 'tax_invoice', 'input_tax_minor', 'output_tax_minor', 'output_tax_heads_minor', 'fee_tax_minor', 'blocked_credit', 'claim_credit', 'supplier_gstin', 'my_gstin', 'price_includes_tax'];
function refuseStrayTax(x, body) {
  const stray = Object.keys(body || {}).filter((key) => /(^|_)(vat|gst|tax|igst|cgst|sgst|cess)(_|$)/i.test(key) && OWN_TAX_KEYS.indexOf(key) < 0 && body[key] != null && body[key] !== '' && body[key] !== 0);
  if (!stray.length) return;
  const word = require('./tax-shelf').taxWordOf(x.s && x.s.country);
  throw refuse('This entry does not take the ' + word + ' as an amount (' + stray.join(', ') + '). Say the rate included in the amount (tax_rate) with the supplier’s tax number, or type the bill with its lines. Nothing was posted.');
}
/** the doors that read a tax_rate: card takings as sales, an expense with its own tax figure beside it, and (IN-new-5) money in with per-head output tax, which is asked its rate (books-bank-tax.rateAskedOf); any other door refuses it */
const readsRate = (kind, body) => kind === 'bank_sale' || kind === 'bank_sales_return' || (kind === 'expense' && !hasOwnTax(body)) || (kind === 'other_income' && body.output_tax_heads_minor !== undefined);
/**
 * W3-13 (walk 3 Dec): `tax_rate` on other income was accepted and its GST dropped (1A and G1 stayed 0). A rate is read in two places only: an expense (the percent INCLUDED in the amount, with no bill or bank
 * figure beside it) and card takings as sales (a label beside output_tax_minor). On any other kind it is refused in words, never ignored. Other income carries its GST as output_tax_minor (the amount is then the NET).
 * A zero or blank rate is no statement. The one place; tests/w3-13-tax-rate-not-ignored.test.cjs runs every kind of the grid through it.
 */
function refuseUnreadRate(x, kind, body) {
  const said = body.tax_rate != null && body.tax_rate !== '' && Number(body.tax_rate) !== 0;
  if (!said || readsRate(kind, body)) return;
  const word = require('./tax-shelf').taxWordOf(x.s && x.s.country);
  const how = kind === 'other_income' ? ' To record the ' + word + ' on money in, send the amount without it and the ' + word + ' collected as output_tax_minor' + (body.output_tax_minor !== undefined ? ' with its heads (output_tax_heads_minor) and the rate (tax_rate).' : '.') : '';
  throw refuse('This entry does not read a ' + word + ' rate (tax_rate), so it is refused, not ignored.' + how + ' Nothing was posted.');
}
/** a typed bill or a bank line's own tax figure is already beside the body */
const hasOwnTax = (body) => !!body.bill || body.input_tax_minor !== undefined;
/** the body with an expense form's tax answer turned into its typed bill (never beside a bill or a bank line's own tax figure); any other kind, or no answer, is the body as it came */
async function withFormBill(x, kind, body) {
  refuseStrayTax(x, body); /* G-F-06: a tax figure typed under a key no door reads is refused, never dropped */
  refuseUnreadRate(x, kind, body); /* W3-13: a rate on a kind that does not read it */
  if (kind !== 'expense' || hasOwnTax(body) || body.tax_rate == null || body.tax_rate === '') return body;
  if (Number(body.tax_rate) > 0) await require('./books-bank-tax').requireRegistered(x); /* only a registered shop claims input tax */
  const klass = String(body.class || body.expense_class || '').trim();
  const bill = klass ? await expenseBillOf(x, body, klass, periodLib.dateOf(body, 'date', periodLib.today(x.s))) : null;
  return bill ? Object.assign({}, body, { bill }) : body;
}
/**
 * ACC-514: the shop's starting tax on the grid's tax answer (default-tax-rate.shopDefaultOf, the ONE reader), written onto the field the forms read: `default` (percent as text, "0" = No tax) and, where the PACK says a bill starts on it
 * only with the supplier's tax number on file, `default_needs_supplier_number`. Nothing is added when the shop has no answer, so the form keeps its own rule (a pack's one rate). The grid is changed in place and returned.
 */
function withShopDefault(grid, shopDefault) {
  if (!shopDefault || shopDefault.rate === null || shopDefault.rate === undefined) return grid;
  const taxFields = (grid.events || []).flatMap((event) => (event.fields || []).filter((field) => field.key === 'tax_rate' && Array.isArray(field.options)));
  taxFields.forEach((field) => Object.assign(field, { default: String(shopDefault.rate) }, shopDefault.bill_needs_number ? { default_needs_supplier_number: true } : {}));
  return grid;
}
/** the grid with the shop's starting tax written on it: reads the shop through the caller's own `query` (the db query: it binds the read to the shop itself, so row-level security is the same) → the grid */
async function gridWithShopDefault(grid, entity, query) {
  return withShopDefault(grid, await require('./default-tax-rate').shopDefaultOf(entity, query));
}
/** s.17(5) CGST Act — the heads a person may declare; the engines carry none (see the header) */
const BLOCKED = ['food', 'motor_vehicle', 'club', 'beauty_health', 'works_contract', 'personal_use', 'other'];
const BLOCKED_WORD = {
  food: 'food and drink',
  motor_vehicle: 'a motor vehicle',
  club: 'a club or membership',
  beauty_health: 'beauty or health',
  works_contract: 'a works contract',
  personal_use: 'personal use',
  other: 'a blocked item'
};
/** "The <tax word> on <what>", in the country's own word for the tax */
const blockedTax = (x, reason) => 'The ' + require('./tax-shelf').taxWordOf(x.s && x.s.country) + ' on ' + BLOCKED_WORD[reason];
/** an expense that comes with its bill: the bill's heads, the blocked-credit answer and whether the input tax is claimed, written onto the event and its meta (s.17(5): a blocked credit goes into the expense) */
function expenseFromBill(x, body, event, meta, credit) {
  const invoice = billInvoice(x, body.bill, x.cur, credit), heads = require('./tax-lines').heads(invoice);
  meta.line_totals = lineTotalsOf(invoice, x.cur);
  const reason = body.blocked_credit ? String(body.blocked_credit) : null;
  if (reason && BLOCKED.indexOf(reason) < 0) throw inputQuestion('Which blocked credit? ' + BLOCKED.join(', ') + '.');
  const claims = require('./books-input').flagOf(body.claim_credit, 'claim_credit') === true; /* MONEY-01 A10: read once, refused when not true/false */
  if (reason && claims) throw refuse(blockedTax(x, reason) + ' cannot be claimed as input credit (s.17(5)). It goes into the expense.');
  meta.bill = { taxable: heads.taxable, cgst: heads.cgst, sgst: heads.sgst, igst: heads.igst, cess: heads.cess, total: heads.total };
  if (reason) {
    event.amount = heads.total; /* MONEY-01 A11: the bill's own total (one calculation, round-off included): the tax is a cost, the whole bill to the expense, no input credit */
    meta.credit = 'blocked';
    meta.flag = blockedTax(x, reason) + ' is not claimable (s.17(5)). It goes into the expense.';
  } else {
    event.amount = heads.taxable;
    event.input_tax = billInputTax(x, heads);
    meta.credit = credit === false ? (event.input_credit = false, 'none') : 'claimed'; /* R16 F1: an unregistered shop's tax goes into the cost by the ONE no-credit rule the purchase hook uses (books-hooks.withBuyerCredit) */
  }
}

module.exports = { BLOCKED, lineTotalsOf, expenseFromBill, claimedOn, registrationQuestion, inclusiveSplit, noCreditOf, noteCreditOf, carriesTax, assetCostMinor, claimsTax, gridWithShopDefault, withShopDefault, taxedInvoice, billHeads, billInputTax, withFormBill, expenseBillOf, supplierNumberOf, recordNote, shopTaxFacts, packRatesOf, expenseTaxFields };
