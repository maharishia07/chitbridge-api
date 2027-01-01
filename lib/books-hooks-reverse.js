/**
 * books-hooks-reverse.js — taking a chit's posting back: a withdrawn chit, a cancelled copy, a refused bill (a part of books-hooks.js, split out to keep its size row)
 * OWNER     cb-accounting (the posting)
 * RISK      money (a reversal posts to the ledger)
 * OWNS      chitWithdrawn · chitWithdrawnSaid · isBooksRefusal (the void door's reversal) · reverseIfPosted · alreadyReversed · wasTakenBack (the status door's reversal): every reversal goes through books.reverseEntry / postEntry, the one writer
 * CALLED BY lib/books-hooks.js (re-exports them; takeBackRefused and takeBackCancelled stay there), routes/chits.js and lib/chit-move through books-hooks
 * FLOW      a withdrawn / cancelled / refused chit ──▶ the entries it posted (chit:<id>…) ──▶ one reversal each (reverse:<entry>, idempotent) ──▶ the answer, in words
 * CARD      16-finance/books-posting
 */
'use strict';
const booksLib = require('./books');
const booksStore = require('./books-store');
const engines = require('./books-engines');

/** the parent's own helpers, read at call time (a require at load would be circular) */
const hooks = () => require('./books-hooks');
const withEntity = (entity, fn) => require('../db').withEntity(entity, fn);
const isOn = (entity, db) => hooks().isOn(entity, db);
const loggerOf = () => hooks().loggerOf();

/**
 * ⭐ H3 (PAY-FIX) · chitWithdrawn(db, entity, chit_id, reason, by) — A WITHDRAWN CHIT LEAVES THE BOOKS TOO. PUT /chits/:id/void and the
 * sender's own cancel (routes/chits moveStatus) call this on THEIR handle after the status gate wrote: the entry this chit posted
 * (source_ref chit:<id> — a sent invoice posts at send) is reversed in the SAME transaction (postEntry reversal, source_ref
 * reverse:<entry>), so Dues · sales · output tax drop it with the chit. Nothing posted → { none } (a walk-in bill rides its day;
 * counterBills leaves a cancelled one out before the day posts); reversed already → duplicate; the ledger off → { off }.
 * A books REFUSAL throws: the void route rolls the withdrawal back with it and says why (never a silent half).
 */
async function chitWithdrawn(db, entity, chit_id, reason, by) {
  const ledgerOn = await isOn(entity, db);
  if (!ledgerOn) return { off: true };
  const nestedPosted = await booksStore.entryBySource(db, entity, 'chit:' + chit_id);
  if (!nestedPosted) return { none: true };
  const reversal = await booksLib.postEntry(db, entity, {
    type: 'reversal',
    reverses: nestedPosted.entry_id,
    reason:
      'Withdrawn: ' +
      String(reason || '')
        .trim()
        .slice(0, 200),
    by,
    say_customer: true, /* a receipt the withdrawal frees is said, in one line */
    source_ref: 'reverse:' + nestedPosted.entry_id
  });
  return Object.assign({ reverses: nestedPosted.entry_no, reverses_entry_id: nestedPosted.entry_id }, reversal);
}

/** a refusal the books MEANT (a locked month, a refused rule) — as opposed to a failure that must surface as a 500 */
const isBooksRefusal = (err) => !!(err && (err.refused || /^(BOOKS_|PERIOD_|YEAR_)/.test(String(err.code || ''))));
/** chitWithdrawn for a leg that must not fail the move (the sender's cancel): a refusal comes back as { refused } in words, logged */
async function chitWithdrawnSaid(db, entity, chit_id, reason, by) {
  try {
    return await chitWithdrawn(db, entity, chit_id, reason, by);
  } catch (err) {
    if (!isBooksRefusal(err)) throw err;
    loggerOf().warn('books.withdraw-not-reversed', { chit_id, entity_id: entity, why: err.message });
    return { refused: err.message };
  }
}

