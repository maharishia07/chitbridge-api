// @stage tested
// @stage-note The ONE status writer over lib/rail-status: validate (rail.move), write, stamp the freeze, tell the books, log the step, run the cancel legs. Lifted unchanged from routes/chits.js (LEAN-PLAN §8 #3) so lib no longer requires a route.
// CARD 01-rail-core-the-chit/chit-move
// OWNS  moveStatus(entity_id, chit_id, new_status, by, note, me) and its legs (cancelSentCopy, readThenWriteMove, readMoveHeader, writeOrConflict), the two cancel flags (stampCancelRequested, stampCancelConfirmed) and the bell of a move (ringStatus).
// CALLED BY  routes/chits.js (PUT /:chit_id/status · goods-in accept · the void door's flags) · lib/books-hooks.js (a posted counter sale closes through it) · lib/repeat-supply.js (the customer accepts) · lib/ctpreturn.js (the flags on a copy a request or a confirmation was sent to).
// FLOW  routes/chits.js or a lib door → moveStatus → withEntity → lib/rail-status statusGate (rail.move + compare-and-set) → freeze · books hook · timeline row → RAIL-106 return path (lib/ctpreturn onStatusMoved, from HERE and nowhere else) → bell → cancel legs
'use strict';
const cbLog = require('./logger');
const log = require('./logger');
const { withEntity } = require('../db');
const schema = require('./schema');
const railActions = require('./rail-actions');
const railStatus = require('./rail-status');
const disputeMay = require('./dispute-may');
const taxCopy = require('./tax-copy');
const FOLDER_INV = require('./folder-inventory');
const billPrivacy = require('./bill-privacy');
const { crossing, postMessageCopies } = require('./chit-crossing');
const { writeBillStep } = require('./chit-bill-step'); // the bill's own history step, written once (lifted out of this file for its size)
const ctpReturn = require('./ctpreturn'); // ⭐ RAIL-106 — the return path: a status another installation's party must hear of is queued here, from the one status writer

/**
 * the flag "cancel requested" on ONE party's copy (b195): the void route sets it on each local recipient, lib/ctpreturn on the copy of a recipient the request was sent to.
 * RAIL-new-1 (Athi 5 Dec): and ONE line in that party's OWN state_log — "<sender> withdrew this" — written here in the recipient's own context, once (the `voided` action is the one the other shop of a bill always sees, lib/bill-privacy SHARED_ACTIONS). The recipient's current_status is untouched: it is their answer.
 */
function stampCancelRequested(entity_id, chit_id, by_name, reason) {
  return withEntity(entity_id, async (db) => {
    const stamped = await db.query(
      `UPDATE chit_status
          SET cancel_requested_at = NOW(), cancel_requested_by = $2, cancel_reason = $3
        WHERE chit_id = $1 AND entity_id = $4`,
      [chit_id, by_name, reason, entity_id]
    );
    await db.query(
      `INSERT INTO state_log (chit_id, entity_id, action, action_by_identity_id, action_by_display_name, previous_status, new_status, detail)
       SELECT $1, $4, 'voided', NULL, $2, cs.current_status, cs.current_status, $3
         FROM chit_status cs
        WHERE cs.chit_id = $1 AND cs.entity_id = $4 AND cs.direction = 'received'
          AND NOT EXISTS (SELECT 1 FROM state_log sl WHERE sl.chit_id = $1 AND sl.entity_id = $4 AND sl.action = 'voided')`,
      [chit_id, by_name, String(by_name || 'The sender') + ' withdrew this', entity_id]
    );
    if (stamped.rowCount) await require('./chit-proposal').closeOpen(db, entity_id, chit_id, { id: null, name: by_name }); /* ORD-107: their open quote round closes with the withdrawal */
    return stamped;
  });
}
/** the flag "cancel confirmed" on the SENDER's copy (b197): set when a recipient that was asked cancels */
function stampCancelConfirmed(sender_id, chit_id, by_name) {
  return withEntity(sender_id, (db) =>
    db.query(
      `UPDATE chit_status
            SET cancel_confirmed_at = NOW(), cancel_confirmed_by = $2
          WHERE chit_id = $1 AND entity_id = $3`,
      [chit_id, by_name, sender_id]
    )
  );
}
/**
 * RAIL-106 (Athi, 25 Oct 11:15): an accepted, rejected or cancelled status rings (every other status pushes quietly, F15) the OTHER parties, the same on one installation or many. Locally it is lib/events.emit to the people named on
 * my copy's header (a business on another installation has no subscriber here: it is rung when the event arrives, lib/ctpreturn). One bell per move.
 */
