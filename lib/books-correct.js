// @stage tested
// @stage-note [BOOKS · CORRECT AN ENTRY] the reversal and the new entry in ONE transaction, through the one writer (books.postEntry / books.reverseEntry)
'use strict';
/**
 * lib/books-correct.js — correct an entry in one step
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      SIGNED_CODE · REASON_FITS · sourceRefFor · askOf · correct · heldSeat · mayCorrect
 * CALLED BY routes/books-correct.js (POST /entries/:id/correct) · routes/books.js (GET /daybook and /ledger/:account: can_correct)
 * FLOW      lock the entry ──▶ a press seen before answers itself ──▶ its ties (books-correct-ties) ──▶ reversal ──▶ new journal ──▶ refuse if a bank line would move or a signed-off month is touched (nothing stands) ──▶ old → new noted
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * ⚠️ No second way of posting: the new entry is the manual journal of POST /entries, the reversal is POST /entries/:id/reverse.
 */
const Books = require('./books');
const Store = require('./books-store');
const Ties = require('./books-correct-ties');
const isoDay = require('./books-engines').ymd;
const { keep, MAX_REASON } = require('./books-reason');
const { narration, clientRef } = require('./books-input');

const SIGNED_CODE = 'ENTRY_MONTH_SIGNED_OFF';
const REASON_FITS = MAX_REASON;
/** the new entry's narration also names the old one and its reversal */
const WORDS_FIT = 240;

const badRequest = (words) => Books.refuse(words, 'BOOKS_BAD_REQUEST');
const refusal = (status, code, words) => Object.assign(new Error(words), { status, code, words });
const sourceRefFor = (entryId, ref) => require('./bank-source-ref').sourceRefOf('manual', 'correct:' + entryId + ':' + ref);

/** does this entry, or a journal of this body, wait for the owner (books-approval, the hold of /reverse and of /entries) */
async function heldSeat(req, entity, entryId, body) {
  const Approval = require('./books-approval');
  return (await Approval.heldHere(req, entity, 'reverse', { entry_id: entryId })) || Approval.heldHere(req, entity, 'journal', body || {});
}
/** may this person use the correct route: its gate and its hold, asked once for a read's answer. A firm seat never: the grant front lists no such door. An entry's own reasons are not asked here */
async function mayCorrect(req, entity) {
  if (req.acting_for_grant || !require('./books-may').ownerOrBookkeeperAct(req, 'POST')) return false;
  return !(await heldSeat(req, entity, undefined, {}));
}

/** the body checked before anything is read → { reason, ref, words } */
function askOf(body) {
  const reason = keep(body.reason, badRequest, 'BOOKS_BAD_REQUEST').text;
  if (!reason) throw badRequest('A correction needs a reason. Nothing was changed.');
  const words = narration(body.narration);
  if (words.length > WORDS_FIT) throw badRequest('The narration is ' + words.length + ' characters, ' + WORDS_FIT + ' fit here. Nothing was changed.');
  const ref = clientRef(body.client_ref);
  if (!ref) throw badRequest('A correction needs a client_ref, so a second tap cannot post it twice. Nothing was changed.');
  return { reason, ref, words };
}

/** the entry to correct, refused in words when it cannot be */
async function originalOf(handle, entity, entryId) {
  const original = await Store.entry(handle, entity, entryId);
  if (!original) throw Books.refuse('No such entry.', 'BOOKS_NOT_FOUND');
  if (original.is_opening) throw badRequest('Opening balances are changed from the opening balances page, not corrected here. Nothing was changed.');
  return original;
}

/** what the books noted when this entry was corrected: the press and the new entry → { old: client_ref, new: entry_id } | undefined */
async function noteOf(handle, entity, entryId) {
  const found = await handle.query("SELECT old, new FROM books_change_log WHERE entity_id = $1 AND table_name = 'journal_entry' AND field = 'corrected' AND row_id = $2 ORDER BY at DESC LIMIT 1", [entity, entryId]);
  return found.rows[0];
}

/** a press already answered → the same answer again; another body under the same client_ref is refused by the one compare; another client_ref: the entry is corrected already */
async function replayOf(handle, entity, asked, event, noted) {
  const seen = await Store.entry(handle, entity, noted.new), reversal = await Store.entryBySource(handle, entity, 'reverse:' + asked.entryId);
  if (noted.old !== asked.ref) throw refusal(409, 'ALREADY_REVERSED', 'This entry was already corrected by ' + seen.entry_no + '. Correct that one. Nothing was changed.');
  event.narration = seen.narration; /* the compare composes the journal, and a manual entry composes only with a narration */
  await require('./books-event-guard').guardOf(entity, event).onSeen(handle, seen);
  return { ok: true, duplicate: true, reversal_no: reversal && reversal.entry_no, reversal_id: reversal && reversal.entry_id, entry_no: seen.entry_no, entry_id: seen.entry_id };
}

