'use strict';
/**
 * lib/books-bank-return.js — A REFUND PAID TO A CUSTOMER FROM A BANK LINE, posted as a SALES RETURN (Athi, 4 Dec 2026; design docs/16-finance/DESIGN-BANK-REFUND-TO-CUSTOMER-2026-12-04.md; cb-critic GO + 5).
 * OWNER     cb-finance
 * RISK      money
 * OWNS      bankSalesReturn (the builder of POST /events and /preview kind bank_sales_return) · customerOf (the party must be one of the shop's customers; its tax number) · saleOf (the named sale, read from the books)
 * CALLED BY lib/books-manual.js BUILD.bank_sales_return · refund cap: lib/books-refund-cap.js (the ONE reader of already-refunded, 13 Dec 2026)
 * FLOW      amount (the GROSS the bank paid out) + party_id (the customer) + tax_rate (percent INCLUDED) or against_ref (the sale: its rate and its heads are read, never typed) → the ONE tax splitter
 *           (books-manual-bill-tax taxedInvoice) → heads → the engine's `return` event with refund { bank } (posting.js RULES.return: Dr sales returns per rate · Dr output tax back · Cr bank).
 *           Sales and the output tax both fall; no second path. A sale that still owes money is NOT refunded from the bank: its debtor would stay open (rule L13), so the customer's account is credited instead.
 * CARD      16-finance/README
 * Refused in words, nothing posted: no customer, a supplier or stranger, a rate the pack lacks, a rate from a shop that collects no tax, a sale not found or not this customer's, a sale still owing, a refund above the sale,
 * a rate that disagrees with the sale's, and (a pack with several tax heads: India) a taxed refund that names no sale (the credit note cites the original invoice; cb-country to confirm the section).
 */
const periodLib = require('./books-period');
const Store = require('./books-store');
const refundCap = require('./books-refund-cap');

const { ask: askQuestion, refuse } = periodLib;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** the id the Bank sheet's closed list (engines bank-entry whatIsThis) and this kind share: one list, guarded by the test */
const ANSWER_OF_KIND = { sales_return: 'bank_sales_return' };

