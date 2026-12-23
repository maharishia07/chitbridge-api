'use strict';
/**
 * lib/books-sale-credit-note.js — A CREDIT NOTE AGAINST A KEYED SALE INVOICE, FOR ALL OF IT OR PART (the owner, 23 Dec 2026: "fix the partial credit note gap"; Fable walk 7, picture 117: a typed A$2,200.00 invoice offered only "Reverse this entry").
 * OWNER     cb-accounting
 * RISK      money and tax: this file adds no tax figure; the one tax splitter (books-bank-return saleTerms/taxedRow) and the engine's `return` rule do all the arithmetic
 * OWNS      saleCreditNote (the builder of POST /preview and POST /events kind sale_credit_note) · refuseWhereNotKeyed (one door per party, and the packs whose typed returns are not read yet)
 * CALLED BY lib/books-manual-invoice.js kinds (spread into books-manual BUILD), through POST /preview and POST /events: no route of its own
 * FLOW      amount (the GROSS credited) + against_ref (the sale: its rate and heads are READ, never typed) + party_id → books-bank-return saleTerms { allowOwing } (the cap: sale gross less every refund AND credit note,
 *           books-refund-cap) → taxedRow → the engine's `return` with the PARTY and NO refund (posting.js RULES.return: Dr sales returns per rate · Dr output tax back · Cr debtors) naming the sale (against_ref):
 *           books.paymentItemRows sets the credit against what the invoice still owes (unpaid: to collect falls) and leaves any excess on the customer's account (paid: a credit held, the refund owed, paid back by books-pay-side refundEvent).
 * CARD      16-finance/README
 * ⭐ ONE REVERSAL OF REVENUE AND TAX PER SALE: the money part is a payment, never a second `return`. A sale with a credit note is refused by the bank refund door (REFUND_SALE_CREDITED) and counted by the cap.
 * ⭐ AU CASH BASIS: refused in words (refuseOnCashBasis) until the pack's rule is confirmed; this file changes no tax rule. The narrowed R9 is a pack version for the owner.
 * NAMED LIMITS: the amount is the gross credited (no per-line credit yet) · a customer on the rail is credited by a chit credit note (refuseIfOnRail) · a pack that splits tax over several heads (India) is refused until its typed returns are read (typed-sales.js KINDS).
 */
const periodLib = require('./books-period');
const Return = require('./books-bank-return');

const { ask: askQuestion, refuse } = periodLib;
const WORDS = { which: 'Which customer is this credit note for?', stranger: 'That is not one of your customers. A credit note is for a customer: pick one.' };

/** the door's own refusals before any figure: the customer is on the rail (credit them by sending the note), or the pack's typed returns are not read yet; each in words, nothing posted */
async function refuseWhereNotKeyed(x, party) {
  await require('./books-manual-invoice').refuseIfOnRail(party);
  if ((require('./books').packOf(x.s).taxHeads || []).length > 1) throw refuse('A credit note against a typed invoice is not open for this country yet. Nothing was posted.', 'CREDIT_NOTE_NOT_OPEN');
}

/**
 * ⭐ HELD ON THE CASH BASIS (cb-critic CHANGE, 23 Dec 2026; the SIT probe): the pack's rule R9 holds a document that carries a credit note and lists it, but the engine's cash read does not do it for a credit with no allocation row,
 * and the note's own posted sales and tax rows reach G1 and 1A at once (probe: a paid invoice AND an unpaid one, each credited 550.00, took G1 down 1,100.00 and 1A down 100.00 in all; the unpaid one had counted nothing).
 * How a credit note counts on the cash basis is the pack's tax rule (not confirmed: the ATO pages were unread, cb-country 23 Dec), so a cash-basis shop is told so in words and nothing is posted. ONE place; delete it when the pack version lands.
 */
async function refuseOnCashBasis(x, date) {
  const Basis = require('./books-return-tax-basis'), pack = require('./books').packOf(x.s, date);
  const timeline = Basis.timelineOf(await require('../db').withEntity(x.entity, (handle) => Basis.heldAsked(handle, x.entity)));
  if (!Basis.cashAt(timeline, pack, date)) return;
  throw refuse('This shop reports ' + require('./tax-shelf').taxWordOf(x.s && x.s.country) + ' on the cash basis, and how a credit note counts on the cash basis is not confirmed yet, so it cannot be posted from here. Nothing was posted.', 'CREDIT_NOTE_CASH_HELD');
}

/** a country whose pack asks a credit note to say why (the pack's own document rule, as the rail's credit note does) needs the reason typed; the words are the shop's, kept in the narration */
function reasonOf(x, body) {
  const reason = String(body.reason || '').trim();
  const asked = require('./chits-send-bill').reasonRequiredBy(require('./regulation').lookup(x.s && x.s.country));
  if (asked && !reason) throw askQuestion('Why is the invoice credited? Say it in a few words (for example "goods returned").');
  return reason;
}

/**
 * saleCreditNote(x, body, helpers) → { ev, meta, refund_of }: the engine's `return` credited to the customer's account.
 *   body { party_id | customer, against_ref (the invoice), amount (the gross credited, major units), reason?, date?, narration?, client_ref }
 */
async function saleCreditNote(x, body, helpers) {
  const { own: ownerEvent, narr, sourceRef } = helpers;
  const party = String(body.party_id || body.customer || body.party || '');
  const customer = await Return.customerOf(x, party, WORDS);
  if (!body.against_ref) throw askQuestion('Which invoice is this credit note for?');
  await refuseWhereNotKeyed(x, party);
  const grossMinor = periodLib.amountOf(body, 'amount', x.cur, { ask: 'How much is credited, tax included?' });
  const date = periodLib.dateOf(body, 'date', periodLib.today(x.s));
  await refuseOnCashBasis(x, date);
  const source_ref = sourceRef('sale_credit_note', body);
  const where = await Return.placeOf(x, body), given = { grossMinor, customer, date, sourceRef: source_ref, shopNumber: where.shopNumber, place: where.place };
  const terms = await Return.saleTerms(x, body, party, given, { allowOwing: true });
  const reason = reasonOf(x, body);
  const row = terms.rate ? await Return.taxedRow(x, Object.assign({ rate: terms.rate, sale: terms.sale }, given)) : { taxable: periodLib.toRupees(grossMinor, x.cur) };
  const shown = await require('../db').withEntity(x.entity, (handle) => terms.sale.shown(handle));
  const event = ownerEvent(x, { type: 'return', party, by_rate: [row], date, currency: x.cur, against_ref: String(terms.sale.ref), narration: narr(body, 'Credit note against ' + shown + (reason ? ': ' + reason : '')), source_ref });
  const refund_of = Object.assign(Return.refundNote(event, terms.sale, grossMinor), { credit: true }); /* the sale this note takes back from: posted() records it in the posting transaction */
  const flag = terms.rate ? 'Credit note: its sales and the tax collected on it fall by this share. The customer\'s account is credited.' : 'Credit note with no tax. The customer\'s account is credited.';
  return { ev: Object.assign(event, { owner: false }), meta: { flag }, refund_of };
}

module.exports = { saleCreditNote, refuseWhereNotKeyed, refuseOnCashBasis, WORDS };
