/**
 * lib/books-action-body.js — THE BODY OF A HELD ACTION, READ ONCE AND WHITELISTED PER KIND (moved out of lib/books-action.js).
 * OWNS      bodyOf(kind, given, staff) and each kind's own reader · sameLedgerCurrency (a named currency is the books' own): anything else is dropped, never carried into the books.
 * FLOW      kind and the body as sent -> that kind's reader -> the whitelisted body that is held, or a refusal in words.
 * CALLED BY lib/books-action.js (prepare).
 * CARD      04-network/ACC-176B-ADVISER-REQUIREMENT
 * OWNER     cb-accounting
 * RISK      money (a held action is posted later from this body)
 */
'use strict';
const personal = require('./books-action-personal');
const money = require('./money');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refusal = (code, status, words) => require('./books-action').refusal(code, status, words);

/* ── the body: read once, whitelisted per kind ─────────────────────────────────────────────────────────── */
const FISCAL_YEAR = /^\d{4}(-\d{2})?$/;
const text = (value, max) => (value == null ? null : String(value).trim().slice(0, max));
/** does the body name a bill, or a party on any line */
const namesPartyOrBill = (body) => !!(body.against_ref || (Array.isArray(body.lines) && body.lines.some((line) => line && (line.party || line.party_id))));
/** a journal's body: no party and no bill (an adviser never reaches party data), at least two lines */
function journalBodyOf(body, staff) {
  if (namesPartyOrBill(body)) throw refusal('ACTION_PARTY_NOT_IN_V1', 422, staff ? 'A journal that names a customer, a supplier or a bill is entered by the owner.' : 'An adviser journal cannot name a customer, a supplier or a bill. The owner enters those.');
  if (!Array.isArray(body.lines) || body.lines.length < 2) throw refusal('ACTION_BODY_INVALID', 422, 'A journal needs at least two lines.');
  /* the date is part of what was reviewed: an undated journal would post on the day of the ACCEPT, in a month nobody saw */
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ''))) throw refusal('ACTION_BODY_INVALID', 422, 'A journal needs its date.');
  return { narration: require('./books-input').narration(body.narration), date: text(body.date, 10), lines: body.lines, ref: text(body.ref, 80), currency: body.currency ? String(body.currency).toUpperCase() : null, ...(body.clears_suspense ? { clears_suspense: text(body.clears_suspense, 60) } : {}), ...(body.statement_file_id ? { statement_file_id: text(body.statement_file_id, 60) } : {}) }; /* absent unless given: an earlier action keeps its hash */
}
const EVENT_BODY_MAX = 8000;
/** a Day book event's body (SHOPBK-B): exactly the /events body, whole and plain (books-manual.eventOf is its one reader; nothing is picked or renamed here). FW24-W01: a pay run alone is kept in the one stored spelling (kind:, fields flat: personal.storedBodyOf), what retain_until and the b936 stub read */
function eventBodyOf(body) {
  if (!Object.keys(body).length || JSON.stringify(body).length > EVENT_BODY_MAX) throw refusal('ACTION_BODY_INVALID', 422, 'Say what happened, with its figures.');
  return personal.storedBodyOf('event', JSON.parse(JSON.stringify(body)));
}
/** a reversal's body: the entry (a uuid), the reason, and the day it is to post on when one is asked (absent unless given: an earlier action keeps its hash) */
function reverseBodyOf(body) {
  if (!UUID.test(String(body.entry_id || ''))) throw refusal('ACTION_BODY_INVALID', 422, 'Name the entry to reverse.');
  if (!text(body.reason, 300)) throw refusal('ACTION_BODY_INVALID', 422, 'A reversal needs a reason.');
  if (body.date && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.date))) throw refusal('ACTION_BODY_INVALID', 422, 'The date is written YYYY-MM-DD.');
  if (body.bank_ref && !/^bank:/.test(String(body.bank_ref))) throw refusal('ACTION_BODY_INVALID', 422, 'The bank line is named the way the Bank page names it.');
  return { entry_id: String(body.entry_id).toLowerCase(), reason: text(body.reason, 300), ...(body.date ? { date: String(body.date) } : {}), ...(body.bank_ref ? { bank_ref: text(body.bank_ref, 80) } : {}) };
}
/** a lock's or unlock's body: the year and the month (opening a locked month needs a reason) */
function periodBodyOf(body, kind) {
  if (!FISCAL_YEAR.test(String(body.fy || '')) || !/^[0-9]{1,2}$/.test(String(body.period || ''))) throw refusal('ACTION_BODY_INVALID', 422, 'Name the year and the month.');
  if (kind === 'unlock' && !text(body.reason, 300)) throw refusal('ACTION_BODY_INVALID', 422, 'Opening a locked month needs a reason.');
  if (body.hard === true || body.amend_tax === true) throw refusal('ACTION_BODY_INVALID', 422, 'A hard lock or a tax amendment is done by the owner directly: it cannot wait for a yes.');
  return { fy: String(body.fy), period: Number(body.period), reason: text(body.reason, 300) };
}
/** a year close's body: the year */
function yearBodyOf(body) {
  if (!FISCAL_YEAR.test(String(body.fy || ''))) throw refusal('ACTION_BODY_INVALID', 422, 'Name the year to close.');
  return body.returns_lodged === true ? { fy: String(body.fy), returns_lodged: true } : { fy: String(body.fy) }; /* PAST-YEARS: the declaration rides in the body only when given, so every earlier action keeps its hash */
}
/** the whitelisted body of an action: each kind's own reader, anything else dropped (never carried into the books) */
function bodyOf(kind, given, staff) {
  const body = given && typeof given === 'object' ? given : {};
  if (kind === 'event') return eventBodyOf(body);
  if (kind === 'journal') return journalBodyOf(body, staff);
  if (body.clears_suspense) throw refusal('ACTION_BODY_INVALID', 422, 'A suspense item is cleared by a journal written from the item.');
  if (kind === 'reverse') return reverseBodyOf(body);
  if (kind === 'lock' || kind === 'unlock') return periodBodyOf(body, kind);
  return yearBodyOf(body);
}

/** an amount carries its currency and a post in another one is refused (the ledger's money, never converted) */
function sameLedgerCurrency(given, kept) {
  try {
    money.assertSameCurrency({ amount: 1, currency: given }, { amount: 1, currency: kept }, 'this journal');
  } catch (err) {
    throw refusal('CURRENCY_NOT_THE_LEDGERS', 422, 'This journal is in ' + given + ' but these books are kept in ' + kept + '. An amount is never converted.');
  }
}

module.exports = { UUID, bodyOf, sameLedgerCurrency };
