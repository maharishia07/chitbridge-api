// @stage built
// @stage-note [BOOKS · CORRECT AN ENTRY] the reversal and the new entry in ONE transaction, through the one writer (books.postEntry / books.reverseEntry)
'use strict';
/**
 * lib/books-correct.js — correct an entry in one step
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      SIGNED_CODE · REASON_FITS · sourceRefFor · askOf · correct
 * CALLED BY routes/books-correct.js (POST /entries/:id/correct)
 * FLOW      lock the entry ──▶ a press seen before answers itself ──▶ new journal ──▶ reversal (both name each other) ──▶ refuse if a signed-off bank month is touched (nothing stands)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ No second way of posting: the new entry is the manual journal of POST /entries, the reversal is POST /entries/:id/reverse.
 */
const Books = require('./books');
const Store = require('./books-store');
const isoDay = require('./books-engines').ymd;
const { keep, MAX_REASON } = require('./books-reason');
const { narration, clientRef } = require('./books-input');

const SIGNED_CODE = 'ENTRY_MONTH_SIGNED_OFF';
/** the reversal also says which entry replaces it, so the person's reason has this much less room */
const NOTE_ROOM = 40;
const REASON_FITS = MAX_REASON - NOTE_ROOM;

const badRequest = (words) => Books.refuse(words, 'BOOKS_BAD_REQUEST');
const refusal = (status, code, words) => Object.assign(new Error(words), { status, code, words });
const sourceRefFor = (entryId, ref) => require('./bank-source-ref').sourceRefOf('manual', 'correct:' + entryId + ':' + ref);

/** the body checked before anything is read → { reason, ref, words } */
function askOf(body) {
  const reason = keep(body.reason, badRequest, 'BOOKS_BAD_REQUEST').text;
  if (!reason) throw badRequest('A correction needs a reason. Nothing was changed.');
  if (reason.length > REASON_FITS) throw badRequest('The reason is ' + reason.length + ' characters, ' + REASON_FITS + ' fit: shorten it.');
  const ref = clientRef(body.client_ref);
  if (!ref) throw badRequest('A correction needs a client_ref, so a second tap cannot post it twice. Nothing was changed.');
  return { reason, ref, words: narration(body.narration) };
}

/** the entry to correct, refused in words when it cannot be */
async function originalOf(handle, entity, entryId) {
  const original = await Store.entry(handle, entity, entryId);
  if (!original) throw Books.refuse('No such entry.', 'BOOKS_NOT_FOUND');
  if (original.is_opening) throw badRequest('Opening balances are changed from the opening balances page, not corrected here. Nothing was changed.');
  return original;
}

/** a press already answered: the new entry stands under this client_ref → the same answer again; another body under it is refused by the one compare */
async function replayOf(handle, entity, entryId, event) {
  const seen = await Store.entryBySource(handle, entity, event.source_ref);
  if (!seen) return null;
  await require('./books-event-guard').guardOf(entity, event).onSeen(handle, seen);
  const reversal = await Store.entryBySource(handle, entity, 'reverse:' + entryId);
  return { ok: true, duplicate: true, reversal_no: reversal && reversal.entry_no, reversal_id: reversal && reversal.entry_id, entry_no: seen.entry_no, entry_id: seen.entry_id };
}

/** refuses when a bank month that is signed off holds a day either entry touches; thrown inside the transaction, so nothing stands */
async function refuseSignedOff(handle, entity, entries) {
  const accounts = [...new Set(entries.flatMap((one) => one.lines.map((line) => line.account_id)).filter(Boolean))];
  const days = [...new Set(entries.map((one) => isoDay(one.posting_date)))];
  for (const day of days) {
    const [over] = await require('./bank-rec-log').signedOver(handle, entity, accounts, day);
    if (over) throw refusal(409, SIGNED_CODE, 'The bank statement for ' + over.period_from + ' to ' + over.period_to + ' is signed off, so the entry was not changed. Re-open that sign-off on the Bank page, then correct the entry.');
  }
}

/**
 * correct(handle, entity, ask) → { ok, duplicate?, reversal_no, reversal_id, entry_no, entry_id, posting_date, reopened }
 * ask: { entryId, reason, ref, words, date?, currency, lines (already read and checked by the manual journal's own readers), against_ref?, by, settings }
 * `handle` is the shop's transaction: any throw leaves the books as they were.
 */
async function correct(handle, entity, ask) {
  await require('./xact-lock').lockKeys(handle, entity, ['correct|' + ask.entryId]);
  const original = await originalOf(handle, entity, ask.entryId);
  const date = ask.date || isoDay(original.posting_date);
  const event = {
    type: 'manual', owner: true, strict_date: true, date, currency: ask.currency, lines: ask.lines, by: ask.by,
    narration: 'Correction of ' + original.entry_no + (ask.words ? ': ' + ask.words : ''),
    source_ref: sourceRefFor(ask.entryId, ask.ref), against_ref: ask.against_ref || null
  };
  const before = await replayOf(handle, entity, ask.entryId, event);
  if (before) return before;
  const door = require('./books-suspense').doorFor(entity, ask.settings, {}, event, require('./books-event-guard').guardOf(entity, event)); /* a free-hand Suspense line is refused, as POST /entries does */
  const posted = await Books.postEntry(handle, entity, event, door.opts);
  if (!posted.ok || posted.off || !posted.entry_id) throw badRequest('The new entry was not written, so nothing was changed.');
  const reversal = await Books.reverseEntry(handle, entity, ask.entryId, { by: ask.by, reason: ask.reason + ' (corrected by ' + posted.entry_no + ')', before: require('./books-suspense').reverseGuard(entity, ask.entryId) });
  if (reversal.duplicate) throw refusal(409, 'ALREADY_REVERSED', 'This entry was already reversed by ' + reversal.entry_no + ', so it was not corrected. Nothing was changed.');
  await refuseSignedOff(handle, entity, [original, await Store.entry(handle, entity, posted.entry_id), await Store.entry(handle, entity, reversal.entry_id)]);
  return { ok: true, reversal_no: reversal.entry_no, reversal_id: reversal.entry_id, entry_no: posted.entry_no, entry_id: posted.entry_id, posting_date: posted.posting_date, reopened: reversal.reopened };
}

module.exports = { SIGNED_CODE, REASON_FITS, sourceRefFor, askOf, correct };
