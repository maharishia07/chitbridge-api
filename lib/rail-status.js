// @stage tested
// @stage-note The ONE write of a chit copy's status: read my copy, ask the rail (rail.move), then write. moveStatus and every door that moves a status call it.
// CARD 01-rail-core-the-chit/status-the-one-status-writer
// OWNS  the ONE write of a chit copy's status (compare-and-set).
// CALLED BY  lib/chit-move.js moveStatus · lib/assign-chit.js · routes/actors.js · the void and cancel doors · lib/ctpreturn.js (mirror: a status another installation decided).
// FLOW  door opens its transaction → statusGate (read → rail.move) → write() [UPDATE … AND current_status = read RETURNING] → 409 for the loser
'use strict';
/**
 * lib/rail-status.js — ⭐⭐ THE ONE STATUS WRITE (T1-RAIL, 2026-10-14 · RC1 / DSP-ONE).
 *
 * Five doors wrote `chit_status.current_status` without asking the rail: auto-assign, assign-bulk, the co-assist pull and
 * push (all → pending) and the void route (→ cancelled — even from `completed`, which lib/rail.js forbids). The truth forked:
 * the action bar said one thing, the doors did another.
 *
 * ⭐ This is moveStatus's own read → rail.move → UPDATE, lifted so a door that already holds the row in ITS transaction can use
 * it there (calling moveStatus whole from inside would open a second transaction on a row the first one has locked, and fan an
 * internal assignment into the other party's timeline). moveStatus calls it; so does every other door. There is no other
 * `SET current_status` in lib/ or routes/ — tests/rail-status.test.cjs scans for one.
 *
 * ⭐ ORD-FIX O6: write() is compare-and-set — a copy that moved since the read refuses with a 409 `status_conflict` (never last-write-wins).
 *
 * statusGate(db, entity_id, chit_id, to, me, opts) — on the caller's open transaction `db` (withEntity(entity_id)):
 *   opts.copy  'received' (default) · 'sent' — which of MY copies moves
 *   opts.from  the copy's status when the caller already read it in this same transaction (saves the read)
 *   → { ok, why?, allowed?, noop?, from, copy, write }   — the rail's verdict (why is ALWAYS a rail.WHY key), plus write():
 *     write() runs the UPDATE when ok; a noop writes nothing; a refused verdict THROWS (a door can never write past a no).
 *
 * ⚠️ THE SENT COPY. The rail moves "my received copy" (rail.js header). A sender withdrawing ITS OWN copy is gated by the SAME
 * table over that copy's own status — the copy's status sits in the engine's `received` slot because it is the copy moving.
 * No second table. A copy that does not exist answers not_received, and the door decides what that means for it.
 */
const railActions = require('./rail-actions');

/* the copies a status lives on; each SQL below names its direction as a literal so the reads stay plain to RLS and to tests */
const COPIES = ['received', 'sent'];

/**
 * THE UPDATE ITSELF — the only SQL in the product that sets a chit copy's status, shared by write() and mirror() below.
 * ⭐ ORD-FIX O6: COMPARE-AND-SET. The write names the status the gate read; if another person moved the copy meanwhile no row
 * matches, and the loser is told (409 status_conflict) instead of overwriting — the winner's books hook is the only one that fired.
 */
function setStatus(db, to, chit_id, entity_id, copy, from) {
  return db.query(
    `UPDATE chit_status SET current_status = $1, updated_at = NOW()
        WHERE chit_id = $2 AND entity_id = $3 AND direction = '${copy}' AND current_status = $4
        RETURNING chit_id`,
    [to, chit_id, entity_id, from]
  );
}

/**
 * RAIL-106 · THE MIRROR of a status another installation decided. The party that moved its copy is on ANOTHER installation; its rail already said yes THERE
 * (lib/rail.js ran in that database), so this installation does not re-decide the step — it records the fact on its OWN shadow of that party's chit_status row, so
 * every reader (chit_participants, the timeline, the chit sheet) reads it as it does in one database. Not a second writer of the truth: the same UPDATE (setStatus),
 * on a row whose owner is a remote stub, called only by lib/ctpreturn.js apply after the door checked the sender's installation.
 *
 * db = a transaction under withEntity(<the remote party's stub entity>). A missing shadow is created (an INSERT, no status write).
 * @returns {Promise<'created'|'moved'|'same'>}
 */
