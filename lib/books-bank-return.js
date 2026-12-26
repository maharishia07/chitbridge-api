'use strict';
/**
 * lib/books-bank-return.js — A REFUND PAID TO A CUSTOMER FROM A BANK LINE, posted as a SALES RETURN (the owner, 4 Dec 2026; design docs/16-finance/DESIGN-BANK-REFUND-TO-CUSTOMER-2026-12-04.md; cb-critic GO + 5).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      bankSalesReturn (the builder of POST /events and /preview kind bank_sales_return) · customerOf (the party must be one of the shop's customers; its tax number) · salesOf (THE ONE reader of sales, batched) · saleOf (its one-sale call, with the refusals) · factsOfSales + kindOfSale (the refund picker's sale facts: kind, supply, gross, day)
 * CALLED BY lib/books-manual.js BUILD.bank_sales_return · lib/books-party-bills.js addRefundable (factsOfSales) · refund cap: lib/books-refund-cap.js (the ONE reader of already-refunded, 13 Dec 2026)
 * FLOW      amount (the GROSS the bank paid out) + party_id (the customer) + tax_rate (percent INCLUDED) and against_ref (the sale, REQUIRED: its rate and its heads are read, never typed) → the ONE tax splitter
 *           (books-manual-bill-tax taxedInvoice) → heads → the engine's `return` event with refund { the account it left } (books-pay-account bankEndOf; posting.js RULES.return: Dr sales returns per rate · Dr output tax back · Cr that account).
 *           Sales and the output tax both fall; no second path. A sale that still owes money is NOT refunded from the bank: its debtor would stay open (rule L13), so the customer's account is credited instead.
 * CARD      16-finance/README
 * Refused in words, nothing posted: no customer, a supplier or stranger, a rate the pack lacks, a rate from a shop that collects no tax, a sale not found or not this customer's, a sale still owing, a refund above the sale,
 * a rate that disagrees with the sale's, and (every country, 13 Dec 2026) a refund that names no sale (REFUND_NEEDS_SALE; a walk-in cash sale has no debtor line, so it cannot be named here).
 */
const periodLib = require('./books-period');
const Store = require('./books-store');
const refundCap = require('./books-refund-cap');

const { ask: askQuestion, refuse } = periodLib;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** the id the Bank sheet's closed list (engines bank-entry whatIsThis) and this kind share: one list, guarded by the test */
const ANSWER_OF_KIND = { sales_return: 'bank_sales_return' };

/** the customer on the shop's own list → { gstin } (its tax number, or null); a stranger or a supplier is "Which customer?", never confirmed to exist */
async function customerOf(x, party, words) {
  const said = words || { which: 'Which customer was the money paid back to? Pick one from your customers.', stranger: 'That is not one of your customers. A refund from a supplier is not a sales return: pick a customer.' }; /* the sale door passes its own words */
  if (!UUID.test(String(party || ''))) throw askQuestion(said.which);
  const found = await require('../db').withEntity(x.entity, async (handle) => {
    const listed = await Store.partyOn(handle, x.entity, String(party)); /* the ONE is-this-a-party-of-the-shop read (live rows only) */
    if (!listed.customer) return null;
    const row = ((await Store.parties(handle, x.entity, [String(party)])) || [])[0] || {};
    return { gstin: row.gstin || null };
  });
  if (!found) throw askQuestion(said.stranger);
  return found;
}

/** the rate the owner named: one of the pack's, as a number above nothing; null for none or 0 (nothing to give back) */
function rateOf(x, body, date) {
  const said = body.tax_rate == null || body.tax_rate === '' ? null : Number(body.tax_rate);
  if (said == null || said === 0) return null;
  if (!Number.isFinite(said) || said < 0) throw refuse('The rate is a percentage from the list, for example 10.');
  const rates = require('./books-manual-bill-tax').packRatesOf(x, date);
  if (rates.indexOf(said) < 0) throw refuse('That rate is not one of ' + require('./tax-shelf').taxWordOf(x.s && x.s.country) + "'s: " + rates.filter((one) => one > 0).join(', ') + '. Nothing was posted.');
  return said;
}