/**
 * ⭐ ORD-FIX O4 — A BILL I ACCEPTED AND THEN REJECTED / CANCELLED TAKES ITS POSTING BACK. The rail allows accepted → rejected (damaged stock found
 * the next day); the purchase, the creditor and the input tax were already in the books and the screen said "not posted". The bill's own entries
 * (source_ref chit:<id>…, not reversed yet) are reversed through the ONE reversal writer (books.reverseEntry → postEntry, idempotent on
 * reverse:<entry>), with the status as the reason. A payment made against the bill is NOT touched — it has its own entry to reverse by hand.
 * → number of entries reversed (0 when nothing had posted — the usual case).
 * ACC-223 / 238: an optional `said` object is filled with what happened ({ done: [each reversal the books answered], duplicate: true when a lost race found the reversal already there }),
 * so the cancel door can SAY it on the 200 without a second lookup. A race the other doer won (journal_entry_src_uq, 23505 on reverse:<entry>) is a duplicate, never a failure.
 */
async function reverseIfPosted(entity, chit_id, reason, by, said) {
  const entryIds = await withEntity(entity, (db) => booksStore.unreversedForChit(db, entity, chit_id));
  const told = said || { done: [] };
  let reversed = 0;
  for (const entry_id of entryIds) reversed += await reverseOne(entity, entry_id, reason, by, told);
  return reversed;
}
/** the writer's answer for one reversal, kept on `told` → 1 when it reversed, 0 when it was already reversed (or the books are off) */
function noteReversal(told, answer) {
  if (!answer || !answer.ok) return 0;
  if (answer.duplicate) {
    told.duplicate = true;
    return 0;
  }
  told.done.push(answer);
  return 1;
}
/** one entry reversed through the one writer → 1 when this call reversed it, 0 when it was already (a lost race on journal_entry_src_uq, 23505 on reverse:<entry>, is a duplicate, never a failure) */
async function reverseOne(entity, entry_id, reason, userId, told) {
  try {
    const answered = await booksLib.reverseEntry(null, entity, entry_id, { by: userId, reason });
    if (answered && answered.duplicate) told.found = entry_id; /* the entry the other doer reversed: takeBackCancelled reads its reversal */
    return noteReversal(told, answered);
  } catch (failure) {
    if (!(failure && failure.code === '23505')) throw failure;
    told.duplicate = true;
    told.found = entry_id;
    return 0;
  }
}
/** ACC-238 F1: the reversal the other doer already made for this entry (reverse:<entry_id>, the existing store read), in a fresh reversal's shape plus already: true */
async function alreadyReversed(entity, entry_id) {
  const [reversal, orig] = await withEntity(entity, async (db) => [await booksStore.entryBySource(db, entity, 'reverse:' + entry_id), await booksStore.entry(db, entity, entry_id)]);
  if (!reversal || !orig) return { duplicate: true };
  const date = engines.ymd(reversal.posting_date);
  return { ok: true, already: true, duplicate: true, entry_id: reversal.entry_id, entry_no: reversal.entry_no, posting_date: date, moved: date !== engines.ymd(orig.posting_date), reverses: orig.entry_no, reverses_entry_id: entry_id, words: 'Already reversed ' + orig.entry_no + ' — by ' + reversal.entry_no + '.' };
}

/**
 * RAIL-173 · did the books already take this chit's posting back? The status door asks it before a rejected / cancelled copy moves on: chit:<id> posts once ever, so a bill whose
 * reversal is in the books cannot come back to life. → true only when the ledger is on AND chit:<id> posted AND reverse:<entry> exists; off / never posted / not reversed → false.
 * `db`: the handle the caller already holds (the status move reads inside its own transaction). Read only.
 */
async function wasTakenBack(entity, chit_id, db) {
  if (!(await isOn(entity, db))) return false;
  const read = async (handle) => {
    const posted = await booksStore.entryBySource(handle, entity, 'chit:' + chit_id);
    return !!(posted && (await booksStore.entryBySource(handle, entity, 'reverse:' + posted.entry_id)));
  };
  return db ? read(db) : withEntity(entity, read);
}

module.exports = { chitWithdrawn, chitWithdrawnSaid, isBooksRefusal, reverseIfPosted, alreadyReversed, wasTakenBack };