/** the new entry as the writer takes it: the manual journal of POST /entries. A tied entry keeps the statement line's own reference (b947: a reversed bank line posts again under it) */
function newEventOf(asked, original, ties) {
  const date = asked.date || isoDay(original.posting_date);
  const event = {
    type: 'manual', owner: true, strict_date: true, date, currency: asked.currency, lines: asked.lines, by: asked.by, corrects: asked.entryId,
    source_ref: sourceRefFor(asked.entryId, asked.ref), against_ref: asked.against_ref || null
  };
  if (ties.claim) event.bank_ref = ties.claim; /* the writer claims the line for the new entry, as it does at posting */
  if (original.file_id) event.file_id = original.file_id; /* the statement file it came from, so Undo of that statement still finds it */
  return event;
}

/** the reversal, then the new entry, through the one writer → { reversal, posted } */
async function write(handle, entity, asked, original, ties, event) {
  const reversal = await Books.reverseEntry(handle, entity, asked.entryId, { by: asked.by, reason: asked.reason, correcting: true, before: require('./books-suspense').reverseGuard(entity, asked.entryId) });
  if (reversal.duplicate) throw refusal(409, 'ALREADY_REVERSED', 'This entry was already reversed by ' + reversal.entry_no + ', so it was not corrected. Nothing was changed.');
  event.narration = 'Correction of ' + original.entry_no + ' (reversed by ' + reversal.entry_no + ')' + (asked.words ? ': ' + asked.words : '');
  if (ties.ownRef) event.source_ref = original.source_ref;
  const door = require('./books-suspense').doorFor(entity, asked.settings, {}, event, {}); /* a free-hand Suspense line is refused, as POST /entries does */
  const posted = await Books.postEntry(handle, entity, event, door.opts);
  if (!posted.ok || posted.off || posted.duplicate || !posted.entry_id) throw badRequest('The new entry was not written, so nothing was changed.');
  return { reversal, posted };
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
 * correct(handle, entity, asked) → { ok, duplicate?, reversal_no, reversal_id, entry_no, entry_id, posting_date, reopened }
 * asked: { entryId, reason, ref, words, date?, currency, lines (already read and checked by the manual journal's own readers), against_ref?, by, settings }
 * `handle` is the shop's transaction: any throw leaves the books as they were.
 */
async function correct(handle, entity, asked) {
  await require('./xact-lock').lockKeys(handle, entity, ['correct|' + asked.entryId]);
  const original = await originalOf(handle, entity, asked.entryId);
  const noted = await noteOf(handle, entity, asked.entryId);
  if (noted) return replayOf(handle, entity, asked, newEventOf(asked, original, {}), noted);
  const ties = await Ties.tiesOf(handle, entity, original);
  await Ties.refuseBefore(handle, entity, original, ties, asked.settings, asked.currency);
  const { reversal, posted } = await write(handle, entity, asked, original, ties, newEventOf(asked, original, ties));
  const next = await Store.entry(handle, entity, posted.entry_id);
  await Ties.refuseIfLineMoves(handle, entity, original, next, ties);
  await Ties.carryMatches(handle, entity, ties, original, next, asked.by);
  const words = await require('./books-bill-twins').keepPayments(handle, entity, { entryId: reversal.entry_id, on: next.posting_date, by: asked.by, allocate: (event) => Books.postEntry(handle, entity, Object.assign({ type: 'allocation' }, event)) }); /* a marked bill keeps what was paid on it; what does not fit is said */
  await refuseSignedOff(handle, entity, [original, next, await Store.entry(handle, entity, reversal.entry_id)]);
  await Store.logChange(handle, entity, { by: asked.by, table_name: 'journal_entry', row_id: asked.entryId, field: 'corrected', old: asked.ref, new: posted.entry_id });
  return { ok: true, reversal_no: reversal.entry_no, reversal_id: reversal.entry_id, entry_no: posted.entry_no, entry_id: posted.entry_id, posting_date: posted.posting_date, reopened: reversal.reopened, words };
}

module.exports = { SIGNED_CODE, REASON_FITS, sourceRefFor, askOf, correct, heldSeat, mayCorrect };