async function ringStatus(entity_id, chit_id, new_status, header, byName) {
  const row = header && header.rows && header.rows[0];
  if (!(await require('./chit-proposal').usesRfq(entity_id, chit_id, row ? row.business_json || null : undefined))) return; /* only an international or proposal deal rings (DECISIONS 14:10): any other chit behaves as before */
  const others = (row && Array.isArray(row.all_recipients) ? row.all_recipients : []).map((item) => item && item.entity_id).filter((id) => id && String(id) !== String(entity_id));
  if (others.length) require('./events').emit([...new Set(others)], Object.assign({ id: chit_id }, require('./ctpreturn').statusEvent(new_status, byName || null))); /* F15: a status that does not ring is quiet — it repaints an open chit */
}

/** ORD-107: what every cancel of my own sent order leaves, in the cancel's own transaction: the time of it on the sent copy (the bill gate reads it) and my open quote round closed */
async function closeOwnCancel(db, entity_id, chit_id, { id, name, reason }) {
  if (await schema.hasColumn('chit_status', 'cancel_requested_at')) await db.query("UPDATE chit_status SET cancel_requested_at = NOW(), cancel_requested_by = $3, cancel_reason = $4 WHERE chit_id = $1 AND entity_id = $2 AND direction = 'sent'", [chit_id, entity_id, name || null, reason || null]);
  await require('./chit-proposal').closeOpen(db, entity_id, chit_id, { id, name });
}

/**
 * the sender's own cancel leg (T1-RAIL): my SENT copy goes through the same rail gate and the withdrawal message goes to the recipients.
 * The books are NOT called here (ACC-238): cancelLegs does it for every cancel of MY copy, sender or not. A sent copy the rail will not cancel stays, said in the log.
 */