/** only a REGISTERED (regular) shop collected tax on the sale, so only it gives tax back: unregistered or composition is refused in words; nobody has said is asked the registration question */
async function requireCollects(x) {
  const setup = require('./country-setup'), standing = require('./tax-facts').taxStandingOn({ answer: await setup.registrationOfShop(x.entity) });
  if (standing.collects === 'yes') return;
  if (standing.ask) throw require('./books-manual-bill-tax').registrationQuestion(setup, x.s && x.s.country); /* FIN-208: nobody said is asked, never told "not registered" */
  const word = require('./tax-shelf').taxWordOf(x.s && x.s.country);
  throw refuse('This shop is not registered to collect ' + word + ', so there is no ' + word + ' to give back. Send the refund with no rate. Nothing was posted.');
}

/** is the sale in the books with an amount on file? a gross the books do not hold reads as none, never as an amount */
const hasGross = (sale) => require('./books-money-ops').signMinor(sale.gross_minor, { blank: 'zero' }) > 0; // a sale with no gross figure has no gross to refund against, never a zero it is refunded from
/** the output-tax ledger roles of the pack's heads: { head: role } */
function outputRolesOf(pack) {
  const roles = {};
  (pack.taxHeads || []).forEach((head) => { if (pack.taxLedgers && pack.taxLedgers[head] && pack.taxLedgers[head].output) roles[head] = pack.taxLedgers[head].output; });
  return roles;
}

/**
 * salesOf(x, handle, named) → [sale]: THE ONE READER OF A SALE (the bank refund door reads one, the refund picker a page: same value, same helper). `named` = [{ ref, entry_id, open, items }], each as saleOfParty resolves it.
 * sale = { sale_ref (lower-cased), currency, shown(handle), day (its posting day, or null), gross_minor (what its debtor line carried: a credit-noted part is already out; 0 when none), tax_by_head (what its own posted lines carry per head), igst_only, open, ref, items }.
 * TRIPS: one inputTaxOfChits for the chit sales, one for the keyed sales whose chit held no debtors, one entryDaysOf: three whatever the number of sales.
 */
async function salesOf(x, handle, named) {
  const pack = require('./books').packOf(x.s), roles = outputRolesOf(pack), codes = Object.keys(roles), wanted = codes.map((head) => roles[head]).concat(['debtors']);
  const lower = (key) => String(key).toLowerCase(), isChit = (one) => UUID.test(String(one.ref));
  const heldFor = async (by, keys) => (keys.length ? Store.inputTaxOfChits(handle, x.entity, keys, wanted, '0001-01-01', '9999-12-31', by) : {});
  const byChit = await heldFor('chit', named.filter(isChit).map((one) => one.ref));
  const chitHeld = (one) => (isChit(one) ? byChit[lower(one.ref)] : null) || {};
  const noDebtor = (held) => !(Number(held.debtors || 0) > 0);
  const byEntry = await heldFor('entry', named.filter((one) => one.entry_id && noDebtor(chitHeld(one))).map((one) => one.entry_id)); /* not a chit's sale: the entry of a keyed sale invoice */
  const days = await require('./books-sale-read').entryDaysOf(handle, x.entity, named.map((one) => one.entry_id)); /* the sale's own posting day: its tax rate is the one in force then */
  return named.map((one) => {
    const held = noDebtor(chitHeld(one)) ? (one.entry_id ? byEntry[lower(one.entry_id)] : null) || {} : chitHeld(one), taxByHead = {};
    codes.forEach((head) => { const minor = -Number(held[roles[head]] || 0); if (minor > 0) taxByHead[head] = minor; });
    return { sale_ref: lower(one.ref), currency: x.cur, shown: (db) => require('./books-bill-ref').shownRef(db, x.entity, one.items, one.ref), /* the sale's number as people read it (the one bill-ref reader) */ day: one.entry_id ? days[lower(one.entry_id)] || null : null, gross_minor: Number(held.debtors || 0), tax_by_head: taxByHead, igst_only: Object.keys(taxByHead).length === 1 && !!taxByHead.igst, open: one.open, ref: one.ref, items: one.items };
  });
}

