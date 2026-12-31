// @stage tested
// @stage-note FIN-116: a bank line's own tax answer (the figure the Bank sheet already split), split out of lib/books-manual.js, behaviour unchanged.
'use strict';
/**
 * lib/books-bank-tax.js — a bank line's own tax answer on a hand-keyed expense
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      bankSaleEvent (W-56: card takings paid into the bank, as the walkin_day sales event; the figures are the sheet's own) · a bank line's tax answer on a hand-keyed expense: the checks (single tax head, registered shop, tax invoice, tax within net) and the refusals beside a bill; it works out no tax.
 * CALLED BY lib/books-manual.js (BUILD.expense · eventOf)
 * FLOW      expense body with input_tax_minor ──▶ refuseBankKeysBeside ──▶ withBankTax ──▶ bankLineTax (pack head · registration · requireTaxInvoice) ──▶ the engine's input_tax
 * CARD 14-accounting/ledger-accounts-day-book-entries-reverse
 */
const books = require('./books');
const periodLib = require('./books-period');
const { diffMinor, percentMinor, signMinor, isZeroMinor } = require('./books-money-ops'); /* the books' one minor-unit door (CUR-1): differences, signs, percent of an amount */

const badRequest = periodLib.ask; /* the books' one input question */
const refuse = periodLib.refuse; /* the books' one refusal in words */
/**
 * ⭐ FIN-116 — A BANK LINE'S OWN TAX ANSWER. The Bank sheet posts a bank charge as an `expense` whose figure it has already split: `amount` (or `amount_minor`) is the NET and
 * `input_tax_minor` is the tax INSIDE the bank figure (a whole, positive number of minor units, a JSON number). ONE calculation: this door splits and works out nothing — the figure
 * is posted as sent, as the engine's `input_tax` on the pack's one tax head, and the engine's own `expense` composes Dr class (net) + Dr input tax · Cr what paid it (gross).
 * Refused in words, never guessed: a bill, a supplier or a blocked-credit answer beside it (that is the bill path's own tax), a figure that is not a positive whole number, a pack with
 * no single tax head, a shop not known to be registered for its tax, tax above the net. → { input_tax, flag }
 */
/** the tax figure as sent: a whole, positive number of minor units, a JSON number */
const wholeTaxOf = (body) => {
  const taxMinor = body.input_tax_minor;
  if (typeof taxMinor !== 'number' || !Number.isSafeInteger(taxMinor) || taxMinor <= 0) throw badRequest('The tax inside the bank figure (input_tax_minor) must be a whole number of minor units above nothing.');
  return taxMinor;
};
/** the pack's one tax head that has a credit ledger to claim on; anything else is refused in words */
function creditHeadOf(x) {
  const pack = books.packOf(x.s);
  if (pack.fallback || !Array.isArray(pack.taxHeads) || pack.taxHeads.length !== 1) throw refuse("This shop's country has no single tax to claim on a bank line, so the tax is not posted. Nothing was posted.");
  const head = pack.taxHeads[0];
  const inputLedger = pack.taxLedgers && pack.taxLedgers[head] && pack.taxLedgers[head].input;
  if (!inputLedger) throw refuse('This country gives no tax credit ledger to claim on a bank line (the tax is part of the cost): record the whole bank figure as the expense, with no tax. Nothing was posted.'); /* the engine's expense drops a tax line that lands on the class ledger itself: it would post short */
  return head;
}
async function bankLineTax(x, body, netMinor) {
  const taxMinor = wholeTaxOf(body);
  const head = creditHeadOf(x);
  await requireRegistered(x);
  refuseTaxOverNet(taxMinor, netMinor, x.cur);
  requireTaxInvoice(x, body, [netMinor, taxMinor]);
  return { input_tax: { [head]: periodLib.toRupees(taxMinor, x.cur) }, flag: 'The tax is the figure the bank line gave; the books post it as sent and work out nothing.' };
}
/**
 * B5-03 on the server: a credit on a bank line that the pack says needs a TAX INVOICE (AU: more than A$82.50 incl. GST, GST Act 1999 s.29-80(1) with GST Regulations 2019 reg 29-80.01; held when the return is given, s.29-10(3): the pack row, confirmed against the legislation text by cb-country 2 Dec 2026) is claimed only when the person says they hold it
 * (`tax_invoice: 'held'`, which keeps the owner's mark). FW5-02: a remembered or guessed line sends `'not_asked'`: it posts with no mark, so the pack's creditWaits holds the credit out of the return until it is confirmed. The threshold is the pack's own `taxInvoice(gross)` answer, never a number here. The paper itself is the person's word: nothing on the wire proves it. Below the
 * threshold the key may be left out; 'none' beside a tax figure contradicts it (no invoice, no credit: send the whole figure as the expense, without input_tax_minor).
 */
