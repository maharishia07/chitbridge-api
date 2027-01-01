'use strict';
/**
 * lib/rail-invoice-number.js — THE NUMBER OF A RAIL INVOICE: given from the seller's own series when blank, in the country's format, unique per seller per financial year (AS-F-03, walk AS, 22 Nov 2026; critic 1129)
 * OWNS      railNumberStep (the send step) · duplicateIn (the seller's own earlier document with the same number, compared the way lib/bill-no.billNoOf compares)
 * OWNER     cb-rail
 * CALLED BY routes/chits.js SEND_STEPS (after sendBillNumber, which judges a counter bill's number at the till door)
 * FLOW      POST /api/chits/send (invoice · credit_note · debit_note, not a draft, not a counter bill) → billNoRawOf (lib/bill-no, THE reader of the number: bill_no, printed_as, invoice_no, doc_no)
 *           → blank: the next number of the seller's series (lib/price-note.nextSequence + numberOf, the series the further invoice and the notes already use) is written onto the document
 *           → typed: docnumber.check (THE country rule) → duplicateIn (one read) → 422 BILL_NO_BAD or on
 * CARD      01-rail-core-the-chit/rail-actions
 * RISK      a tax invoice with a 26-character or a repeated number (the walk accepted both; DocDtls.No came back null)
 * RULE      LEADERS ASSIGN (Xero, Zoho Books, QuickBooks and Tally give the next number when the person leaves it blank), so a blank number on a final document is ASSIGNED, never refused; only a duplicate or a malformed
 *           number the person TYPED is refused, in words. A draft is never judged and never numbered (read from the body at this step: sendState.is_draft is set 12 steps later, by sendFanOut).
 *           The format is docnumber.check's, never copied (India: at most 16 characters, letters, digits, / and -; CGST Rules r.46: not cited in CITE-1129). A country whose rule is not verified is not judged and
 *           not numbered (same line as the till door): an unstudied country's loose default is not law. The financial year is the country pack's start month (country-setup.fyStartOf).
 *           A document the SERVER raises (the loopback send, token kind 'auto': repeat supply) with no number is left to its own series; a number it does carry is judged like any other.
 *           A number assigned here and then refused by a later step goes back to the series when it was the last taken (price-note.giveBackNumber), so a refused send leaves no gap.
 *           Unique per seller, per document kind (an invoice series and a credit-note series are two series), within the financial year. The same client_ref is the same document (a replay), never a duplicate.
 */
const docnumber = require('./docnumber');
const { problem } = require('./problem');
const { said, codeOfStatus } = require('./chits-contract');
const { isTrue } = require('./chits-input');
const { withEntity } = require('../db');
const log = require('./logger');
const bankOnce = require('./bank-line-once'); /* B2: one bank line, one sale */

const BILLING = ['invoice', 'credit_note', 'debit_note'];
/** B2 (laneBankAnswers): a counter-style bill raised from a BANK LINE (business_json.bank_line 'bank:<fp>-<n>', the one form lib/bank-source-ref reads) has no till to number it: the rail step gives it the next number of the seller's series when blank */
const bankSale = (business) => require('./bank-source-ref').bankSaleOf(business);
const ASSIGN_TRIES = 5; /* a typed number may already hold the next one of the series: take the one after, a few times */

/**
 * the seller's own earlier document of this kind with this number (case and spaces aside, as lib/bill-no.billNoOf reads it) since the financial year began (another client_ref), or null.
 * The year begins at the seller's own midnight (books-hooks.dayBounds over `place`: the seller's zone name, else the country). With neither, it begins at UTC midnight.
 */
async function duplicateIn(sender_id, purpose, number, sinceDay, clientRef, place) {
  const since = place ? require('./books-hooks').dayBounds(sinceDay, place).from : sinceDay;
  const found = await withEntity(sender_id, (db) =>
    db.query(
      `SELECT chit_id FROM chit_header
        WHERE entity_id = $1 AND sender_entity_id = $1 AND purpose = $2 AND COALESCE(role, '') <> 'Draft'
          AND upper(replace(COALESCE(NULLIF(business_json->>'bill_no', ''), NULLIF(business_json->>'printed_as', ''), NULLIF(business_json->>'invoice_no', ''), NULLIF(business_json->>'doc_no', ''), ''), ' ', '')) = upper(replace($3, ' ', ''))
          AND created_at >= $4::timestamptz AND COALESCE(business_json->>'client_ref', '') <> COALESCE($5, '') LIMIT 1`,
      [sender_id, purpose, number, since, clientRef || null]
    )
  );
  return found.rows[0] || null;
}
const refuse = (req, res, message) => {
  res.locals.code = 'BILL_NO_BAD';
  return problem(req, res, { status: 422, ...said({ error: 'Invoice number refused', code: 'BILL_NO_BAD', field: 'business_json.bill_no', message: message + ' The document was not taken - number it again and send it.' }, codeOfStatus(422)) });
};

