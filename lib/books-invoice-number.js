'use strict';
/**
 * lib/books-invoice-number.js — THE NUMBER OF A KEYED SALE INVOICE, from the seller's own invoice series (the owner, 23 Dec 2026; finance review: a typed invoice had no number, screens showed the client key "web-…")
 * OWNER     cb-accounting
 * RISK      money-adjacent: a repeated or skipped number on a tax document; no figure is computed here
 * OWNS      numberingOf (does this invoice get a number, and from which country rule) · beforePost (the posting transaction's step: lock, replay check, take the number) · heldAlready (is the number on a document of the seller) · takeFree (the next number no document carries) · giveBackIf (a number taken for a post that did not write goes back)
 * CALLED BY lib/books-manual-invoice.js saleInvoice (builds `numbering`) · lib/books-event-guard.js beforeOf / posted (runs it)
 * FLOW      saleInvoice with NO typed doc_no in a country whose number rule is verified (docnumber.rules(country).verified) → built.numbering { country, source_ref } →
 *           POST /events: postEntry answers a replay of the client_ref FIRST (no number taken) → beforePost: one lock per source_ref, the entry looked up once more (two parallel saves of one client_ref take ONE number) →
 *           price-note.nextSequence + numberOf (the SAME series the rail's invoices use: lib/rail-invoice-number.js, never a new counter) → heldAlready: a number a document already carries is passed over and the next is taken (price-note.ASSIGN_TRIES) →
 *           written on the event as doc_ref → the party item and the Day book read it.
 * CARD      14-accounting/README
 * ⭐ ONE SERIES: a rail invoice and a keyed one are numbered from the same counter, so assigned numbers never repeat each other.
 * ⭐ NEVER A NUMBER A DOCUMENT ALREADY CARRIES (the India limit of api #2087, closed 24 Dec 2026): a shop may have TYPED the series' next number on an earlier invoice. Before a number is written it is looked up in the two places
 *   a seller's invoice number lives: the books' own bills (books-store.saleNumberHeld: party_item, receivable side, where a keyed or moved-in invoice keeps its number and GSTR-1 reads it) and the rail's invoices
 *   (rail-invoice-number.duplicateIn, the rail's own look-up, called, never copied). A held number is passed over and the next is taken; after ASSIGN_TRIES in a row the post is refused in words (INVOICE_NUMBER_NONE_FREE) and saving again starts after them.
 *   THE COST, NAMED (cb-critic, 24 Dec 2026): one save passes over at most ASSIGN_TRIES (5) held numbers, so a BLOCK of N held numbers in a row costs N / 5 refused saves before a number is given (200 moved-in bills numbered our way: 40 refusals);
 *   the refusal comes before the post's other refusals (a locked month) and still moves the counter. A resend under the SAME Idempotency-Key is answered with the stored 422 (middleware/idempotency.js keeps a settled 4xx; this code is not a waiting code):
 *   "save it again" means a new save. The web's keyed-invoice post sends no key, so the screen is not caught by it.
 *   STILL NAMED: a number the person TYPES is not duplicate-checked at this door (two typed invoices may carry one number), and a number typed at the same moment another is assigned is not serialised with it.
 * ⭐ NOT NUMBERED: a typed doc_no (it wins, unchanged) · a country whose number rule is not verified (docnumber.rules): the entry number stays the only number, never an invented one · a preview (nothing is taken until the post).
 * ⭐ THE GAP RULE: a number taken for a post that then did not write (a refusal, a lost race) goes back (price-note.giveBackNumber), only while it is the LAST number taken. When another number was taken in between it does not go back:
 *   the series keeps a gap, and ONE log line says so (price-note.giveBackNumber; the store answers whether the counter moved), never silently. A number PASSED OVER because a document carries it is no gap and never goes back.
 */
const docnumber = require('./docnumber');

/** { country, source_ref } when this keyed invoice is to be numbered from the series, else null (typed number, unverified country, no client_ref) */
function numberingOf(x, typedNumber, sourceRef) {
  const country = x && x.s && x.s.country;
  if (String(typedNumber || '').trim() || !sourceRef) return null;
  if (!docnumber.rules(country).verified) return null;
  return { country, source_ref: sourceRef, taken: null };
}

/** is this number already on a document of the seller: a bill the books hold against a customer (typed on a keyed invoice, or moved in), or an invoice sent on the rail since the financial year of this invoice's own day began (the rail's own look-up) */
async function heldAlready(handle, entity, built, number) {
  if (await require('./books-store').saleNumberHeld(handle, entity, number)) return true;
  const note = built.numbering;
  const yearStart = require('./books-report-period').fyStartOf(String(built.ev.date), require('./country-setup').fyStartOf(note.country) || 1);
  return !!(await require('./rail-invoice-number').duplicateIn(entity, 'invoice', number, yearStart, note.source_ref, note.country));
}

/** the next number of the seller's series that no document of theirs carries yet, as the country writes it; a held number is passed over (it is on a document: no gap, nothing to give back); none free in ASSIGN_TRIES: refused in words */
async function takeFree(handle, entity, built) {
  const note = built.numbering;
  const series = require('./price-note');
  for (let attempt = 0; attempt < series.ASSIGN_TRIES; attempt++) {
    const sequence = await series.nextSequence(entity, 'invoice', '', note.within_post ? handle : null); /* a held entry: the number is part of the accept, so a refused accept spends none */
    note.taken = { sequence }; /* noted BEFORE the number is written out: a number the country rule refuses (numberOf throws) still goes back, so the series keeps no gap */
    /* zone 'UTC': the event's date is a calendar day; read in the country's zone, New Zealand's 12:00Z is the next day */
    const number = series.numberOf({ country: note.country, purpose: 'invoice', prefix: '', sequence, at: new Date(String(built.ev.date) + 'T12:00:00Z'), zone: 'UTC' });
    if (!(await heldAlready(handle, entity, built, number))) return number;
    note.taken = null; /* passed over: this number is on a document, so it never goes back */
  }
  throw series.noFreeNumber();
}

/** the posting transaction's own step (opts.before): serialise on the client_ref, look again for an entry under it (a parallel save that won), else take the next number and put it on the event */
function beforePost(entity, built) {
  return async (handle) => {
    const note = built.numbering;
    await require('./xact-lock').lockKeys(handle, entity, ['invoice_no|' + note.source_ref]);
    if (await require('./books-store').entryBySource(handle, entity, note.source_ref)) return; /* the same save already wrote: the write answers duplicate, no number is taken */
    const number = await takeFree(handle, entity, built);
    built.ev.doc_ref = number;
    if (built.ev.narration === 'Invoice to customer') built.ev.narration = 'Invoice ' + number; /* the default words only: a narration the person typed stays */
  };
}

/** the number goes back to the series when the post did not write (refused, or a lost race answered as the winner's entry); only the last number taken can go back */
async function giveBackIf(entity, built, out) {
  const taken = built.numbering && built.numbering.taken;
  if (!taken || (out && out.ok && !out.duplicate)) return;
  await require('./price-note').giveBackNumber(entity, '', taken.sequence).catch(require('./logger').orElse('books-invoice-number: a refused post kept its number - the series has a gap', null));
}

module.exports = { numberingOf, beforePost, heldAlready, takeFree, giveBackIf };