/** the person's word on the paper: 'held', 'none' or left out; 'none' beside a tax figure is refused */
function taxInvoiceWord(body) {
  const word = body.tax_invoice;
  if (word !== undefined && !require('./books-tax-invoice-mark').BANK_LINE_WORDS.includes(word)) throw badRequest("tax_invoice is 'held' (you hold the tax invoice), 'not_asked' (nobody was asked: the credit waits until you confirm) or 'none'.");
  if (word === 'none') throw refuse('With no tax invoice there is no tax credit: record the whole bank figure as the expense, with no input_tax_minor. Nothing was posted.');
  return word;
}
/* the pack's tax-invoice answer for a gross (taxInvoiceOn) lives in lib/tax-credit-rule.js: ONE decision for every door that claims a purchase credit */
const { taxInvoiceOn } = require('./tax-credit-rule');
/** the pack's own answer for this gross (never a number here); null when the pack has none */
function taxInvoiceRule(x, partsMinor) {
  const pack = require('./country').packFor(x.s && x.s.country);
  const cash = require('./books-cashflow');
  const gross = require('./money').sum(partsMinor.map((minor) => ({ amount: cash.fromMinor(minor, x.cur), currency: x.cur }))); /* the value type's own sum: one currency, a mismatch is refused */
  return taxInvoiceOn(pack, cash.toMinor(gross.amount, x.cur));
}
function requireTaxInvoice(x, body, partsMinor) {
  const word = taxInvoiceWord(body);
  const rule = taxInvoiceRule(x, partsMinor);
  if (rule && rule.required && word !== 'held' && word !== 'not_asked')
    throw refuse("At this amount the tax credit needs the supplier's tax invoice. Say you hold it (tax_invoice: 'held'), say it was not asked (tax_invoice: 'not_asked': the credit waits until you confirm), or record the whole bank figure as the expense with no tax. Nothing was posted.");
}
/** the shop's registration, from the ONE reader (country-setup.registrationOfShop): composition and unregistered shops claim no credit; unknown stays unknown, never read as registered or as not */
async function requireRegistered(x) {
  const answer = await require('./country-setup').registrationOfShop(x.entity);
  if (answer === 'regular') return;
  const word = require('./tax-shelf').taxWordOf(x.s && x.s.country);
  if (answer === 'composition' || answer === 'unregistered') throw refuse('This shop is not registered to claim ' + word + ' credit, so the ' + word + ' on a bank line cannot be posted as credit. Nothing was posted.');
  throw refuse('Nobody has said whether this shop is registered for ' + word + '. Say so in Settings, Country setup, then record this again. Nothing was posted.');
}
/** BB-P1-3: the body of a bank line paid to a NAMED supplier, ready for the expense's own builder: the supplier is asked for (an id) and taken off the body (the expense would post it on credit); a bill or a blocked-credit answer is refused */
function supplierPaid(body, ask) {
  const supplier = ask(body.supplier || body.party_id, 'Which supplier?');
  if (body.bill != null || body.blocked_credit || body.claim_credit != null) throw refuse('A bank line carries its own tax figure: send input_tax_minor without a bill or a blocked-credit answer.');
  return { supplier, body: Object.assign({}, body, { supplier: undefined, party_id: undefined, not_this_bill: undefined }) }; /* not_this_bill is read by the open-bill ask, not by the expense builder */
}
/** BB-P1-3: the event of a bank line paid to a NAMED supplier, from the expense's own builder (`buildExpense`, one calculation): ONE plain expense entry (Dr class + tax input / Cr bank) after the open-bill ask: no open bill = a bank expense, a matching open bill is asked and paid by POST /payments (30 Nov 2026 ruling) */
async function bankExpenseSupplier(x, body, buildExpense, ask) {
  const named = supplierPaid(body, ask);
  const built = await buildExpense(x, named.body);
  const ev = built.ev; /* RULING 30 Nov 2026 (Xero Spend money / QuickBooks Expense): a bank line to a named supplier with NO open bill is ONE plain expense, Dr class (+ tax input when registered) / Cr bank; a matching open bill is asked below and paid through POST /payments (Dr payables / Cr bank), never posted here as a second expense */
  /* the ask reads the supplier's open bills from the store, which needs a REAL handle (a null one was a 500 on every named-supplier line: bizbank-new-1); the preview rides the same handle */
  const answer = await require('../db').withEntity(x.entity, (handle) => require('./bank-pay-needs').askIfSupplierBill(handle, x.entity, { party: named.supplier, gross_minor: grossMinorOf(x, ev), currency: x.cur, not_this_bill: body.not_this_bill, preview: () => require('./books').previewEntry(handle, x.entity, ev) })); /* BB-P1-3: the ONE ask, the same finder as POST /payments */
  if (answer.skipped.length) ev.narration = (ev.narration ? ev.narration + ' · ' : '') + 'Owner said: not the open bill ' + answer.skipped.join(', ');
  return { ev, meta: built.meta };
}
/** the line's gross in minor units, read from the BUILT event (the net the builder took plus the tax inside it): no second calculation */
function grossMinorOf(x, ev) {
  const cash = require('./books-cashflow');
  const parts = Object.keys(ev.input_tax || {}).map((head) => cash.toMinor(ev.input_tax[head], x.cur)).concat([cash.toMinor(ev.amount, x.cur)]);
  return require('./books-money-ops').sumMinor(parts, x.cur); /* the one summing door (ACC-206): the net and the tax inside it */
}
/** a bank line's tax is its own: beside a bill, a supplier or a blocked-credit answer it is refused, never ignored */
function refuseBesideBill(body, kind) {
  const named = kind !== 'bank_expense_supplier' && (body.supplier || body.party_id); /* BB-P1-3: the bank line for a named supplier is its own kind; on a plain expense a supplier is a credit purchase */
  if (body.bill != null || named || body.blocked_credit || body.claim_credit != null)
    throw refuse('A bank line carries its own tax figure: send input_tax_minor without a bill, a supplier or a blocked-credit answer. To keep the supplier on a bank line, send kind bank_expense_supplier.');
}
/** a whole number of minor units above nothing */
const isWholeAbove0 = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
/** the pack's one tax head, refused in words when the country has none or no output ledger for it */
function outputHeadOf(pack) {
  if (pack.fallback || !Array.isArray(pack.taxHeads) || pack.taxHeads.length !== 1) throw refuse("This shop's country has no single tax to collect on a bank line, so the tax is not posted. Nothing was posted.");
  const head = pack.taxHeads[0];
  if (!(pack.taxLedgers && pack.taxLedgers[head] && pack.taxLedgers[head].output)) throw refuse('This country gives no output tax ledger for a bank line. Nothing was posted.');
  return head;
}
/**
 * l16-bankmatch-fix (BNK-new-6): the MIRROR for money IN. A bank line coded to an income class carries its own OUTPUT tax: `amount` is the NET and `output_tax_minor` the tax collected INSIDE the bank
 * figure, both the Bank sheet's own split. The engine's other_income composes Dr where it came in (gross) · Cr the class (net) · Cr output tax. No tax invoice is asked (it is the shop that issues one),
 * but the shop must be REGISTERED (regular): an unregistered shop collects no tax. Refused in words, never guessed: not a whole positive number, no single tax head, no output ledger, tax above the net.
 */