async function cancelSentCopy(entity_id, chit_id, viewer, note, by) {
  const sent = await withEntity(entity_id, async (db) => {
    const gate = await railStatus.statusGate(db, entity_id, chit_id, 'cancelled', viewer, { copy: 'sent' });
    if (!gate.ok) return gate;
    await gate.write();
    if (!gate.noop) {
      await closeOwnCancel(db, entity_id, chit_id, { id: by.id || by.identity_id || null, name: by.name, reason: note });
    }
    return gate;
  });
  if (!sent.ok && sent.why !== 'not_received') log.warn('sent copy not cancelled', { chit_id, from: sent.from, why: sent.why });
  if (sent.ok && !sent.noop) await ctpReturn.onStatusMoved(entity_id, chit_id, { status: 'cancelled', previous_status: sent.from, copy: 'sent', by_name: by.name, note }); // RAIL-106: the withdrawn sent copy is told like any status move
  await postMessageCopies({
    chit_id,
    sender_entity_id: entity_id,
    sender_display_name: by.name,
    thread_type: 'external',
    msg_type: 'action',
    message_text: `[cancel requested] ${note || 'The sender has cancelled and requests you cancel your copy.'}`
  });
}
/** ORD-FIX O6: write the caller's OWN received copy (the gate said yes) — compare-and-set, so someone who moved it a moment ago wins; → `done` for the writer, a `conflict` stop for the loser */
async function writeOrConflict(verdict, done) {
  try {
    await verdict.write();
    return done;
  } catch (e) {
    if (e && e.code === 'status_conflict') return { stop: 'conflict', message: e.message };
    throw e;
  }
}
/** the copy the freeze reads, or the narrow header read: one statement either way */
async function readMoveHeader(db, chit_id, entity_id, new_status) {
  /**
   * ⭐ THE FREEZE'S COPY, READ HERE RATHER THAN IN ITS OWN TRANSACTION. G3 stamps the invoice when this
   * copy reaches `completed`, and it was re-reading the very row this transaction has open — a second
   * BEGIN · set_config · SELECT · COMMIT for chit_header, four trips to fetch what was already in hand.
   * ⚠️ Only on `completed`; every other status takes the narrow read below and nothing more.
   */
  const copy = new_status === 'completed' ? await taxCopy.copyOn(db, chit_id, entity_id) : undefined;
  /* ⚠️ AND THE NARROW READ IS THE ELSE, NOT AN EXTRA. The wide copy already carries sender_entity_id, so
     reading chit_header twice in one transaction — which is what the first cut of this left behind — was
     a statement spent on a column already on the row above. */
  const header =
    copy !== undefined
      ? { rows: copy ? [copy] : [] }
      : await db.query(
          /* purpose + business_json: what lib/bill-privacy needs to know this copy is a bill (same row, same trip) */
          `SELECT sender_entity_id, purpose, business_json, all_recipients FROM chit_header WHERE chit_id = $1 AND entity_id = $2`, /* all_recipients: who the bell rings (ringStatus), same row, same trip */
          [chit_id, entity_id]
        );
  return { copy, header };
}
/** true when a bill is being rejected with no reason: the reason is the note, and a bill's reject asks for it (a task keeps its own ask) */
function rejectLacksReason(new_status, note, header, entity_id) {
  return new_status === 'rejected' && !String(note || '').trim() && FOLDER_INV.docOf(header.rows[0], entity_id) === 'bill_received';
}
/** the refusals that name the status the copy is in: RAIL-173 taken_back · RAIL-216 paid (money is on the invoice I issued — a credit note, not a withdrawal) · ACC-265 has_credit_note (cancel the note first) */
const STOPS_WITH_STATUS = ['taken_back', 'paid', 'has_credit_note', 'match_held', 'taken_by_buyer', 'withdrawn_by_sender']; /* RAIL-1128 M1: match_held = the three-way match holds the bill (lib/match-hold) */
/** the stop a refused rail verdict makes: not_received → missing · RAIL-173 taken_back (the books took the bill back) · any other refusal but wrong_step → level; null when the move may go on */
function gateStop(verdict, previous_status) {
  if (verdict.ok) return null;
  if (verdict.why === 'not_received') return { stop: 'missing', why: verdict.why };
  if (STOPS_WITH_STATUS.includes(verdict.why)) return { stop: verdict.why, previous_status, notes: verdict.notes, held: verdict.held, sender_name: verdict.sender_name, purpose: verdict.purpose };
  return verdict.why === 'wrong_step' ? null : { stop: 'level', why: verdict.why };
}
/** the open-dispute count a move warns with (0 when it does not check, or the count could not be read) */
const openCountOf = async (db, press) => (press.checkDisputes ? (await disputeMay.openOn(db, press.chit_id, press.entity_id)) || 0 : 0);
/** Accept on a chit the books already took (an expense): refused by the one word */
const isBookedAccept = (new_status, header, entity_id) => new_status === 'accepted' && railActions.bookedRecord(FOLDER_INV.docOf(header.rows[0], entity_id));
/** the first half of a status move, inside the transaction: the verdict (rail-status statusGate), the open-dispute count, the copy the freeze reads, then the write — or a marker saying why it stopped */
async function readThenWriteMove(db, press) {
  const { entity_id, chit_id, new_status, note } = press;
  /* B1 RLS: own received-copy read — and the gate for everything below it */
  /* ⭐ R01 — THE ENGINE DECIDES (lib/rail.js move): level → my received copy → the transition table. This route reads
     ONLY my received copy, so "no copy" and "only the sent copy" are one answer here: not_received, said as the 404 it
     always was. ⭐ T1-RAIL: the read, the verdict and the write are lib/rail-status statusGate — the same one every door uses. */
  const verdict = await railStatus.statusGate(db, entity_id, chit_id, new_status, press.me, { matchOverride: !!press.matchOverride });
  const previous_status = verdict.from;
  const refused = gateStop(verdict, previous_status);
  if (refused) return refused;
  /* Idempotent: advancing to the status it is already in is a no-op success, not a 400. Fixes the
     "Cannot move from accepted to accepted" error when a self-chit's displayed copy diverges. */
  if (verdict.noop) return { stop: 'noop', previous_status };
  /* QA-131: a bulk step names the status it saw; a copy that moved since is REFUSED here, in the one writer, not moved on from where it now is */
  if (press.expectFrom && previous_status !== press.expectFrom) return { stop: 'from_changed', previous_status, expectFrom: press.expectFrom };
  if (!verdict.ok) return { stop: 'invalid', previous_status, allowed: verdict.allowed, why: verdict.why };
  /* the ONE open-dispute count (lib/dispute-may openOn, W2-RAIL R2). Closing never blocks on a dispute (C1 above), so an
     unreadable count (null, logged there) only loses the warning — delete and archive, which DO block, refuse on it. */
  const openCount = await openCountOf(db, press);
  const { copy, header } = await readMoveHeader(db, chit_id, entity_id, new_status);
  /* ⭐ FX-F10W2: REJECTING A BILL SAYS WHY (lib/workflow needsOf: reject → reason; the chit read answers actions.reject.needs). The
     reason is the note — it goes on the chit's history. Refused before the write, said; a task keeps its own ask. */
  if (rejectLacksReason(new_status, note, header, entity_id)) return { stop: 'reason', previous_status };
  /* ⭐ FW-29: an expense is a record the books took at send — Accept is greyed on the read (rail-actions forBill) and refused here by the same word */
  if (isBookedAccept(new_status, header, entity_id)) return { stop: 'booked', previous_status };
  const written = await writeOrConflict(verdict, { previous_status, openCount, header, copy });
  if (written.stop) return written;
  return Object.assign(written, await sameTransaction(db, press, written));
}
/** is the chit this move read a bill (billPrivacy.isBill over its header row) */
function isBillHeader(header, entity_id) {
  const headerRow = (header && header.rows && header.rows[0]) || null;
  return !!(headerRow && billPrivacy.isBill(headerRow, entity_id));
}
/** N7: an invoice's stamp is law: a failed required freeze fails closed (503, the transaction rolls back); a made one is written on this transaction */
async function stampFreezeIn(db, chit_id, entity_id, plan) {
  const freeze = (plan && plan.freeze) || null;
  if (freeze && freeze.failed && freeze.required) throw Object.assign(new Error('The invoice could not be stamped, so the bill was not completed. Try again.'), { status: 503, code: 'freeze_failed' });
  if (freeze && freeze.block) await taxCopy.stampFreeze(db, chit_id, entity_id, freeze.block);
}
/** the one warning a move may carry: closed with an open dispute, and/or a buyer with no pack — one sentence, or null */
async function disputeWarningOf(written, press) {
  const warnings = [written.openCount > 0 ? 'Chit closed with an OPEN dispute — by ' + press.by.name + '.' : null, await noPackBuyerWarning(press.entity_id, press.new_status, written.header)];
  return warnings.filter(Boolean).join(' ') || null;
}
/**
 * RAIL-1128 M5 · THE MOVE'S OWN TRANSACTION CARRIES ITS FACTS. The status write, the invoice freeze (N7), the timeline row and the event for the other installation commit together or not at all: a crash can no longer leave
 * a completed copy with no log row, no event (the remote shadow stayed accepted) or no stamp. The event is an OUTBOX row (ctp_event_out, numbered under the stream lock in THIS transaction: M7, two quick moves commit in the order they number);
 * the resend drains it after the commit. Only the books hook, the bell and the cancel legs stay after the commit, as they always were (never able to fail the move).
 * Returns { detail, disputeWarning, crossed, isBill }
 */