/** the customer on the shop's own list → { gstin } (its tax number, or null); a stranger or a supplier is "Which customer?", never confirmed to exist */
async function customerOf(x, party) {
  if (!UUID.test(String(party || ''))) throw askQuestion('Which customer was the money paid back to? Pick one from your customers.');
  const found = await require('../db').withEntity(x.entity, async (handle) => {
    const listed = await Store.partyOn(handle, x.entity, String(party)); /* the ONE is-this-a-party-of-the-shop read (live rows only) */
    if (!listed.customer) return null;
    const row = ((await Store.parties(handle, x.entity, [String(party)])) || [])[0] || {};
    return { gstin: row.gstin || null };
  });
  if (!found) throw askQuestion('That is not one of your customers. A refund from a supplier is not a sales return: pick a customer.');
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

/** only a REGISTERED (regular) shop collected tax on the sale, so only it gives tax back: unregistered, composition, or nobody has said, is refused in words */
async function requireCollects(x) {
  const answer = await require('./country-setup').registrationOfShop(x.entity);
  if (answer === 'regular') return;
  const word = require('./tax-shelf').taxWordOf(x.s && x.s.country);
  throw refuse('This shop is not registered to collect ' + word + ', so there is no ' + word + ' to give back. Send the refund with no rate. Nothing was posted.');
}

/** the output-tax ledger roles of the pack's heads: { head: role } */
function outputRolesOf(pack) {
  const roles = {};
  (pack.taxHeads || []).forEach((head) => { if (pack.taxLedgers && pack.taxLedgers[head] && pack.taxLedgers[head].output) roles[head] = pack.taxLedgers[head].output; });
  return roles;
}

/**
 * the named sale, read from the books (never typed): { day, gross_minor, tax_by_head, igst_only } or a refusal in words. `ref` is the sale's chit id, or the entry id of a KEYED sale invoice (the Bank sheet sends chit_id || entry_id).
 * gross = what its debtor line carried (a credit-noted part is already out), tax = what its own posted lines carry per head; a sale that still owes money is refused (L13).
 */
async function saleOf(x, party, ref) {
  const pack = require('./books').packOf(x.s), roles = outputRolesOf(pack), codes = Object.keys(roles);
  const read = await require('../db').withEntity(x.entity, async (handle) => {
    const mine = await require('./books-bad-debt').saleOfParty(handle, x.entity, party, ref); /* the ONE naming of a sale among THIS customer's rows: a number, an entry id, a chit id */
    const heldBy = async (by, key) => (key ? (await Store.inputTaxOfChits(handle, x.entity, [key], codes.map((head) => roles[head]).concat(['debtors']), '0001-01-01', '9999-12-31', by))[String(key).toLowerCase()] : null) || {};
    let held = await heldBy('chit', UUID.test(String(mine.ref)) ? mine.ref : null);
    if (!(Number(held.debtors || 0) > 0)) held = await heldBy('entry', mine.entry_id); /* not a chit's sale: the entry of a keyed sale invoice */
    const day = mine.entry_id ? await Store.entryDayOf(handle, x.entity, mine.entry_id) : null; /* the sale's own posting day: its tax rate is the one in force then */
    return { held, open: mine.open, day, ref: mine.ref, items: mine.items };
  });
  const gross = Number(read.held.debtors || 0);
  if (!(gross > 0)) throw refuse('That sale is not in the books with an amount on file, so it cannot be returned from here. Nothing was posted.');
  if (read.open == null) throw refuse('That sale is not one of this customer\'s invoices, so it cannot be returned from here. Nothing was posted.'); /* another customer's sale (or none the customer holds) */
  if (Number.isSafeInteger(read.open) && read.open > 0) throw refuse("That sale still owes " + read.open + " (minor units): the customer has not paid it, so there is nothing to pay back. Credit the customer's account with a credit note instead. Nothing was posted.");
  const taxByHead = {};
  codes.forEach((head) => { const minor = -Number(read.held[roles[head]] || 0); if (minor > 0) taxByHead[head] = minor; });
  return { sale_ref: String(read.ref).toLowerCase(), currency: x.cur, shown: (handle) => require('./books-bill-ref').shownRef(handle, x.entity, read.items, read.ref), /* the sale's number as people read it (the one bill-ref reader) */ day: read.day, gross_minor: gross, tax_by_head: taxByHead, igst_only: Object.keys(taxByHead).length === 1 && !!taxByHead.igst };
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
  const bill = Object.assign({ supplier_gstin: given.shopNumber, supplier_name: 'Shop', price_includes_tax: true, date, lines: [{ name: 'Sales return', qty: 1, unit_price: periodLib.toRupees(grossMinor, x.cur), gst_rate: rate }] }, buyer);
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

/** the percent included that the sale itself carried: the pack's rate whose split of the sale's gross gives the sale's own tax; one of the pack's rates, or a refusal in words (null = the sale carried no tax) */
function rateOfSale(x, given, sale) {
  if (!Object.keys(sale.tax_by_head).length) return null;
  const found = require('./books-manual-bill-tax').packRatesOf(x, sale.day || given.date).filter((rate) => rate > 0).find((rate) => carriesSale(x, splitOf(x, Object.assign({}, given, { grossMinor: sale.gross_minor, sale }), rate), sale));
  if (found == null) throw refuse('The sale carries a tax that is not at a rate on the list, so its tax cannot be given back from here. Nothing was posted.');
  return found;
}

/** the one rate row the engine's return takes: the tax inside the gross, split by the engine's own splitter on the pack's heads → { taxable, rate, <head>: tax } */
async function taxedRow(x, given) {
  const { rate, sale } = given;
  await requireCollects(x);
  const trial = splitOf(x, given, rate);
  const row = { rate, taxable: trial.heads.taxable };
  Object.keys(trial.split).forEach((head) => { if (Number(trial.split[head]) > 0) row[head] = Number(trial.split[head]); });
  if (sale && sale.igst_only) { delete row.cgst; delete row.sgst; row.igst = trial.heads.tax; } /* the sale was IGST: so is its return, whatever the customer's number says now (the engine's own whole tax, one head) */
  return row;
}

/** where the supply is: the owner's place, else the customer's number, else the shop's own state; and the shop's number: what the splitter needs → { shopNumber, place } */
async function placeOf(x, body) {
  const shopNumber = (await require('./books-manual-bill-tax').shopTaxFacts(x)).my_gstin; /* ACC-488: the one read of the shop's own number */
  const place = String(body.place_of_supply || '') || require('./tax-lines').stateOfGstin(shopNumber) || (x.s && x.s.country); /* IN: the customer's number says the state; none = the shop's own state unless the owner names the place */
  return { shopNumber, place };
}

/** what the sale says about the refund: its gross caps it, its rate is the rate; → { rate, sale } (both null with no against_ref) */
async function saleTerms(x, body, party, given) {
  const { grossMinor, date, sourceRef } = given;
  if (!body.against_ref) return { rate: null, sale: null };
  const sale = await saleOf(x, party, String(body.against_ref));
  await require('../db').withEntity(x.entity, (handle) => refundCap.refuseAbove(handle, x.entity, sale, grossMinor, sourceRef)); /* the ONE cap: the sale's gross less every earlier bank refund against it (this one included in the words) */
  const rate = rateOfSale(x, given, sale), said = rateOf(x, body, sale.day || date);
  if (said != null && said !== rate) throw refuse('The rate you gave (' + said + '%) is not the one the sale carried (' + (rate == null ? 'none' : rate + '%') + '). Nothing was posted.');
  return { rate, sale };
}

/** a pack with several tax heads (India) gives tax back only against the sale it came from (the credit note cites the original invoice); one head may go on the rate alone, with a warning */
function refuseUnnamedSale(x, body, rate) {
  const several = (require('./books').packOf(x.s).taxHeads || []).length > 1;
  if (several && rate && !body.against_ref) throw refuse('A credit note for a taxed sale must name the sale it returns: send the sale (against_ref). Nothing was posted.');
}

/** the note posted() turns into the marker row: the RESOLVED sale, its gross, this refund's amount and its source_ref (a refund with no client_ref cannot be linked, so it is asked for) */
function refundNote(event, sale, minor) {
  if (!event.source_ref) throw askQuestion('A reference (client_ref) is needed for a refund against a sale, so a second tap never refunds twice.');
  return { sale_ref: sale.sale_ref, gross_minor: sale.gross_minor, currency: sale.currency, shown: sale.shown, minor, source_ref: event.source_ref };
}

/**
 * bankSalesReturn(x, body, helpers) → { ev, meta }: the engine's `return` event for money that left the bank to a customer.
 *   body { amount (the gross, major units), party_id, tax_rate?, against_ref?, place_of_supply?, date?, narration?, client_ref? }
 */
async function bankSalesReturn(x, body, helpers) {
  const { own: ownerEvent, narr, sourceRef } = helpers;
  if (body.supplier) throw refuse('A refund from a supplier is not a sales return. Pick a customer.');
  const party = String(body.party_id || body.party || '');
  const customer = await customerOf(x, party);
  const grossMinor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much was paid back?' });
  const date = periodLib.dateOf(body, 'date', periodLib.today(x.s));
  const where = await placeOf(x, body), given = { grossMinor, customer, date, sourceRef: sourceRef('bank_sales_return', body), shopNumber: where.shopNumber, place: where.place };
  const terms = await saleTerms(x, body, party, given);
  const rate = terms.rate != null ? terms.rate : rateOf(x, body, date);
  refuseUnnamedSale(x, body, rate);
  const row = rate ? await taxedRow(x, Object.assign({ rate, sale: terms.sale }, given)) : { taxable: periodLib.toRupees(grossMinor, x.cur) };
  const named = (await require('../db').withEntity(x.entity, (handle) => Store.partyNames(handle, x.entity, [party])))[party]; /* the engine's refund return has no party line, so the customer is in the narration */
  const event = ownerEvent(x, { type: 'return', party, by_rate: [row], refund: { bank: periodLib.toRupees(grossMinor, x.cur) }, date, currency: x.cur, narration: narr(body, 'Refund to ' + (named || 'a customer') + ', a sales return'), source_ref: sourceRef('bank_sales_return', body) });
  const note = !rate ? 'No tax was given back: the refund is entered with no tax.' : terms.sale ? 'The sale is returned: its sales and the tax collected on it both fall.' : 'The sale was not named, so its payment was not checked: the rate you gave is used.';
  const refund_of = terms.sale ? refundNote(event, terms.sale, grossMinor) : null; /* the sale this refund returns: posted() records it in the posting transaction */
  return { ev: Object.assign(event, { owner: false }), meta: { flag: note }, refund_of }; /* a sale takes the Sales series, as the till's own return does */
}

/** the kinds only the Bank page sends: not listed in the 'What happened?' question (no person types them) */
const BANK_ONLY_KINDS = ['bank_expense_supplier', 'bank_sale', 'bank_sales_return', 'pay_run'];

module.exports = { bankSalesReturn, customerOf, saleOf, ANSWER_OF_KIND, BANK_ONLY_KINDS };