async function outputTaxOf(x, body, netMinor) {
  const taxMinor = body.output_tax_minor;
  if (!isWholeAbove0(taxMinor)) throw badRequest('The tax inside the bank figure (output_tax_minor) must be a whole number of minor units above nothing.');
  const head = outputHeadOf(books.packOf(x.s));
  await requireRegistered(x);
  refuseTaxOverNet(taxMinor, netMinor, x.cur);
  return { head, tax: periodLib.toRupees(taxMinor, x.cur), minor: taxMinor };
}
/** the heads each supply of a STATE-split pack (supply 'state': India) may carry: the same two answers tax.lineHeads gives (CGST + SGST within the state, IGST across); any other head (cess) is refused */
const SUPPLY_HEADS = { intra: ['cgst', 'sgst'], inter: ['igst'] };
/** a supply's heads as the words print them (CGST + SGST): read off SUPPLY_HEADS, so the sentences below name no country's tax */
const headWords = (supply, joiner) => SUPPLY_HEADS[supply].map((head) => head.toUpperCase()).join(joiner);
/** a several-head pack's output tax keys, read and checked as sent: the heads { cgst, sgst } or { igst } in whole positive minor units, the buyer's place of supply (two digits, a state code the profile knows) */
function ratedKeysOf(body) {
  const sent = body.output_tax_heads_minor;
  if (!sent || typeof sent !== 'object' || Array.isArray(sent) || !Object.keys(sent).length) throw refuse("This country's output tax goes by head: send output_tax_heads_minor ({ cgst, sgst } or { igst }, the heads the Bank sheet showed) beside output_tax_minor. Nothing was posted.");
  Object.keys(sent).forEach((head) => {
    if (!isWholeAbove0(sent[head])) throw badRequest('The tax of each head (output_tax_heads_minor.' + head + ') must be a whole number of minor units above nothing.');
  });
  return sent;
}
/** the shop's own state code from its one tax number on file, '' when the number names no state this country knows (never defaulted): buyer-state.shopStateOf is the ONE reading */
async function shopStateOf(x) {
  return require('./buyer-state').shopStateOf(await require('./country-setup').shopTaxNumber(x.entity)) || '';
}
/**
 * the supply of a bank line's money in, from ONE place of supply (buyer-state.placeOfSupplyOf, Athi 13 Dec 2026, which reverses the "asked, never assumed" rule: a bank line has no customer, so a place the owner did not name is the SHOP's state, tagged assumed
 * and kept with the entry) and ONE reader of the supply (tax.supplyType). A place the sender named that is no state is refused in words, never swapped for the shop's; the sender's source and assumed are never read. → { supply, place: { state, source, assumed } }
 */