async function sameTransaction(db, press, written) {
  const { entity_id, chit_id, new_status, note, by, plan } = press;
  const isBill = isBillHeader(written.header, entity_id);
  await stampFreezeIn(db, chit_id, entity_id, plan);
  const disputeWarning = await disputeWarningOf(written, press);
  const detail = timelineDetail(note, written.previous_status, new_status, by.name, disputeWarning);
  if (!isBill) await timelineRowIn(db, chit_id, new_status, { previous_status: written.previous_status, detail, by });
  const crossed = isBill ? null : await ctpReturn.stageStatus(db, entity_id, chit_id, { status: new_status, previous_status: written.previous_status, by_name: by.name, note }, plan && plan.parties);
  return { detail, disputeWarning, crossed, isBill };
}
/** the non-bill timeline row, one per participant, through the delivery-agent fn on THIS transaction (crossingIn) */
function timelineRowIn(db, chit_id, new_status, press) {
  const { previous_status, detail, by } = press;
  const action = 'status_' + new_status;
  return require('./chit-crossing').crossingIn(db, 'SELECT chit_log_all($1,$2,$3,$4,$5,$6,$7)', [chit_id, action, by.id, by.name, previous_status, new_status, detail], (handle) =>
    handle.query(
      `INSERT INTO state_log (chit_id, entity_id, action, action_by_identity_id, action_by_display_name, previous_status, new_status, detail)
       SELECT $1, entity_id, $2, $3, $4, $5, $6, $7 FROM (SELECT DISTINCT entity_id FROM chit_status WHERE chit_id = $1) cs`,
      [chit_id, action, by.id, by.name, previous_status, new_status, detail]
    )
  );
}
/** QA-131: the 409 of a bulk step whose record is no longer in the status the page saw (register: status_from_changed) */
function fromChangedBody(now, expected) {
  return { error: 'Status changed', code: 'status_from_changed', message: `This chit is ${now} now, not ${expected} — look again, then choose again.`, current_status: now, expected_from: expected, why: 'from_changed' };
}
/**
 * ⭐ QA-131 · what the goods are for, said in the SAME call as the acceptance it decides (it was PUT /use first, then PUT /status: two calls, the first not repeatable once accepted).
 * The ONE writer of the choice stays lib/bill-use set(); this only orders it BEFORE the move and after the from-check, so a record that moved since is refused with nothing written.
 * → null (go on to the move) or a { code, body } refusal. Ordered, not atomic: the choice is changeable until accepted, so a move that then loses a race leaves a still-valid choice.
 */