/**
 * the named sale, read from the books (never typed): the one-sale call of salesOf, or a refusal in words. `ref` is the sale's chit id, or the entry id of a KEYED sale invoice (the Bank sheet sends chit_id || entry_id).
 * gross = what its debtor line carried (a credit-noted part is already out), tax = what its own posted lines carry per head; a sale that still owes money is refused (L13).
 */
async function saleOf(x, party, ref, options) {
  const sale = await require('../db').withEntity(x.entity, async (handle) => (await salesOf(x, handle, [await require('./books-bad-debt').saleOfParty(handle, x.entity, party, ref)]))[0]); /* the ONE naming of a sale among THIS customer's rows: a number, an entry id, a chit id */
  if (!hasGross(sale)) throw refuse('That sale is not in the books with an amount on file, so it cannot be returned from here. Nothing was posted.');
  if (sale.open == null) throw refuse('That sale is not one of this customer\'s invoices, so it cannot be returned from here. Nothing was posted.'); /* another customer's sale (or none the customer holds) */
  if (!(options && options.allowOwing) && Number.isSafeInteger(sale.open) && sale.open > 0) throw refuse("That sale still owes " + sale.open + " (minor units): the customer has not paid it, so there is nothing to pay back. Credit the customer's account with a credit note instead. Nothing was posted.");
  return sale;
}

/** Athi 13 Dec 2026: a return takes the ORIGINAL sale's tax kind. A pack with several heads (India) whose sale carried CGST + SGST is split in the shop's own state whatever the customer's number says now (never IGST) */
function sameStateSale(x, sale) {
  const several = (require('./books').packOf(x.s).taxHeads || []).length > 1;
  return !!(several && sale && Object.keys(sale.tax_by_head).length && !sale.igst_only);
}

/** the pack's own split of a gross at a rate (the ONE tax splitter, tax-inclusive): { heads (the engine's figures, major units), split (per the pack's own tax heads) } */
function splitOf(x, given, rate) {
  const { grossMinor, customer, place } = given, date = (given.sale && given.sale.day) || given.date; /* the sale's own day when a sale is named: its rate is the one in force then */
  const billTax = require('./books-manual-bill-tax');
  const buyer = customer.gstin && !sameStateSale(x, given.sale) ? { my_gstin: customer.gstin } : { place_of_supply: sameStateSale(x, given.sale) ? require('./tax-lines').stateOfGstin(given.shopNumber) || place : place };
  const bill = Object.assign({ supplier_gstin: given.shopNumber, supplier_name: 'Shop', price_includes_tax: true, date, lines: [{ name: given.lineName || 'Sales return', qty: 1, unit_price: periodLib.toRupees(grossMinor, x.cur), gst_rate: rate }] }, buyer);
  const heads = billTax.billHeads(x, bill, x.cur);
  return { heads, split: billTax.billInputTax(x, heads) };
}

/** two minor-unit figures within a cent or two of each other (the sale's lines were rounded one by one, the refund once): compared as money values, no arithmetic of our own */
function near(M, cur, minorA, minorB) {
  return M.lessThanMoney(M.absMoney(M.minusMoney(M.makeMinor(minorA, cur), M.makeMinor(minorB, cur))), M.makeMinor(2, cur));
}

/** does this split give back the tax the sale carried? an IGST sale is matched on the whole tax (the one head it carried), any other on every head */
function carriesSale(x, trial, sale) {
  const M = require('./money'), toMinor = (major) => M.toMinor(major, x.cur), heads = Object.keys(sale.tax_by_head);
  if (sale.igst_only) return near(M, x.cur, toMinor(trial.heads.tax), sale.tax_by_head.igst);
  return heads.every((head) => near(M, x.cur, toMinor(trial.split[head] || 0), sale.tax_by_head[head]));
}

/** every pack rate above nothing (the menu in force on the sale's day) whose split of the sale's gross gives the sale's own tax: the door takes the first (it also holds the rate the owner typed against it), the picker only a SOLE one */
function ratesCarrying(x, given, sale) {
  return require('./books-manual-bill-tax').packRatesOf(x, sale.day || given.date).filter((rate) => rate > 0).filter((rate) => carriesSale(x, splitOf(x, Object.assign({}, given, { grossMinor: sale.gross_minor, sale }), rate), sale));
}