async function supplyOf(x, body) {
  const states = require('./buyer-state'), given = states.givenPlaceOf(body.place_of_supply);
  const shopState = await shopStateOf(x);
  if (!shopState) throw refuse("This shop's own tax number is not on file in a form that names its state, so the state of the sale cannot be told. Add it in Settings, Country setup, then record this again. Nothing was posted.");
  const place = states.placeOfSupplyOf({ given, shopState });
  if (!place) throw refuse('The place of supply (' + given + ') is not a state code this country knows (two digits, for example 27). Nothing was posted.');
  return { supply: require('./tax').supplyType(shopState, place.state), place };
}
/** the heads of one supply as the pack allows them (CGST + SGST equal inside the state, IGST across), each with an output ledger; any other head, a missing one or unequal halves is refused in words */
function headsOfSupply(heads, supply, pack) {
  const allowed = SUPPLY_HEADS[supply],
    where = supply === 'intra' ? 'inside' : 'across';
  Object.keys(heads).forEach((head) => {
    if (allowed.indexOf(head) < 0 || !(pack.taxLedgers[head] && pack.taxLedgers[head].output)) throw refuse('A sale ' + where + ' the state carries ' + allowed.join(' + ').toUpperCase() + ' only, not ' + head.toUpperCase() + '. Nothing was posted.');
  });
  if (allowed.some((head) => heads[head] === undefined)) throw refuse('A sale ' + where + ' the state needs ' + allowed.join(' and ').toUpperCase() + '. Nothing was posted.');
  if (supply === 'intra' && heads.cgst !== heads.sgst) throw refuse(headWords('intra', ' and ') + ' are two equal halves of the tax; these are not equal. Nothing was posted.');
  return allowed;
}
/**
 * IN-new-5 (Athi 14 Dec, rule 2): a bank income with tax is asked its RATE before it is saved, so the return can group it by place and rate; a missing or unusable one asks in words and nothing is posted. The rate is the owner's word, never worked out from the figures. → the rate as a number above 0 and at most 100
 */