async function foldUse(entity_id, chit_id, new_status, by, viewer, opts) {
  if (opts.use === undefined) return null;
  if (new_status !== 'accepted') return { code: 400, body: { error: 'Not needed', code: 'status_use_unneeded', message: 'What the goods are for is said with the acceptance only.', why: 'use_unneeded' } };
  const now = await receivedStatusOf(entity_id, chit_id);
  if (!now || now === new_status) return null; /* no copy: the move answers 404; already accepted: the move answers its no-op, the choice is settled */
  if (opts.from && now !== opts.from) return { code: 409, body: fromChangedBody(now, opts.from) };
  if (!railActions.move({ held: true, received: now }, viewer, new_status).ok) return null; /* the move refuses (level or step) and says why; nothing is written first */
  return saveUseChoice(entity_id, chit_id, opts.use, by);
}
/** my received copy's status, one read (null when I hold no received copy) */
async function receivedStatusOf(entity_id, chit_id) {
  const found = await withEntity(entity_id, (db) => db.query(`SELECT current_status FROM chit_status WHERE chit_id = $1 AND entity_id = $2 AND direction = 'received'`, [chit_id, entity_id]));
  return found.rows.length ? found.rows[0].current_status : null;
}
/** the buyer's choice through its ONE writer (lib/bill-use set); → null when saved, else the refusal in its own words */
async function saveUseChoice(entity_id, chit_id, goodsUse, by) {
  const saved = await require('./bill-use').set(entity_id, chit_id, { use: goodsUse }, { name: by.name });
  return saved.ok ? null : { code: saved.status || 400, body: { error: 'Not saved', code: 'use_refused', message: saved.message, why: 'use_refused' } };
}
/** the word for a move the rail or the copy stopped, OUTSIDE the transaction (the early returns are markers, see readThenWriteMove) → { code, body }, or null when the move went through */
function refusalOf(_pre, chit_id, new_status) {
  if (_pre.stop === 'missing') {
    return { code: 404, body: { error: 'Not found', message: 'Chit not found', why: _pre.why } };
  }
  /* the hat gate refuses a viewer / commenter before this route runs; the engine says the same if one ever gets here */
  if (_pre.stop === 'level') {
    return { code: 403, body: { error: 'Not permitted', message: railActions.WHY[_pre.why], why: _pre.why } };
  }
  if (_pre.stop === 'noop') {
    return { code: 200, noop: true, body: { message: `Already ${new_status}`, chit_id, status: new_status, noop: true } };
  }
  if (_pre.stop === 'from_changed') return { code: 409, body: fromChangedBody(_pre.previous_status, _pre.expectFrom) };
  if (_pre.stop === 'conflict') return { code: 409, body: { error: 'Status changed', code: 'status_conflict', message: _pre.message } };
  return stoppedBody(_pre, new_status);
}
/** the word for a move the rail stopped by its own rule (withdrawn · taken back · paid · booked · no reason · invalid), or null */
function stoppedBody(_pre, new_status) {
  const refusedWords = { withdrawn_by_sender: () => ({ ...railStatus.withdrawnBySenderSaid(_pre.sender_name, _pre.purpose), from: _pre.previous_status }), taken_back: () => railStatus.takenBackSaid(_pre.previous_status), paid: () => ({ ...railStatus.paidSaid(), from: _pre.previous_status }), has_credit_note: () => ({ ...railStatus.creditNoteSaid(_pre.notes), from: _pre.previous_status }), taken_by_buyer: () => ({ ...railStatus.takenByBuyerSaid(), from: _pre.previous_status }), match_held: () => ({ ...railStatus.matchHeldSaid(_pre.held), from: _pre.previous_status }) }; /* RAIL-173 · RAIL-216 · ACC-265 */
  if (refusedWords[_pre.stop]) return { code: 409, body: refusedWords[_pre.stop]() };
  if (_pre.stop === 'booked') return { code: 409, body: { error: 'Already booked', code: 'already_booked', why: 'already_booked', message: railActions.bookedRecord('expense').say, from: _pre.previous_status } };
  if (_pre.stop === 'reason') {
    return {
      code: 400,
      body: {
        error: 'Reason required',
        code: 'reason_required',
        message: 'Say why you are rejecting this bill — the reason goes on the bill.',
        why: 'reason_required'
      }
    };
  }
  if (_pre.stop === 'invalid') {
    return {
      code: 400,
      body: {
        error: 'Invalid transition',
        message: `Cannot move from ${_pre.previous_status} to ${new_status}`,
        allowed_transitions: _pre.allowed,
        why: _pre.why
      }
    };
  }
  return null;
}
/** the books hear of a move that reaches the ledger (after the commit, never awaited, never able to fail the status change) */
function tellBooks(entity_id, chit_id, new_status, action_by_id) {
  /**
   * ⭐⭐ THE BUYER'S ACCEPTANCE REACHES THE LEDGER (Athi, 2026-10-01: "a checking mechanism in the rail to allow it to the
   * sundry creditor"). A bill I RECEIVED posts as my purchase only once MY copy is accepted / in_progress / completed
   * (lib/books-hooks buyerGate) — and THIS is the one transition that says so. After the commit, never awaited, never
   * able to fail the status change; off it is one cached read. Idempotent on the chit (source_ref chit:<id>), so a
   * second door firing the same acceptance posts nothing twice.
   */
  /* FX-F10W2: a rejection / cancellation reaches the books too — it never posts, and the bill's Waiting row closes as "Rejected — not posted" */
  if (/^(accepted|in_progress|completed|rejected|cancelled)$/.test(new_status)) {
    try {
      const hooks = require('./books-hooks');
      setImmediate(() => hooks.afterChit(entity_id, chit_id, action_by_id));
    } catch (e) {
      require('./logger').warn('books.hook-not-reached', {
        entity_id,
        chit_id,
        status: new_status,
        error: String((e && e.message) || e),
        then: 'the nightly sweep posts or closes it'
      });
    }
  }
}
/** the timeline line of a move: a bill's own step (never fanned), or one log row per participant */
async function writeTimeline(entity_id, chit_id, new_status, press) {
  const { previous_status, header, detail, by, note } = press;
  const action_by_id = by.id,
    action_by_name = by.name;
  const _hrow = (header && header.rows && header.rows[0]) || null;
  /**
   * ⭐⭐ A BILL'S STATUS IS THE HOLDER'S OWN STEP (Athi, 2026-10-01: "goods verified and accounted are internal status, not
   * between two shops"). On a bill copy the change is written ONCE, as a bill_step at the level of the folder that owns it
   * (B-2100 for a bill I received, B-1300 for one I issued — internal by default, never external): my history only, or
   * nothing. It is no longer fanned into the other shop's timeline, feed or bell. Every other chit logs as it always did.
   */
  if (_hrow && billPrivacy.isBill(_hrow, entity_id)) {
    await writeBillStep(entity_id, chit_id, { code: billPrivacy.ownerCode(_hrow, entity_id), step: new_status, label: billPrivacy.STATUS_LABEL[new_status] || new_status, note: note || undefined }, { id: action_by_id, name: action_by_name });
  } else
    await crossing(
      entity_id,
      `SELECT chit_log_all($1,$2,$3,$4,$5,$6,$7)`,
      [chit_id, `status_${new_status}`, action_by_id, action_by_name, previous_status, new_status, detail],
      (db) =>
        db.query(
          `INSERT INTO state_log
           (chit_id, entity_id, action, action_by_identity_id,
            action_by_display_name, previous_status, new_status, detail)
           SELECT $1, entity_id, $2, $3, $4, $5, $6, $7
           FROM (SELECT DISTINCT entity_id FROM chit_status WHERE chit_id = $1) cs`,
          [chit_id, `status_${new_status}`, action_by_id, action_by_name, previous_status, new_status, detail]
        )
    );
}
/** the return leg of a recipient's cancel: the sender's copy is stamped "cancel confirmed" and told, when this copy was actually asked */
/**
 * ⭐⭐ THE RETURN LEG (b197) — Athi, 2026-09-02: *"on cancelling the requester should be notified as well
 * and his flag to set as cancelled, change from cancel requested to cancelled in the order copy as well."*
 *
 * A withdrawal without this is a request with no reply: the sender could see that they had ASKED and never
 * that anyone AGREED. b195 answers "somebody asked me"; this answers the opposite question, which is the
 * one the person who withdrew is actually holding.
 *
 * ⚠️ ONLY WHEN THIS COPY WAS ACTUALLY ASKED. A recipient may cancel for their own reasons and that is not a
 * reply to anything — reporting it to the sender as a confirmation would credit them with an agreement
 * nobody made. `cancel_requested_at` being set is what makes this an answer rather than a coincidence.
 *
 * ⚠️ WITHIN THE SENDER'S CONTEXT, NOT A NULL ONE. The b49 policy is `entity_id = NULLIF(current_setting(…),
 * '')::uuid`, so a null context matches NOTHING and the UPDATE would write nowhere, silently — the exact
 * mistake b195 shipped with, caught only by the end-to-end spec.
 */
