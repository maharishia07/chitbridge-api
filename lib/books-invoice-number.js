'use strict';
/**
 * lib/books-invoice-number.js — THE NUMBER OF A KEYED SALE INVOICE, from the seller's own invoice series (the owner, 23 Dec 2026; finance review: a typed invoice had no number, screens showed the client key "web-…")
 * OWNER     cb-accounting
 * RISK      money-adjacent: a repeated or skipped number on a tax document; no figure is computed here
 * OWNS      numberingOf (does this invoice get a number, and from which country rule) · beforePost (the posting transaction's step: lock, replay check, take the number) · giveBackIf (a number taken for a post that did not write goes back)
 * CALLED BY lib/books-manual-invoice.js saleInvoice (builds `numbering`) · lib/books-event-guard.js beforeOf / posted (runs it)
 * FLOW      saleInvoice with NO typed doc_no in a country whose number rule is verified (docnumber.rules(country).verified) → built.numbering { country, source_ref } →
 *           POST /events: postEntry answers a replay of the client_ref FIRST (no number taken) → beforePost: one lock per source_ref, the entry looked up once more (two parallel saves of one client_ref take ONE number) →
 *           price-note.nextSequence + numberOf (the SAME series the rail's invoices use: lib/rail-invoice-number.js, never a new counter) → written on the event as doc_ref → the party item and the Day book read it.
 * CARD      14-accounting/README
 * ⭐ ONE SERIES: a rail invoice and a keyed one are numbered from the same counter, so assigned numbers never repeat. The rail's duplicate check reads chit_header only; a TYPED number is not judged here (named limit, see the PR).
 * ⭐ NOT NUMBERED: a typed doc_no (it wins, unchanged) · a country whose number rule is not verified (docnumber.rules): the entry number stays the only number, never an invented one · a preview (nothing is taken until the post).
 * ⭐ NO GAP: a number taken for a post that then did not write (a refusal, a lost race) goes back (price-note.giveBackNumber, only while nothing was taken after it).
 */
const docnumber = require('./docnumber');

/** { country, source_ref } when this keyed invoice is to be numbered from the series, else null (typed number, unverified country, no client_ref) */
function numberingOf(x, typedNumber, sourceRef) {
  const country = x && x.s && x.s.country;
  if (String(typedNumber || '').trim() || !sourceRef) return null;
  if (!docnumber.rules(country).verified) return null;
  return { country, source_ref: sourceRef, taken: null };
}

/** the posting transaction's own step (opts.before): serialise on the client_ref, look again for an entry under it (a parallel save that won), else take the next number and put it on the event */
function beforePost(entity, built) {
  return async (handle) => {
    const note = built.numbering;
    await require('./xact-lock').lockKeys(handle, entity, ['invoice_no|' + note.source_ref]);
    if (await require('./books-store').entryBySource(handle, entity, note.source_ref)) return; /* the same save already wrote: the write answers duplicate, no number is taken */
    const series = require('./price-note');
    const sequence = await series.nextSequence(entity, 'invoice', '');
    note.taken = { sequence }; /* noted BEFORE the number is written out: a number the country rule refuses (numberOf throws) still goes back, so the series keeps no gap */
    const number = series.numberOf({ country: note.country, purpose: 'invoice', prefix: '', sequence, at: new Date(String(built.ev.date) + 'T12:00:00Z') });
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

module.exports = { numberingOf, beforePost, giveBackIf };