function rateAskedOf(x, body) {
  const word = require('./tax-shelf').taxWordOf(x.s && x.s.country);
  const sent = body.tax_rate;
  const figure = typeof sent === 'string' && sent.trim() !== '' ? Number(sent) : sent;
  if (typeof figure !== 'number' || !Number.isFinite(figure) || figure <= 0 || figure > 100) throw badRequest('What is the ' + word + ' rate of this income, for example 18? It is needed to put the income in the return. Nothing was posted.');
  return figure;
}
/** the whole tax of a several-head pack's bank line: the pack must split by state and carry its ledgers; the figure a whole number above nothing */
function ratedTotalOf(x, body, pack) {
  if (!require('./tax-lines').splitsByState(x.s && x.s.country) || !pack.taxLedgers) throw refuse("This shop's country has no state rule to split the tax on a bank line, so the tax is not posted. Nothing was posted.");
  if (!isWholeAbove0(body.output_tax_minor)) throw badRequest('The tax inside the bank figure (output_tax_minor) must be a whole number of minor units above nothing.');
  return body.output_tax_minor;
}
/** the heads must add up to the tax figure, and the tax must sit inside the net, in minor units */
function refuseUnfitTax(total, taxMinor, netMinor, currency) {
  if (!isZeroMinor(diffMinor(total, taxMinor, currency))) throw refuse('The heads (' + total + ') do not add up to the tax inside the bank figure (' + taxMinor + '), in minor units. Nothing was posted.');
  refuseTaxOverNet(taxMinor, netMinor, currency);
}
/** the tax inside a bank figure can never be more than the figure it is inside: the compare goes through the books' money door (the one minor-unit difference), not a bare `>` */
function refuseTaxOverNet(taxMinor, netMinor, currency) {
  if (signMinor(diffMinor(taxMinor, netMinor, currency)) > 0) throw refuse('The tax (' + taxMinor + ') is more than the amount it is inside (' + netMinor + '), in minor units. Nothing was posted.');
}
/** the rate the owner states must fit the tax the heads post, within the pack's own tolerance (pack-words.returnRulesFor: our own check, not a legal one); a rate that does not fit would file the income in the wrong rate row. A check only: nothing is worked out or changed. A pack with no rule here refuses the rate rather than use another country's number. */
function refuseRateThatDoesNotFit(rate, taxMinor, netMinor, currency, pack) {
  const rules = require('./pack-words').returnRulesFor(pack);
  if (!rules) throw refuse("This shop's country has no rate check for a bank income, so a tax rate cannot be taken here. Nothing was posted.");
  const gap = Math.abs(diffMinor(percentMinor(netMinor, rate, currency), taxMinor, currency));
  if (signMinor(diffMinor(gap, rules.rate_check_tolerance_minor, currency)) > 0) throw badRequest(rules.rateCheckWords(rate));
}
/**
 * IN-new-4: money IN on a pack with several tax heads (India). The door still works out NO tax: it posts the heads the engine's tax record gave (output_tax_heads_minor), and CHECKS them: the pack splits by state, the shop is registered,
 * the heads are the ones the supply allows (CGST + SGST equal within the state, IGST across), they sum EXACTLY to output_tax_minor, and the tax is within the net. The supply is tax.supplyType(shop state, place_of_supply); an unknown one asks.
 * Limits, said: ONE shop tax number (a shop with numbers in several states is not told apart here); the door is rate-blind (it posts the figure sent, as the single-head door does). → { tax: { head: major }, minor }
 */