/** the percent included that the sale itself carried: the pack's rate whose split of the sale's gross gives the sale's own tax; one of the pack's rates, or a refusal in words (null = the sale carried no tax) */
function rateOfSale(x, given, sale) {
  if (!Object.keys(sale.tax_by_head).length) return null;
  const found = ratesCarrying(x, given, sale)[0];
  if (found == null) throw refuse('The sale carries a tax that is not at a rate on the list, so its tax cannot be given back from here. Nothing was posted.');
  return found;
}

/** the one rate row the engine's return takes: the tax inside the gross, split by the engine's own splitter on the pack's heads → { taxable, rate, <head>: tax } */
async function taxedRow(x, given) {
  await requireCollects(x);
  return rowOf(x, given);
}
/** the rate row of a gross at a rate, with NO registration check (the caller says whether tax is collected): the sale door and the refund door share it */
function rowOf(x, given) {
  const { rate, sale } = given;
  const trial = splitOf(x, given, rate);
  const row = { rate, taxable: trial.heads.taxable };
  Object.keys(trial.split).forEach((head) => { if (Number(trial.split[head]) > 0) row[head] = Number(trial.split[head]); });
  if (sale && sale.igst_only) { delete row.cgst; delete row.sgst; row.igst = trial.heads.tax; } /* the sale was IGST: so is its return, whatever the customer's number says now (the engine's own whole tax, one head) */
  return row;
}

/** where the supply is: the owner's place, else the customer's number, else the shop's own state; and the shop's number: what the splitter needs → { shopNumber, place } */
async function placeOf(x, body) {
  const shopNumber = (await require('./books-manual-bill-tax').shopTaxFacts(x)).my_gstin; /* ACC-488: the one read of the shop's own number */
  const place = String(body.place_of_supply || '') || require('./tax-lines').stateOfGstin(shopNumber) || (x.s && x.s.country); /* IN: the customer's number says the state; none = the shop's own state unless the owner names the place */ // TODO(refund-door follow-up): use buyer-state.stateOfGstin
  return { shopNumber, place };
}

/** what the sale says about the refund: its gross caps it, its rate is the rate; → { rate, sale } */
async function saleTerms(x, body, party, given, options) {
  const { grossMinor, date, sourceRef } = given;
  const sale = await saleOf(x, party, String(body.against_ref), options);
  if (!(options && options.allowOwing)) await refuseIfCredited(x, sale); /* options.allowOwing: a credit note may name a sale that still owes (it reduces what is to collect); a bank refund may not */
  await require('../db').withEntity(x.entity, (handle) => refundCap.refuseAbove(handle, x.entity, sale, grossMinor, sourceRef, options && options.allowOwing ? 'credit note' : 'refund')); /* the ONE cap: the sale's gross less every earlier bank refund against it (this one included in the words) */
  const rate = rateOfSale(x, given, sale), said = rateOf(x, body, sale.day || date);
  if (said != null && said !== rate) throw refuse('The rate you gave (' + said + '%) is not the one the sale carried (' + (rate == null ? 'none' : rate + '%') + '). Nothing was posted.');
  return { rate, sale };
}

/** ⭐ a sale that already has a CREDIT NOTE is not returned a second time from the bank (the note already took the sales and the tax back; the customer's credit is paid back with a payment, books-pay-side refundEvent): refused in words, 23 Dec 2026, critic condition 3 */
async function refuseIfCredited(x, sale) {
  const credited = (await require('../db').withEntity(x.entity, (handle) => refundCap.creditedOnSales(handle, x.entity, [sale.sale_ref])))[sale.sale_ref];
  if (credited > 0) throw refuse('This sale already has a credit note, which took its sales and its tax back. Pay the customer the credit instead of returning the sale again. Nothing was posted.', 'REFUND_SALE_CREDITED');
}

