'use strict';
/* lib/ctp-answers.js — what the other installation answered to a queued event
   OWNER     cb-rail
   OWNS      the one answer set (taken, seen_before, older, refused), the refusals that can never pass, and what a dropped event takes with it (RAIL-247, RAIL-248)
   FLOW      answer -> row state (accepted, pending, failed) -> the events that hang on a failed one end with it
   CARD      05-ctp-and-cross-installation/ctp-return-path
   RISK      plain
   CALLED BY lib/ctpreturn.js (the receiver and the sender) and lib/ctptransport.js (reading the far answer)
*/
const withEntity = (entity_id, work) => require('../db').withEntity(entity_id, work);

/** a short text of the far side's, or null: kept for the log and the row, never trusted for more than that */
const farText = (body, key, max) => (body && typeof body[key] === 'string' ? body[key].slice(0, max) : null);
/** what the far side's body says beyond accepted or not: its answer word, its reason (RAIL-142 h: text only, capped), its refusal code */
const readFar = (body) => ({ far_answer: farText(body, 'answer', 20), far_why: farText(body, 'why', 300), far_code: farText(body, 'code', 60) });

/* ONE ANSWER SET for every event (RAIL-247): taken · seen_before (the same one again) · older (something newer is held, not used) · refused (not used; a refusal by status carries its own code) */
const SEEN_BEFORE = Object.freeze({ ok: true, applied: false, answer: 'seen_before', why: 'seen before — nothing changed' });
const OLDER = Object.freeze({ ok: true, applied: false, answer: 'older', why: 'older than what is held — not used' });
/* the refusals that trying again can never change. Every other one (lapsed membership, a chit or message not here yet, an unreadable file, nobody answering) is tried again. */
/* written as a pattern: this file READS these codes and raises none, so the code register must not count it as a raiser */
const NEVER_PASSES = /^CTP_EVENT_(BAD|TOO_LARGE|PARTY_MISMATCH|CHANGE_NOT_APPLIED)$/;
const neverPasses = (receipt) => receipt.status < 500 && NEVER_PASSES.test(String(receipt.far_code));
/* the far side took the envelope and did not use it: the sender must not show it as done */
const notApplied = (receipt) => receipt.accepted && (receipt.far_answer === 'older' || receipt.far_answer === 'refused');

/* what our screen says of it: our own sentence, never the other installation's words (they reach the chit's reader through ctp_unconfirmed) */
const LOST_WORDS = { older: 'older than what is held there', refused: 'the other installation did not take it' };
const lostWords = (receipt) => 'not applied on the other side: ' + LOST_WORDS[receipt.far_answer];

/**
 * R3-02 · a proposal event the far side REFUSED as a 409 (round replaced or closed, not the sender's to decide, lines changed) will never be accepted by trying again: it ends the row at once, so the later events
 * of its stream (statuses, messages, the next accept) are never held behind it (f_ctp_event_due hands out only the oldest pending row per chit, sender and party).
 */
const refusedForGood = (row, receipt) => !receipt.accepted && (neverPasses(receipt) || (receipt.status === 409 && (row.kind === 'proposal' || row.kind === 'proposal_decide')) || (receipt.status === 400 && row.kind === 'status')); /* RAIL-1128 M4: an event the far side says is malformed can never be accepted: it ends here, it does not hold the stream for ten hours */

/** a decision that ended without the other side's confirmation: the acceptance my copy was waiting on is released, so the round is offered again (or says it was replaced) instead of waiting for ever */
async function releaseWaiting(row) {
  await dropDependents(row);
  if (row.kind !== 'proposal_decide' || !row.event || !row.event.proposal_id) return;
  await withEntity(row.from_entity_id, (db) =>
    db.query("UPDATE chit_proposal SET decided_at = NULL, decided_by = NULL WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed'", [row.from_entity_id, row.event.proposal_id])
  );
}

/* an event that only makes sense after the dropped one (a file on that message, talk about that dispute, a decision on that proposal) would wait for it for ten hours: it ends with it */
const HANGS_ON = { message: ['message_id', ['attachment']], dispute_raise: ['dispute_id', ['dispute_message', 'dispute_resolve']], proposal: ['proposal_id', ['proposal_decide']] };
async function dropDependents(row) {
  const link = HANGS_ON[row.kind];
  if (!link || !row.event || !row.event[link[0]]) return;
  await withEntity(row.from_entity_id, (db) =>
    db.query(
      "UPDATE ctp_event_out SET status = 'failed', last_error = 'what it belongs to was refused by the other side' WHERE chit_id = $1 AND from_entity_id = $2 AND status = 'pending' AND kind = ANY($3::text[]) AND event->>$4 = $5 AND to_bridge_id = $6",
      [row.chit_id, row.from_entity_id, link[1], link[0], String(row.event[link[0]]), row.to_bridge_id]
    )
  );
}

/** where a queued event stands after an attempt: accepted | failed (retries spent, or it can never be sent) | pending (try again) */
function stateAfter(receipt, attempts, refusedForever, max) {
  if (receipt.accepted) return 'accepted';
  return receipt.permanent || refusedForever || attempts >= max ? 'failed' : 'pending';
}

/** nobody could judge it (our lookup failed, or theirs): the try is not counted */
const unjudged = (receipt) => !!receipt.notTried || (receipt.status === 503 && receipt.far_code === 'CTP_TRY_LATER');
/** the seconds to the next try of such a row: no try is counted, so the pause grows with the row's age */
const waitFor = (row, first, most) => Math.min(most, Math.max(first, Math.round((Date.now() - new Date(row.created_at).getTime()) / 1000) || 0));

/** the door's answer when the business an event comes from cannot be placed: a stamp naming no listed installation is counted by the sender, a lookup that failed is not */
const unplaced = (place) =>
  place.installation_key
    ? { ok: false, status: 503, code: 'CTP_PARTY_UNLISTED', why: 'this installation has that business marked as kept on an installation it does not list' }
    : { ok: false, status: 503, code: 'CTP_TRY_LATER', why: 'this installation cannot check that just now; try again later' };

module.exports = { unplaced, unjudged, waitFor, readFar, SEEN_BEFORE, OLDER, notApplied, lostWords, refusedForGood, releaseWaiting, stateAfter };