async function ratedOutputTaxOf(x, body, netMinor, pack) {
  const taxMinor = ratedTotalOf(x, body, pack);
  const sent = ratedKeysOf(body);
  await requireRegistered(x);
  const rate = rateAskedOf(x, body);
  const { supply, place } = await supplyOf(x, body);
  const allowed = headsOfSupply(sent, supply, pack),
    total = require('./books-money-ops').sumMinor(allowed.map((head) => sent[head]), x.cur);
  refuseUnfitTax(total, taxMinor, netMinor, x.cur);
  refuseRateThatDoesNotFit(rate, taxMinor, netMinor, x.cur, pack);
  const headsMajor = {};
  allowed.forEach((head) => { headsMajor[head] = periodLib.toRupees(sent[head], x.cur); });
  return { tax: Object.assign(headsMajor, { rate }), minor: taxMinor, place };
}
/** W-56: the checked output tax of a bank line as { head, tax (major), minor }, for a kind that places it itself (bank_sale: a sales row); withBankOutputTax is the same check placed on other_income */
async function withBankOutputTax(x, body, netMinor, event, meta) {
  const pack = books.packOf(x.s);
  if (!pack.fallback && Array.isArray(pack.taxHeads) && pack.taxHeads.length > 1) {
    const rated = await ratedOutputTaxOf(x, body, netMinor, pack); /* IN-new-4: a pack with several heads takes the heads the engine gave */
    event.output_tax = rated.tax;
    event.place_of_supply = rated.place; /* L1-INV-POS: kept with the entry (place-of-supply-tag), returned in the answer */
    return Object.assign(meta, { place_of_supply: rated.place, flag: 'The tax is the figure the bank line gave, by head; the books post it as sent and work out nothing.' });
  }
  if (body.output_tax_heads_minor !== undefined) throw refuse("This country has a single tax: send output_tax_minor alone, not output_tax_heads_minor. Nothing was posted.");
  const checked = await outputTaxOf(x, body, netMinor);
  event.output_tax = { [checked.head]: checked.tax };
  Object.assign(meta, { flag: 'The tax is the figure the bank line gave; the books post it as sent and work out nothing.' });
}
/** a bank line's tax answer lands on the expense event: the figure as sent on the pack's head, the credit marked claimed */
async function withBankTax(x, body, netMinor, event, meta) {
  const bank = await bankLineTax(x, body, netMinor);
  event.input_tax = bank.input_tax;
  Object.assign(meta, { credit: 'claimed', flag: bank.flag });
}
/**
 * BB-04: a CARD SETTLEMENT that arrived net of the acquirer's fee, as ONE contra { from: 'card', to: 'bank', amount (what the bank got), fee, fee_tax_minor?, fee_currency? }. `fee` is the fee NET of its tax, in the shop's currency's
 * major units, and must be a whole number of minor units above nothing; `fee_tax_minor` is the tax INSIDE the fee (the Bank sheet's own split, checked by the one bankLineTax: single head, registered, tax invoice, tax within the fee);
 * `fee_currency` if sent must be the entry's. The engine's contra composes Dr to (net) · Dr bank charges (fee) · Dr input tax · Cr from (all of it). This door works out nothing. The gross card sales (amount + fee + tax) are the caller's figure.
 */