/** Athi 13 Dec 2026: a refund paid from the bank names the sale it returns, in EVERY country (the cap records and limits only a named sale; cb-country: IN Rule 53(1A), NZ credit notes identify the supply). The ONE place the rule lives. */
const NAME_THE_SALE = 'Choose the sale this refund is for, or credit the customer\'s account with a credit note. Nothing was posted.';
function requireSale(body) {
  if (!body.against_ref) throw refuse(NAME_THE_SALE, 'REFUND_NEEDS_SALE');
}

/** the note posted() turns into the marker row: the RESOLVED sale, its gross, this refund's amount and its source_ref (a refund with no client_ref cannot be linked, so it is asked for) */
function refundNote(event, sale, minor) {
  if (!event.source_ref) throw askQuestion('A reference (client_ref) is needed for a refund against a sale, so a second tap never refunds twice.');
  return { sale_ref: sale.sale_ref, gross_minor: sale.gross_minor, currency: sale.currency, shown: sale.shown, minor, source_ref: event.source_ref };
}

/**
 * bankSalesReturn(x, body, helpers) → { ev, meta }: the engine's `return` event for money that left the bank to a customer.
 *   body { amount (the gross, major units), party_id, tax_rate?, against_ref?, paid_from? (the bank, card or UPI account it left, by mode or ledger code; absent = the main bank), place_of_supply?, date?, narration?, client_ref? }
 */
async function bankSalesReturn(x, body, helpers) {
  const { own: ownerEvent, narr, sourceRef, modeOf } = helpers;
  if (body.supplier) throw refuse('A refund from a supplier is not a sales return. Pick a customer.');
  const party = String(body.party_id || body.party || '');
  const customer = await customerOf(x, party);
  requireSale(body); /* after the customer, so a stranger or a supplier is told that first */
  const grossMinor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much was paid back?' });
  const date = periodLib.dateOf(body, 'date', periodLib.today(x.s));
  const where = await placeOf(x, body), given = { grossMinor, customer, date, sourceRef: sourceRef('bank_sales_return', body), shopNumber: where.shopNumber, place: where.place };
  const terms = await saleTerms(x, body, party, given);
  const rate = terms.rate;
  const row = rate ? await taxedRow(x, Object.assign({ rate, sale: terms.sale }, given)) : { taxable: periodLib.toRupees(grossMinor, x.cur) };
  const named = (await require('../db').withEntity(x.entity, (handle) => Store.partyNames(handle, x.entity, [party])))[party]; /* the engine's refund return has no party line, so the customer is in the narration */
  const paidFrom = await require('./books-pay-account').bankEndOf(x, body, 'paid_from', modeOf); /* FIN-222: the statement's own account, never always the main bank */
  const event = ownerEvent(x, { type: 'return', party, by_rate: [row], refund: { [paidFrom]: periodLib.toRupees(grossMinor, x.cur) }, date, currency: x.cur, narration: narr(body, 'Refund to ' + (named || 'a customer') + ', a sales return'), source_ref: sourceRef('bank_sales_return', body) });
  const note = !rate ? 'No tax was given back: the refund is entered with no tax.' : 'The sale is returned: its sales and the tax collected on it both fall.';
  const refund_of = refundNote(event, terms.sale, grossMinor); /* the sale this refund returns: posted() records it in the posting transaction */
  return { ev: Object.assign(event, { owner: false }), meta: { flag: note }, refund_of }; /* a sale takes the Sales series, as the till's own return does */
}

/** a pack that splits its tax over several heads (India): its kinds are 'gst_<rate>' and its supply is intra or inter; a one-head pack's taxed kind is 'taxable' */
const severalHeads = (x) => (require('./books').packOf(x.s).taxHeads || []).length > 1;
/** the rate an invoice line carries (GstRt, blank = 0); NaN when it is not a number */
const lineRateOf = (item) => Number(item && item.GstRt != null && item.GstRt !== '' ? item.GstRt : 0);

