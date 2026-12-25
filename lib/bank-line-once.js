'use strict';
/**
 * lib/bank-line-once.js — ONE BANK LINE, ONE SALE (B2, laneBankAnswers, 5 Dec 2026; cb-api ask on #1736)
 * OWNS      bankLineTaken (the seller's own earlier bill raised from the same bank line under another client_ref) · refuseBankLine (the 409 BANK_LINE_TAKEN)
 * OWNER     cb-rail with cb-accounting
 * CALLED BY lib/rail-invoice-number.js railNumberStep (a Bank-sheet bill, before it is numbered)
 * FLOW      POST /chits/send, business_json.bank_line 'bank:<fp>-<n>' ──▶ bankLineTaken: another non-draft chit of this seller carries the same bank_line with a different client_ref? ──▶ 409, nothing numbered or posted · the same client_ref is a replay (sendReplay), never a clash
 * CARD      14-accounting/books-posting
 * TEST      tests/bank-sale-chit-door.test.cjs (the refusal with a response double, the lookup stubbed)
 * RISK      money: a second press with another key would make a second sale and double the receipt on one bank line
 */
const { withEntity } = require('../db');
const { problem } = require('./problem');
const { said, codeOfStatus } = require('./chits-contract');

/** what this bank line already has (another sale of the seller's, or an entry through any door: the ONE reader, lib/bank-source-ref), or null */
async function bankLineTaken(sender_id, bankLine, clientRef) {
  return withEntity(sender_id, (db) => require('./bank-source-ref').liveEntryOfBankLine(db, sender_id, bankLine, { client_ref: clientRef || '' }));
}

/** a Bank sheet bill is sent under the line's own reference (the page always has): the books find the line's sale by that reference, so another one is refused → throws 422 */
function refuseOtherRef(business, clientRef, line) {
  if (!require('./bank-source-ref').bankSaleOf(business) || String(clientRef || '') === line) return;
  throw Object.assign(new Error(), { status: 422, refused: true, code: 'INVALID_INPUT', title: 'Input not valid', message: 'A sale from a bank line is sent under the line\'s own reference, so this one was not taken.' });
}
/** judge(db, sendState) — the same question inside the bill's WRITE transaction, under the line's lock (FIN-207: a books door may have taken the line since the early look) → throws the refusal */
async function judge(db, sendState) {
  const business = sendState.business_json;
  const line = business && !sendState.is_draft ? String(business.bank_line || '') : '';
  if (!/^bank:/.test(line)) return;
  await require('./books-store-locks').lockSourceRef(db, sendState.sender_id, null, line);
  const held = await require('./bank-source-ref').liveEntryOfBankLine(db, sendState.sender_id, line, { client_ref: sendState.client_ref || business.client_ref || '' });
  if (held) throw Object.assign(new Error(wordsOf(held)), { status: 409, refused: true, code: 'BANK_LINE_TAKEN', title: 'Bank line already used' });
  refuseOtherRef(business, sendState.client_ref || business.client_ref, line);
}
const wordsOf = (held) => 'This bank line already has ' + (held && held.entry_no ? 'entry ' + held.entry_no + ' in your books' : 'a sale of yours') + ', so a second one was not made. Open the first one instead.';

/** the refusal, in the one error shape: nothing was numbered or posted */
function refuseBankLine(req, res, held) {
  res.locals.code = 'BANK_LINE_TAKEN';
  return problem(req, res, { status: 409, ...said({ error: 'Bank line already used', code: 'BANK_LINE_TAKEN', field: 'business_json.bank_line', message: wordsOf(held) }, codeOfStatus(409)) });
}

module.exports = { bankLineTaken, refuseBankLine, judge };