async function mirror(db, entity_id, chit_id, to, copy) {
  if (!COPIES.includes(copy)) throw new Error('rail-status: copy must be received or sent, not "' + copy + '"');
  const existing = await db.query(`SELECT current_status FROM chit_status WHERE chit_id = $1 AND entity_id = $2 AND direction = '${copy}'`, [chit_id, entity_id]);
  if (!existing.rows.length) {
    await db.query('INSERT INTO chit_status (chit_id, entity_id, current_status, direction) VALUES ($1, $2, $3, $4)', [chit_id, entity_id, to, copy]);
    return 'created';
  }
  if (existing.rows[0].current_status === to) return 'same';
  const done = await setStatus(db, to, chit_id, entity_id, copy, existing.rows[0].current_status);
  if (!done.rowCount) throw Object.assign(new Error('the shadow moved meanwhile'), { status: 409, code: 'status_conflict' });
  return 'moved';
}

/* RAIL-173: a received copy cannot leave rejected / cancelled for a live status once the books hold the chit's reversal (chit:<id> posts once ever) */
const TAKEN_BACK_FROM = /^(rejected|cancelled)$/, REOPENS_TO = /^(pending|accepted|in_progress|completed)$/;
/** RAIL-173: is this move a revival of a bill the books took back? Read only, on the caller's own handle; books off / never posted → false. Asked only for a move OUT of rejected/cancelled. */
async function revivesTakenBack(db, entity_id, chit_id, copy, from, to) {
  if (copy !== 'received' || !(TAKEN_BACK_FROM.test(String(from)) && REOPENS_TO.test(String(to)))) return false;
  return require('./books-hooks').wasTakenBack(entity_id, chit_id, db);
}

/** RAIL-173: the refusal statusGate returns for a revival; its write() throws so no door can save it by mistake */
const takenBackVerdict = (from, copy) => ({ ok: false, why: 'taken_back', from, copy, write: async () => { throw new Error('rail-status: this bill was taken back by the books'); } });

/** RAIL-173: the taken_back refusal when a rail-allowed move revives a bill the books took back, else null */
async function takenBackRefusal(db, entity_id, chit_id, { copy, from, to, verdict }) {
  const revives = verdict.ok && (await revivesTakenBack(db, entity_id, chit_id, copy, from, to));
  return revives ? takenBackVerdict(from, copy) : null;
}

/** RAIL-216: the refusal statusGate returns when the invoice I SENT has money on it; its write() throws so no door can save past it */
const paidVerdict = (from, copy) => ({ ok: false, why: 'paid', from, copy, write: async () => { throw new Error('rail-status: this invoice has a payment on it'); } });

/** RAIL-216: the paid refusal when the invoice I ISSUED is withdrawn (to cancelled or rejected, the rail's own WITHDRAWN list, either of my copies) after money was applied (lib/chit-paid: any amount above 0), else null.
 * RAIL-218: the same refusal when I REJECT a bill I received after paying it (the one paidFactsOf, side received: my stamp or my books) (the buyer's side of the same payment; the way out is a credit note, never a reject). */
async function paidRefusal(db, entity_id, chit_id, { copy, from, to, verdict }) {
  if (!(verdict.ok && !verdict.noop && railActions.WITHDRAWN.includes(to))) return null; /* both sides are asked below: the invoice I issued (bill_issued) and the bill I received and paid (bill_received) */
  const chitPaid = require('./chit-paid');
  /* RAIL-1128 M3: the buyer's own CANCEL of a bill it paid is the same withdrawal as its reject: both sides asked for every WITHDRAWN target (was: received side only for 'rejected'; a cancel reversed the purchase and left the payment standing) */
  const paid = (await chitPaid.paidFactsOf(db, entity_id, chit_id)) || (await chitPaid.paidFactsOf(db, entity_id, chit_id, 'received'));
  return paid ? paidVerdict(from, copy) : null;
}

/** ACC-265: the refusal statusGate returns when the bill I SENT has a live credit note against it; its write() throws so no door can save past it. notes = the note chit ids, for the screen */
const creditNoteVerdict = (from, copy, notes) => ({ ok: false, why: 'has_credit_note', notes, from, copy, write: async () => { throw new Error('rail-status: this bill has a credit note against it'); } });