async function confirmCancelToSender(entity_id, chit_id, header, by) {
  const action_by_name = by.name;
  try {
    if (await schema.hasColumn('chit_status', 'cancel_confirmed_at')) {
      const senderId = header.rows.length ? header.rows[0].sender_entity_id : null;
      const asked = await withEntity(entity_id, (db) =>
        db.query(`SELECT cancel_requested_at FROM chit_status WHERE chit_id = $1 AND entity_id = $2`, [chit_id, entity_id])
      );
      const wasAsked = !!(asked.rows[0] && asked.rows[0].cancel_requested_at);
      if (senderId && senderId !== entity_id && wasAsked) {
        await stampCancelConfirmed(senderId, chit_id, action_by_name);
        await ctpReturn.onCancelConfirmed(entity_id, chit_id, { by_name: action_by_name }); // RAIL-106: a sender on another installation gets its flag set there
        await postMessageCopies({
          chit_id,
          sender_entity_id: entity_id,
          sender_display_name: action_by_name,
          thread_type: 'external',
          msg_type: 'action',
          message_text: `[cancel confirmed] ${action_by_name} has cancelled their copy.`
        });
      }
    }
  } catch (e) {
    cbLog.fellBack('chits status: the cancel confirm was not stamped — the cancel stands without it', e);
  }
}
/**
 * a move to `cancelled`: the sender cancels ITS OWN copy and asks the others, a recipient confirms back to the sender; any other move has no cancel leg.
 * ACC-238: then, for EVERY cancel of MY copy by me (sender · a recipient · a counter sale to self that keeps one copy), the books take back what this entity posted for it —
 * keyed by the entity, own books only, through the ONE reversal (books-hooks takeBackCancelled → takeBackRefused). → what the books did, said on the 200 as `books`.
 */