async function withContraFee(x, body, event, meta) {
  const feeAmount = body.fee;
  if (body.fee_currency !== undefined && body.fee_currency !== x.cur) throw badRequest('The fee (' + body.fee_currency + ') must be in the same currency as the entry (' + x.cur + ').');
  if (typeof feeAmount !== 'number' || !Number.isFinite(feeAmount)) throw badRequest('The card fee (fee) must be a number in the currency of the entry.');
  const feeMinor = periodLib.amountOf({ amount: feeAmount }, 'amount', x.cur, { ask: 'How much was the fee?' });
  if (!Number.isSafeInteger(feeMinor) || feeMinor <= 0) throw badRequest('The card fee (fee) must be an amount above nothing.');
  event.fee = periodLib.toRupees(feeMinor, x.cur);
  if (event.fee !== feeAmount) throw badRequest('The card fee (fee) has more decimals than ' + x.cur + ' has: send a whole number of its smallest unit.');
  if (body.fee_tax_minor === undefined) return;
  const bank = await bankLineTax(x, { input_tax_minor: body.fee_tax_minor, tax_invoice: body.tax_invoice }, feeMinor);
  event.fee_input_tax = bank.input_tax;
  Object.assign(meta, { credit: 'claimed', flag: bank.flag });
}
/** a card settlement's own keys: tax_invoice goes with fee_tax_minor, and its tax is fee_tax_minor only */
function refuseOfContraFee(body) {
  if (body.input_tax_minor !== undefined || body.output_tax_minor !== undefined) throw refuse('A card settlement carries its tax as fee_tax_minor only.');
  if (body.tax_invoice !== undefined && body.fee_tax_minor === undefined) throw refuse('tax_invoice goes with fee_tax_minor (the tax inside the fee); alone it is refused, not ignored.');
}
/** the card-fee keys (fee, fee_tax_minor, fee_currency) belong to a card settlement recorded as a contra, and to each other; true when the entry is such a settlement and its own keys were checked */
function refuseFeeKeys(body, kind) {
  const hasFee = ['fee', 'fee_tax_minor', 'fee_currency'].some((key) => body[key] !== undefined);
  if (hasFee && kind !== 'contra') throw refuse('fee, fee_tax_minor and fee_currency are only for a card settlement recorded as a contra; this entry reads no such figure, so it is refused, not ignored.');
  if (kind === 'contra' && body.fee === undefined && hasFee) throw refuse('fee_tax_minor and fee_currency go with fee (the card fee); alone they are refused, not ignored.');
  if (kind !== 'contra' || body.fee === undefined) return false;
  refuseOfContraFee(body);
  return true;
}
/** the bank line's keys belong to an expense and to each other: beside a bill, on another kind, or `tax_invoice` without a tax figure they are refused, never ignored */
function refuseBankKeysBeside(body, kind) {
  if (body.supply_kind !== undefined && kind !== 'bank_sale') throw refuse('supply_kind says what kind of sale money from a bank line was; this entry reads no such answer, so it is refused, not ignored.');
  if (body.not_this_bill !== undefined && kind !== 'bank_expense_supplier') throw refuse('not_this_bill answers the open-bill question of a bank line paid to a named supplier; this entry reads no such key, so it is refused, not ignored.');
  if (refuseFeeKeys(body, kind)) return;
  refuseTaxKeysBeside(body, kind);
}
/** money in carries its tax as output_tax_minor alone: only for other income, and with no input tax key or tax_invoice beside it */
function refuseOutputKeys(kind, withInputKeys, body) {
  if (kind !== 'other_income' && body && body.output_tax_heads_minor !== undefined) throw refuse('output_tax_heads_minor is only for other income recorded from a bank line; this entry reads no such figure, so it is refused, not ignored.');
  if (kind !== 'other_income' && kind !== 'bank_sale') throw refuse('output_tax_minor is only for money in recorded from a bank line (other income or card takings as sales); this entry reads no such figure, so it is refused, not ignored.');
  if (withInputKeys) throw refuse('output_tax_minor is the tax collected on money in: it takes no input_tax_minor and no tax_invoice.');
}
/** the per-head tax keys go with output_tax_minor (the whole tax inside the bank figure); alone they are refused, not ignored */
function refuseLoneHeads(body) {
  if (body.output_tax_minor === undefined && body.output_tax_heads_minor !== undefined) throw refuse('output_tax_heads_minor goes with output_tax_minor (the whole tax inside the bank figure); alone it is refused, not ignored.');
}
/** the tax keys of a bank line (input_tax_minor, output_tax_minor, tax_invoice) belong to an expense or to money in, and to each other */
function refuseTaxKeysBeside(body, kind) {
  const hasIn = body.input_tax_minor !== undefined,
    hasOut = body.output_tax_minor !== undefined,
    hasWord = body.tax_invoice !== undefined;
  refuseLoneHeads(body);
  if (!hasIn && !hasOut && (!hasWord || kind === 'supplier_bill')) return; /* W-17: a keyed supplier bill carries the owner's word that the tax invoice is held (lib/books-manual-invoice) */
  if (hasOut) return refuseOutputKeys(kind, hasIn || hasWord, body);
  if (kind !== 'expense' && kind !== 'bank_expense_supplier') throw refuse('input_tax_minor and tax_invoice are only for an expense recorded from a bank line; this entry reads no such figure, so it is refused, not ignored.');
  if (!hasIn) throw refuse('tax_invoice goes with input_tax_minor (the bank line tax); alone it is refused, not ignored.');
  refuseBesideBill(body, kind);
}

/**
 * FIN-208 · card takings sent with no tax: never a silent sale without tax. Nobody said the registration → the one question for the shop. A shop that collects the tax must say it: the figure inside
 * the takings, or tax_rate "0" when there is none. A shop that does not collect goes on: the whole figure is sales. (A shop before b299 has no place to keep an answer: as before.)
 */