/** ACC-265: the has_credit_note refusal when the bill I ISSUED is withdrawn (to cancelled or rejected) while a live credit note stands against it (lib/credit-cap liveNotesAgainst — the cap's reader and lock), else null. Asked AFTER paid: a paid bill keeps saying paid. */
async function creditNoteRefusal(db, entity_id, chit_id, { copy, from, to, verdict }) {
  if (!(verdict.ok && !verdict.noop && railActions.WITHDRAWN.includes(to))) return null; /* ACC-265b: rejected is a withdrawal too — the books reverse it as they reverse a cancel (rail-actions WITHDRAWN, the one list) */
  const notes = await require('./credit-cap').liveNotesAgainst(db, entity_id, chit_id);
  return notes.length ? creditNoteVerdict(from, copy, notes.map((row) => row.chit_id)) : null;
}

/** RAIL-1128 M8: a withdrawn copy (rejected / cancelled) never jumps to completed: it was never accepted, so the freeze and the books hook would run on a bill nobody took. The way back is accepted (or pending / in_progress), then complete. The engine table (rail.js TRANSITIONS) still lists completed: that is an engines change; this is the api's refusal of it. */
const SKIPS_ACCEPT_FROM = /^(rejected|cancelled)$/;
const skipsAcceptVerdict = (from, copy) => ({ ok: false, why: 'wrong_step', allowed: ['accepted', 'pending', 'in_progress'], from, copy, write: async () => { throw new Error('rail-status: a withdrawn copy is accepted again before it completes'); } });
/** RAIL-1128 M8: the wrong_step refusal for rejected / cancelled → completed (no read), else null */
function skipsAcceptRefusal({ copy, from, to, verdict }) {
  return verdict.ok && !verdict.noop && to === 'completed' && SKIPS_ACCEPT_FROM.test(String(from)) ? skipsAcceptVerdict(from, copy) : null;
}

/** RAIL-1128 M1: the refusal statusGate returns when the three-way match holds the bill I received; its write() throws so no door can save past it. held = lib/match-hold holdFor's answer */
const matchHeldVerdict = (from, copy, held) => ({ ok: false, why: 'match_held', held, from, copy, write: async () => { throw new Error('rail-status: this bill is held by the three-way match'); } });
/** RAIL-1128 M1: the match_held refusal when my RECEIVED invoice, not yet accepted, moves to accepted / in_progress / completed while it charges more than was received beyond match_tolerance_pct (lib/match-hold, the same computation as GET /till/match); a person clears it by moving WITH a reason (opts.matchOverride + note), else null. A failed read throws: never "fine". */
async function matchHeldRefusal(db, entity_id, chit_id, { copy, from, to, verdict, matchOverride }) {
  const hold = require('./match-hold');
  if (!(verdict.ok && !verdict.noop && copy === 'received' && hold.GUARDED.includes(to) && hold.BEFORE_ACCEPT.test(String(from)))) return null;
  if (matchOverride) return null;
  const held = await hold.holdFor(db, entity_id, chit_id);
  return held ? matchHeldVerdict(from, copy, held) : null;
}

/** RAIL-1128 L-F-02: the refusal when the credit note I SENT was already taken by the other side; its write() throws */
const takenByBuyerVerdict = (from, copy) => ({ ok: false, why: 'taken_by_buyer', from, copy, write: async () => { throw new Error('rail-status: the buyer accepted this credit note'); } });
const TAKEN = /^(accepted|in_progress|partial|completed)$/;
/** RAIL-1128 L-F-02: a credit note I sent is not withdrawn (cancelled / rejected) once another party's copy is accepted: the buyer's books already hold the purchase return and a void on my side moved nothing there (payable 14,334 against 11,001 by hand). The way out is a debit note from the buyer, or the buyer cancelling its own copy. The other copies' statuses are read through chit_participants, the rail's own sanctioned read. Else null. */
async function creditNoteTakenRefusal(db, entity_id, chit_id, { copy, from, to, verdict }) {
  if (!(verdict.ok && !verdict.noop && copy === 'sent' && railActions.WITHDRAWN.includes(to))) return null;
  const mine = await db.query(`SELECT purpose FROM chit_header WHERE chit_id = $1 AND entity_id = $2`, [chit_id, entity_id]);
  if (!(mine.rows[0] && mine.rows[0].purpose === 'credit_note')) return null;
  const parties = await db.query('SELECT entity_id, current_status FROM chit_participants($1)', [chit_id]);
  return parties.rows.some((row) => String(row.entity_id) !== String(entity_id) && TAKEN.test(String(row.current_status))) ? takenByBuyerVerdict(from, copy) : null;
}
/** the words of that refusal */
const TAKEN_BY_BUYER_SAID = Object.freeze({ error: 'Cannot withdraw', code: 'taken_by_buyer', why: 'taken_by_buyer', message: 'The buyer has accepted this credit note and booked it, so it cannot be withdrawn from your side. The buyer cancels its own copy, or you issue a debit note for the amount.' });