async function cancelLegs(entity_id, chit_id, new_status, press) {
  if (new_status !== 'cancelled') return null;
  const { header, viewer, note, by } = press;
  const isSender = header.rows.length > 0 && header.rows[0].sender_entity_id === entity_id;
  // Sender cancel = a REQUEST, never a cross-entity write (Athi): the sender cancels ITS OWN copy and delivers a
  // flagged "[cancel requested]" message to the recipients; each recipient cancels its own copy at its own will.
  if (isSender) await cancelSentCopy(entity_id, chit_id, viewer, note, by);
  else await confirmCancelToSender(entity_id, chit_id, header, by);
  return require('./books-hooks').takeBackCancelled(entity_id, chit_id, by.id);
}
/**
 * ⭐ ACC-377 · an ACCEPT says plainly when the books are waiting (no rate for the day, the seller not on the supplier list) — a read after the commit (the hook itself stays after-commit and
 * never awaited, Athi 1 Oct); a failed read says nothing and never fails the move. → the sentence, or null.
 */
async function booksWaitingOn(entity_id, chit_id, new_status) {
  if (new_status !== 'accepted') return null;
  try {
    return (await require('./books-waits').waitsFor(entity_id, chit_id)) || null;
  } catch (e) {
    cbLog.fellBack('chits status: the books sentence was not read — the accept stands without it', e);
    return null;
  }
}
/** the 200 of a status that really moved */
function movedAnswer(done) {
  const { chit_id, previous_status, new_status, disputeWarning, booksOnCancel, booksWaiting, crossed } = done;
  return {
    code: 200,
    moved: true,
    body: {
      message: `Chit ${new_status}`,
      warning: [disputeWarning, booksWaiting].filter(Boolean).join(' ') || null, // C1: set when a disputed chit was closed anyway (UI shows who + that it was open) · ACC-377: + the books' waiting sentence on an accept
      chit_id,
      previous_status,
      new_status,
      ...ctpReturn.answerOf(crossed), // RAIL-106: { ctp: { queued, seq } } when a party on another installation was told (resent until it accepts), { ctp: { queued: 0, why } } when it could not be queued
      ...(booksOnCancel ? { books: booksOnCancel } : {}) // H3 (only when the cancel touched the books — every other move answers as it always did): the reversal the cancel posted (entry_no · reverses), { none } when nothing was posted, { refused } in words
    }
  };
}
/** the timeline sentence of a move: the note as written, else "changed from … to … by …"; an open dispute closed anyway is added to it */
function timelineDetail(note, previous_status, new_status, byName, disputeWarning) {
  return (note || `Status changed from ${previous_status} to ${new_status} by ${byName}`) + (disputeWarning ? ` ⚠ ${disputeWarning}` : '');
}