/** the word a rate-0 invoice line is filed under: several heads (India) the ONE non-GST reader (gst-returns zeroWordOf: nil · exempt · non_gst); a one-head pack the stated kind gst_free when its pack has it. null when the line names none */
function zeroWordOf(x, invoice, item, at) {
  if (severalHeads(x)) return require('./gst-returns').zeroWordOf(invoice, item, at);
  const stated = ((invoice._cb && invoice._cb.kinds) || []).find((one) => one && one.line === at && one.kind === 'gst_free');
  return stated && require('./books').packOf(x.s).tax.supplyKinds && require('./books').packOf(x.s).tax.supplyKinds.gst_free ? 'gst_free' : null;
}

/** a TAXED sale's kind: exactly ONE pack rate carries its tax (two can both land within the tolerance on a small gross), and every invoice line known is at that rate; India 'gst_<rate>', a one-head pack 'taxable'; else null */
function taxedKindOf(x, given, sale, rates) {
  if (!sale.day) return null; /* the rate menu of an unknown day cannot be judged */
  const carrying = ratesCarrying(x, given, sale);
  if (carrying.length !== 1 || (rates && rates.some((rate) => rate !== carrying[0]))) return null;
  return severalHeads(x) ? 'gst_' + carrying[0] : 'taxable';
}

/** a TAX-LESS sale's kind: its invoice lines are known, none carries a rate, and every line is filed under the same word; else null */
function zeroKindOf(x, invoice, lines, rates) {
  if (!lines || rates.some((rate) => rate > 0)) return null;
  const words = lines.map((item, at) => zeroWordOf(x, invoice, item, at));
  return words[0] && words.every((word) => word === words[0]) ? words[0] : null;
}

/** kindOfSale(x, given, sale, invoice?) → the ORIGINAL sale's tax kind, or null (never guessed: the engine then refuses) */
function kindOfSale(x, given, sale, invoice) {
  const lines = invoice && Array.isArray(invoice.ItemList) && invoice.ItemList.length ? invoice.ItemList : null, rates = lines && lines.map(lineRateOf);
  if (rates && rates.some((rate) => !Number.isFinite(rate))) return null;
  return Object.keys(sale.tax_by_head).length ? taxedKindOf(x, given, sale, rates) : zeroKindOf(x, invoice, lines, rates);
}

/** the supply of a taxed sale of a several-head pack, from the heads it carried (IGST alone = inter, else intra); null for every other sale */
const supplyOfSale = (x, sale) => (severalHeads(x) && Object.keys(sale.tax_by_head).length ? (sale.igst_only ? 'inter' : 'intra') : null);

/**
 * factsOfSales(x, handle, named) → { lower-cased ref: { kind, supply, gross_minor, day } }: what the refund picker hands the engine as the sale (bank-entry.resolve sale). Read through salesOf, the SAME reader the door posts by,
 * so the page and the post cannot disagree. kind null = it cannot be read: the engine refuses. TRIPS: salesOf's three, one invoicesOfChits, one shop number: five whatever the page size.
 */
async function factsOfSales(x, handle, named) {
  const sales = await salesOf(x, handle, named);
  const invoices = await require('./books-sale-read').invoicesOfChits(handle, x.entity, sales.filter((sale) => hasGross(sale) && UUID.test(String(sale.ref))).map((sale) => sale.ref));
  const where = await placeOf(x, {}), given = { customer: { gstin: null }, shopNumber: where.shopNumber, place: where.place, date: periodLib.today(x.s) }; /* the whole tax is judged, never the customer's number */
  const facts = {};
  sales.forEach((sale) => {
    const readable = hasGross(sale);
    facts[sale.sale_ref] = { kind: readable ? kindOfSale(x, given, sale, invoices[sale.sale_ref]) : null, supply: readable ? supplyOfSale(x, sale) : null, gross_minor: readable ? sale.gross_minor : null, day: sale.day };
  });
  return facts;
}

/** the kinds only the Bank page sends: not listed in the 'What happened?' question (no person types them) */
const BANK_ONLY_KINDS = ['bank_expense_supplier', 'bank_sale', 'bank_sales_return', 'bank_customer_sale', 'pay_run', 'staff_payment'];

module.exports = { bankSalesReturn, rowOf, customerOf, saleOf, saleTerms, taxedRow, placeOf, refundNote, salesOf, factsOfSales, kindOfSale, ANSWER_OF_KIND, BANK_ONLY_KINDS };