/** RAIL-new-1: what a withdrawn chit is called in the words, by its purpose (an invoice is a bill to the buyer); anything else is an order */
const WITHDRAWN_NOUN = Object.freeze({ invoice: 'bill', credit_note: 'credit note', debit_note: 'debit note' });
/**
 * RAIL-new-1 · THE ONE BUILDER of the words "the sender withdrew this" — the 409 a press gets AND the sentence Accept is greyed with on the chit read, so the two can never differ.
 * It names the SENDER (the seller who withdrew a bill, the buyer who withdrew an order), never a fixed party. A screen branches on `why`, never on the sentence.
 */
function withdrawnBySenderSaid(senderName, purpose) {
  const who = String(senderName || '').trim() || 'The sender';
  const noun = WITHDRAWN_NOUN[purpose] || 'order';
  return { error: 'Withdrawn by ' + who, code: 'withdrawn_by_sender', why: 'withdrawn_by_sender', message: who + ' withdrew this ' + noun + ', so it cannot be accepted or worked on. Reject it, or ask ' + who + ' to send it again as a new ' + noun + '.' };
}
/** AT-F-01 (walk AT, 22 Nov): the refusal when the sender withdrew the order I received and I try to take it up; its write() throws so no door can save past it. Carries the sender's name and the purpose for the words. */
const withdrawnBySenderVerdict = (from, copy, sender) => ({ ok: false, why: 'withdrawn_by_sender', sender_name: sender.name, purpose: sender.purpose, from, copy, write: async () => { throw new Error('rail-status: the sender withdrew this order'); } });
const TAKES_UP = /^(accepted|in_progress|partial|completed)$/;
/** RAIL-new-1: the sender's name when the sender's own copy of the chit stands cancelled, from the participants chit_participants answered (entity_id, current_status, display_name); null when it does not (or I am the sender). The ONE reader: the refusal below and the chit read both use it. */
function withdrawnBy(participants, senderId, myId) {
  if (!senderId || String(senderId) === String(myId) || !Array.isArray(participants)) return null;
  const row = participants.find((item) => String(item.entity_id) === String(senderId) && item.current_status === 'cancelled');
  return row ? { name: row.display_name || null } : null;
}
/**
 * ORD-107 · IS THIS CHIT CLOSED FOR ME: the sender's copy is cancelled (withdrawnBy, the one reader) · or my own copy is cancelled or rejected · and, for DELIVERIES only (opts.deliveries),
 * every other party is out (after a rejection a new round or a correction goes on). The real status only, never the flag cancel_requested_at.
 * → { by: 'sender' | 'own' | 'others', status, at, name } or null. `status` is the one that closed it.
 */