const saidNoTax = (body) => body.tax_rate !== undefined && body.tax_rate !== null && String(body.tax_rate).trim() === '0';
async function saidNoSaleTax(x, body) {
  const setup = require('./country-setup'), standing = require('./tax-facts').taxStandingOn({ answer: await setup.registrationOfShop(x.entity) });
  if (standing.ask) throw require('./books-manual-bill-tax').registrationQuestion(setup, x.s && x.s.country);
  if (standing.collects !== 'yes') return;
  outputHeadOf(books.packOf(x.s)); /* a country whose tax goes by head books its sales through the sale door: said in those words, also when the rate said is 0 */
  if (saidNoTax(body)) return;
  const word = require('./tax-shelf').taxWordOf(x.s && x.s.country);
  throw badRequest('This shop is registered for ' + word + '. Say the ' + word + ' inside these card takings, or say there is none. Nothing was posted.');
}
/**
 * a sale with no tax by its kind (GST-free, exported): the row names the kind, so it lands on that kind's own sales ledger and BAS box. Only where the pack offers a sale (bank.money_in); a kind the pack keeps no sales ledger for is refused.
 */
function untaxedRow(x, body, taxable) {
  const kind = String(body.supply_kind);
  const bank = books.packOf(x.s).bank || {}; /* which money-in answers this country offers is the pack's own word */
  if ((bank.money_in || []).indexOf('sale') < 0) throw refuse('A sale by its kind is not offered for this country yet. Nothing was posted.');
  if (body.output_tax_minor !== undefined) throw refuse('A sale of this kind carries no tax: send supply_kind or output_tax_minor, not both. Nothing was posted.');
  if (!(books.packOf(x.s).ledgers || []).some((one) => one && one.role === 'sales_' + kind)) throw refuse('This country keeps no sales ledger for that kind of sale. Nothing was posted.');
  return { taxable, rate: '0', kind };
}
/**
 * W-56: card or EFTPOS takings paid into the bank that were never recorded as sales: the engine's walk-in sales entry (the till's own rule: Dr the mode (gross) · Cr sales · Cr output tax), as a bank line's kind.
 * The figures are the bank sheet's own split (amount = the NET, output_tax_minor = the tax inside the bank figure, tax_rate = the rate it was worked at); nothing is worked out here. No output_tax_minor is asked about (saidNoSaleTax) unless the shop collects none (a shop that is
 * not registered): the whole figure is sales. A Sales voucher, so the auditor finds the sale in the sales and not in the journals.
 */
async function bankSaleEvent(x, body, helpers) {
  const { own: ownEvent, modeOf, narr, sourceRef } = helpers;
  const netMinor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much came in?' });
  const taxable = periodLib.toRupees(netMinor, x.cur);
  const row = body.supply_kind === undefined ? { taxable } : untaxedRow(x, body, taxable);
  let grossMinor = netMinor;
  if (body.output_tax_minor === undefined) {
    if (body.supply_kind === undefined) await saidNoSaleTax(x, body);
  } else {
    const checked = await outputTaxOf(x, body, netMinor);
    row[checked.head] = checked.tax;
    if (body.tax_rate !== undefined) row.rate = String(body.tax_rate);
    grossMinor = require('./books-money-ops').addMinor(netMinor, checked.minor, x.cur);
  }
  const into = await modeOf(x, body, 'into', body.how || 'bank');
  return {
    money_in: { account: books.packOf(x.s).chart.paymentModes[into] || into, minor: grossMinor, words: body.narration },
    ev: Object.assign(ownEvent(x, {
      type: 'walkin_day',
      modes: { [into]: periodLib.toRupees(grossMinor, x.cur) },
      by_rate: [row],
      date: periodLib.dateOf(body, 'date', periodLib.today(x.s)),
      currency: x.cur,
      narration: narr(body, 'Card takings paid into the bank, recorded as sales'),
      source_ref: sourceRef('bank_sale', body)
    }), { owner: false }), /* a SALE takes the Sales series the till's own walk-in entry takes (books.js voucherOf: only an owner-made entry is MJ): the auditor reads the sale in the sales numbers, not among journals */
    meta: {}
  };
}

module.exports = { refuseTaxOverNet, bankSaleEvent, bankExpenseSupplier, withContraFee, withBankTax, withBankOutputTax, outputTaxOf, refuseBankKeysBeside, requireRegistered, requireTaxInvoice };