/** the seller's next number of this kind, written onto the document (bill_no and printed_as: the two the invoice stamp reads); gives a reserved number back if the send ends refused */
async function assignNext(req, res, { sender_id, purpose, country, zone, sinceDay, clientRef }, lookup, hooks) {
  const business = req.body.business_json && typeof req.body.business_json === 'object' ? req.body.business_json : (req.body.business_json = {});
  const prefix = hooks.DOCUMENTS[purpose].prefix;
  for (let attempt = 0; attempt < ASSIGN_TRIES; attempt++) {
    const sequence = await hooks.nextSequence(sender_id, purpose, prefix);
    const number = hooks.numberOf({ country, purpose, prefix, sequence, zone });
    if (await lookup(sender_id, purpose, number, sinceDay, clientRef, zone || country)) continue;
    business.bill_no = number;
    business.printed_as = number;
    if (res && typeof res.once === 'function') res.once('finish', () => { if (res.statusCode >= 400) hooks.giveBackNumber(sender_id, prefix, sequence).catch(log.orElse('rail-invoice-number: a refused send kept its number - the series has a gap', null)); });
    return number;
  }
  return null;
}

/** a document this step never judges: a draft, a purpose that is no billing document, a counter bill (judged by billNumberStep); a bank-line sale is neither skipped for its purpose (the Bank sheet sends purpose order) nor for its till */
function neverJudged(body, purpose, business, bank) {
  if (isTrue(body.is_draft)) return true;
  if (bank) return false;
  return BILLING.indexOf(purpose) < 0 || !!(business && business.till);
}

/** the purpose and the number a send step has to judge: null for what it never judges (neverJudged, or a blank number on a document the server itself raises); `number` is '' when the person left it blank; a bank-line sale is numbered from the INVOICE series (B2) */
function numberAsked(req, res) {
  const body = req.body || {};
  const purpose = String(body.purpose || '');
  const business = body.business_json;
  const bank = bankSale(business);
  if (neverJudged(body, purpose, business, bank)) return null;
  const number = require('./bill-no').billNoRawOf(business);
  if (!number && res.locals && res.locals.kind === 'auto') return null; /* a document the server itself raises (repeat supply, lib/autoraise.sendAs) is numbered by the series it was sent through, not by a person's typing */
  return { purpose: bank ? 'invoice' : purpose, number, bank };
}

/** the first day of the financial year a document issued now belongs to, by the country pack's start month */
function financialYearStart(country, zone) {
  const fyMonth = require('./country-setup').fyStartOf(country) || 1;
  return require('./books-report-period').fyStartOf(require('./shop-clock').today(zone || country), fyMonth); /* the one clock: the financial year of a document being issued now */
}

/** a blank number is ASSIGNED from the seller's series (422 only when none is free); a typed one is refused when malformed or when the seller already used it this financial year */
async function judgeNumber(sendState, req, res, { asked, verdict, sinceDay, country, zone, lookup, hooks }) {
  const { purpose, number } = asked;
  if (!number) {
    const series = hooks || require('./price-note');
    const given = await assignNext(req, res, { sender_id: sendState.sender_id, purpose, country, zone, sinceDay, clientRef: sendState.client_ref }, lookup, series);
    if (!given) return refuse(req, res, 'No free ' + purpose.replace('_', ' ') + ' number could be given from your series.');
    return;
  }
  if (!verdict.ok) return refuse(req, res, verdict.reason);
  const clash = await lookup(sendState.sender_id, purpose, number, sinceDay, sendState.client_ref, zone || country);
  if (clash) return refuse(req, res, 'The number "' + number + '" is already on an earlier ' + purpose.replace('_', ' ') + ' of yours this financial year.');
}

/** cb-country ruling 5 Dec (YES-WITH-CONDITIONS): where the country's format rule is NOT verified, only a BLANK number on a bank-line sale is assigned (never judged), and the bill says so in number_assigned (not number_check: the till's own step writes that one); true when assigning */
function noteUnverifiedAssign(req, asked, country) {
  if (!asked.bank || asked.number) return false;
  req.body.business_json.number_assigned = { source: 'series', verified: false, country, at: new Date().toISOString() };
  return true;
}

/** the send step: judges (or, when blank, assigns) the number of an invoice, credit note or debit note; `countryOfEntity` reads the seller's country, `zoneOfEntity` their stored zone name (the same read), `lookup` finds a duplicate, `hooks` stands in for lib/price-note in tests */
const railNumberStep = (countryOfEntity, lookup = duplicateIn, hooks = null, bankLookup = bankOnce.bankLineTaken, zoneOfEntity = async () => null) => async function sendRailNumber(sendState, req, res) {
  const asked = numberAsked(req, res);
  if (!asked) return;
  const held = asked.bank ? await bankLookup(sendState.sender_id, req.body.business_json.bank_line, sendState.client_ref) : null;
  if (held) return bankOnce.refuseBankLine(req, res, held); /* B2: one bank line, one sale */
  const country = await countryOfEntity(sendState.sender_id);
  const verdict = docnumber.check(asked.number, country);
  if (!verdict.verified && !noteUnverifiedAssign(req, asked, country)) return;
  /* the seller's day, as on a price-change note (price-note.datedSellerOf): their own zone when Intl knows the name, else the country's */
  const zone = require('./price-note').datedSellerOf({ issuer: sendState.sender_id, country, seller: { timezone: await zoneOfEntity(sendState.sender_id) } }).timezone;
  return judgeNumber(sendState, req, res, { asked, verdict, sinceDay: financialYearStart(country, zone), country, zone, lookup, hooks });
};

module.exports = { railNumberStep, duplicateIn, BILLING };