function closedAmong(participants, senderId, myId, opts = {}) {
  const out = (row) => !railActions.deliveryOn(row.current_status).ok;
  const said = (by, row) => ({ by, status: row.current_status, at: row.updated_at || new Date(), name: row.display_name || null });
  if (withdrawnBy(participants, senderId, myId)) return said('sender', participants.find((item) => String(item.entity_id) === String(senderId) && item.current_status === 'cancelled'));
  const own = participants.find((item) => String(item.entity_id) === String(myId) && out(item));
  if (own) return said('own', own);
  const others = participants.filter((item) => String(item.entity_id) !== String(myId));
  return opts.deliveries && others.length && others.every(out) ? said('others', others[0]) : null;
}
/** my own rows judged by my RECEIVED copy when I hold one: on a self-chit a cancel closes both copies and a reopen opens the received one alone */
function judgedOnReceived(participants, myId, received) {
  if (!received) return participants;
  const mine = participants.find((item) => String(item.entity_id) === String(myId)) || { entity_id: myId };
  return participants.filter((item) => String(item.entity_id) !== String(myId)).concat([Object.assign({}, mine, { current_status: received })]);
}
/** closedAmong over my copy of the chit; null too for a chit I hold no copy of. The caller hands a real chit id. */
async function closedFor(db, entity_id, chit_id, opts) {
  const mine = await db.query('SELECT sender_entity_id FROM chit_header WHERE chit_id = $1 AND entity_id = $2', [chit_id, entity_id]);
  if (!mine.rows.length) return null;
  const parties = await db.query('SELECT entity_id, current_status, display_name, updated_at FROM chit_participants($1)', [chit_id]);
  const received = await db.query(`SELECT current_status FROM chit_status WHERE chit_id = $1 AND entity_id = $2 AND direction = 'received'`, [chit_id, entity_id]);
  const judged = judgedOnReceived(parties.rows, entity_id, received.rows[0] && received.rows[0].current_status);
  const closed = closedAmong(judged, mine.rows[0].sender_entity_id, entity_id, opts);
  return closed && Object.assign(closed, { at: (await closedOnMyTimeline(db, entity_id, chit_id)) || closed.at });
}
/** throws the 409 ORDER_WITHDRAWN when the chit is closed for me: `act` completes "it cannot be ..." */
async function refuseClosed(db, entity_id, chit_id, act) {
  const closed = await closedFor(db, entity_id, chit_id);
  if (!closed) return;
  const word = closed.status === 'rejected' ? 'turned down' : 'cancelled';
  throw Object.assign(new Error('This order was ' + word + ', so it cannot be ' + act + '. Nothing was saved.'), { status: 409, refused: true, code: 'ORDER_WITHDRAWN', title: 'Order cancelled' });
}
/** when it closed, from MY history line of it (a withdrawal is written on each party's own timeline); a status row's updated_at also moves on a star, an archive or a read mark */
async function closedOnMyTimeline(db, entity_id, chit_id) {
  const line = await db.query(
    `SELECT max(created_at) AS at FROM state_log WHERE chit_id = $1 AND entity_id = $2 AND (action = 'voided' OR new_status IN ('cancelled', 'rejected'))`,
    [chit_id, entity_id]
  );
  return (line.rows[0] && line.rows[0].at) || null;
}
/**
 * RAIL-new-1 · the sender withdrew this chit (its own copy stands cancelled): MY accept and complete (and reprice, ACC-323: a withdrawn chit is not priced) are greyed with the same words the 409 carries (rail-status withdrawnBySenderSaid, the one builder).
 * header = my copy's chit_header row, participants = chit_participants rows (the sender's own copy is read through the one reader rail-status.withdrawnBy). My status is untouched: it is my own answer (lib/chits-cancel-flag). Reject stays open, to confirm the withdrawal.
 */
function forWithdrawn(actions, header, participants, myId) {
  const gone = header && withdrawnBy(participants, header.sender_entity_id, myId);
  if (!gone || !actions) return actions;
  const said = withdrawnBySenderSaid(gone.name, header.purpose);
  const out = Object.assign({}, actions);
  for (const key of ['accept', 'complete', 'reprice']) if (out[key] && out[key].ok) out[key] = { ok: false, why: 'withdrawn_by_sender', say: said.message };
  return out;
}
/** AT-F-01: my RECEIVED copy takes no accept / work step once the SENDER's own copy stands cancelled (read through chit_participants, the one cross-entity read the rail already makes); my own cancel or reject of my copy stays reopenable (M8). Else null. */
async function withdrawnBySenderRefusal(db, entity_id, chit_id, { copy, from, to, verdict }) {
  if (!(verdict.ok && !verdict.noop && copy === 'received' && TAKES_UP.test(String(to)))) return null;
  const mine = await db.query('SELECT sender_entity_id, purpose FROM chit_header WHERE chit_id = $1 AND entity_id = $2', [chit_id, entity_id]);
  const sender = mine.rows[0] && mine.rows[0].sender_entity_id;
  if (!sender || String(sender) === String(entity_id)) return null;
  const parties = await db.query('SELECT entity_id, current_status, display_name FROM chit_participants($1)', [chit_id]);
  const closed = closedAmong(parties.rows, sender, entity_id); /* ORD-107: the one question; only the SENDER's withdrawal refuses here (my own cancel stays reopenable, M8) */
  return closed && closed.by === 'sender' ? withdrawnBySenderVerdict(from, copy, { name: closed.name, purpose: mine.rows[0].purpose }) : null;
}