/** XC-1119: a buyer whose country has NO PACK accepting an invoice from ANOTHER country is warned (lib/no-pack-words.buyerWarningFor) — never blocked; null for any other step */
const noPackBuyerWarning = (entity_id, new_status, header) => (new_status === 'accepted' ? require('./no-pack-words').buyerWarningFor(entity_id, ((header.rows || [])[0] || {}).sender_entity_id) : null);
/** RAIL-1128 M1: the 400 of a match-hold override that gives no reason; null otherwise */
function matchOverrideRefusal(note, bulkAsk) {
  if (!bulkAsk.matchOverride || String(note || '').trim()) return null;
  return { code: 400, body: { error: 'Reason required', code: 'reason_required', why: 'match_override_reason', message: 'Say why you accept a bill the three-way match holds — the reason goes on the bill.' } };
}
/** the note with the override's words in front of the reason, when a match hold was accepted past */
const matchOverrideNote = (note, bulkAsk) => (bulkAsk.matchOverride ? 'Accepted past the three-way match hold: ' + String(note).trim() : note);
/** the freeze block of an invoice is prepared before the transaction opens (only a completed bill has one) */
const freezeFor = (new_status, chit_id, entity_id) => (new_status === 'completed' ? taxCopy.prepareFreeze(chit_id, entity_id) : null);
/**
 * ⭐⭐ ONE TRANSITION, MANY DOORS (Athi, 2026-10-01: "one fact, three doors"). The body of PUT /:chit_id/status, lifted
 * out unchanged so that goods-in (POST /:chit_id/deliver-lines, all lines received) moves a bill to `accepted` through the
 * SAME validation, timeline row, ledger hook and cancel legs as Intake — never a second status writer.
 * → { code, body, moved?, noop? }  — the caller answers with code/body; `moved` = a status actually changed.
 */
async function moveStatus(entity_id, chit_id, new_status, by, note, viewer, opts) {
  const bulkAsk = opts || {}; /* QA-131: { from, use } only a bulk step sends — absent, this is the single move exactly as before */
  /* ⭐ R01: the transition table that lived here (validTransitions) is the rail engine's TRANSITIONS now, verbatim, and the
         decision is rail.move — the same function GET /chits/:id answers `actions` with. `viewer` = railActions.meOf(req). */
  if (!viewer) throw new Error('moveStatus: who is moving it (railActions.meOf(req)) is required');
  // C1 (per Athi 2026-07-05): closing a DISPUTED chit (completed/cancelled) is ALLOWED, but we WARN + record WHO did it
  // (surfaced to the UI + written to the timeline). Archive/delete still hard-block — a separate, stricter rule.
  const _checkDisputes = ['completed', 'cancelled'].includes(new_status) && (await schema.hasTable('chit_disputes'));
  /* RAIL-1128 M1: clearing a three-way match hold needs a reason; it goes on the bill's history in front of the note */
  const lacking = matchOverrideRefusal(note, bulkAsk);
  if (lacking) return lacking;
  note = matchOverrideNote(note, bulkAsk);
  const folded = await foldUse(entity_id, chit_id, new_status, by, viewer, bulkAsk);
  if (folded) return folded;
  /* RAIL-1128 M5/N7: what the transaction needs from OTHER connections is read before it opens (a held connection must not wait on a second): the other installations' parties, the invoice stamp's figures */
  const plan = { parties: await ctpReturn.remoteParties(entity_id, chit_id), freeze: await freezeFor(new_status, chit_id, entity_id) };
  const _pre = await withEntity(entity_id, (db) => readThenWriteMove(db, { entity_id, chit_id, new_status, me: viewer, note, by, plan, checkDisputes: _checkDisputes, expectFrom: bulkAsk.from, matchOverride: !!bulkAsk.matchOverride }));
  /* ⭐ the early returns, OUTSIDE the transaction — see the note above on why they are markers */
  const refusal = refusalOf(_pre, chit_id, new_status);
  if (refusal) return refusal;
  const previous_status = _pre.previous_status;
  tellBooks(entity_id, chit_id, new_status, by.id);
  const disputeWarning = _pre.disputeWarning;
  // One log row per participant — a CROSS-entity write, so via the b50 delivery-agent fn chit_log_all
  // (validated: caller must be a participant). Fallback = the legacy INSERT...SELECT when b50 isn't applied.
  const detail = _pre.detail;
  if (_pre.isBill) await writeTimeline(entity_id, chit_id, new_status, { previous_status, header: _pre.header, detail, by, note }); /* a bill's step is the holder's own, best-effort by design (lib/bill-privacy): never crosses, never fails the move */
  const crossed = _pre.crossed;
  if (crossed && crossed.queued) ctpReturn.kick(); /* the outbox row committed with the move: try once now */
  await ringStatus(entity_id, chit_id, new_status, _pre.header, by.name); /* RAIL-106: accepted · rejected · cancelled ring the other parties */

  const booksOnCancel = await cancelLegs(entity_id, chit_id, new_status, { header: _pre.header, viewer, note, by });
  const booksWaiting = await booksWaitingOn(entity_id, chit_id, new_status);
  return movedAnswer({ chit_id, previous_status, new_status, disputeWarning, booksOnCancel, booksWaiting, crossed });
}

module.exports = { closeOwnCancel, writeBillStep, moveStatus, stampCancelRequested, stampCancelConfirmed, ringStatus, movedAnswer, refusalOf };