/** the refusals the books and the money add to the rail's table, asked in one place: RAIL-173 a bill the books took back may not reopen · RAIL-216 an invoice with a payment on it is reversed by a credit note, never withdrawn · ACC-265 a bill with a live credit note is cancelled only after the note is; else null */
async function sideRefusal(db, entity_id, chit_id, facts) {
  return (await takenBackRefusal(db, entity_id, chit_id, facts)) || skipsAcceptRefusal(facts) || (await withdrawnBySenderRefusal(db, entity_id, chit_id, facts)) || (await creditNoteTakenRefusal(db, entity_id, chit_id, facts)) || (await matchHeldRefusal(db, entity_id, chit_id, facts)) || (await paidRefusal(db, entity_id, chit_id, facts)) || (await creditNoteRefusal(db, entity_id, chit_id, facts));
}

/** ask the rail whether this copy of the chit may move to `to`: returns the rail verdict plus write(), which saves the move (409 when someone else moved it first); throws on a bad copy, no actor or a refusal at write time */
async function statusGate(db, entity_id, chit_id, to, actor, opts) {
  const options = opts || {};
  const copy = options.copy || 'received';
  if (!COPIES.includes(copy)) throw new Error('rail-status: copy must be received or sent, not "' + copy + '"');
  if (!actor) throw new Error('rail-status: who is moving it (railActions.meOf(req)) is required');
  let from = options.from;
  if (from === undefined) {
    const existing = await db.query(
      `SELECT current_status FROM chit_status
        WHERE chit_id = $1 AND entity_id = $2 AND direction = '${copy}'`,
      [chit_id, entity_id]
    );
    from = existing.rows.length ? existing.rows[0].current_status : null;
  }
  const verdict = railActions.move({ held: true, received: from || null }, actor, to);
  /* RAIL-173: BEFORE any write — every door that reaches this gate (the status route, goods-in, assign pull / push / auto) gets it */
  const stopped = await sideRefusal(db, entity_id, chit_id, { copy, from, to, verdict, matchOverride: !!options.matchOverride });
  if (stopped) return stopped;
  const write = async () => {
    if (!verdict.ok) throw new Error('rail-status: the rail refused ' + from + ' → ' + to + ' (' + verdict.why + ')');
    if (verdict.noop) return false;
    const done = await setStatus(db, to, chit_id, entity_id, copy, from);
    if (!done.rowCount)
      throw Object.assign(new Error('Someone else just changed this — look again, then try once more.'), { status: 409, code: 'status_conflict' });
    return true;
  };
  return Object.assign({ from: from || null, copy, write }, verdict);
}

/** the shop's own automation (auto-assign) moves its copy as the shop itself — an editor of its own rows */
const SYSTEM = Object.freeze({ level: 'editor', holder: null });

/** RAIL-173: the legacy body of the 409 every door answers when the books took the bill back (the code is the register row taken_back) */
const takenBackSaid = (from) => ({
  error: 'Bill was taken back',
  code: 'taken_back',
  message: `This bill was ${from} after it was booked, so it cannot be reopened. Ask the sender to send it again as a new bill.`,
  why: 'taken_back'
});

module.exports = { statusGate, mirror, SYSTEM, COPIES, TAKEN, takenBackSaid, matchHeldSaid: (held) => held.words, takenByBuyerSaid: () => TAKEN_BY_BUYER_SAID, withdrawnBySenderSaid, withdrawnBy, closedAmong, judgedOnReceived, closedFor, refuseClosed, forWithdrawn,paidSaid: () => require('./chit-paid').PAID_SAID, creditNoteSaid: (notes) => require('./chit-paid').CREDIT_NOTE_SAID(notes) };
