'use strict';
/**
 * lib/books-held-post.js — posting a HELD Day book entry (the owner's accept, a firm's delegated post): the SAME steps before posting as a direct entry (lib/books-event-guard writeSteps), on the accept's own transaction.
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      post(handle, entity, built, event) (the one writer behind a held event) · stillHeld(figure, body) (what a refused accept adds: the figure, and the way out)
 * CALLED BY lib/books-action.js postEvent · acceptAction
 * FLOW      accept ──▶ asked again (a move's signed month, the other answer) ──▶ steps before ──▶ books.postEntry ──▶ steps after; a refusal rolls back and says the figure and the way out
 * CARD      16-finance/books-grants
 * ⭐ A HELD ENTRY RESERVES NOTHING. What is owed, what is left to refund, the next invoice number and whether a move stands are read at the moment of ACCEPT, inside the posting transaction and under the
 *   step's own lock: whoever posts first counts, the next is refused and stays waiting. So no invoice number is spent on an entry that is never accepted.
 */
const guard = () => require('./books-event-guard');

/** the built event as it is really posted: a refund's row and a number's replay check name the reference the entry is written under, not the one the form carried */
function underRef(built, event) {
  const named = (note) => Object.assign({}, note, { source_ref: event.source_ref });
  return Object.assign({}, built, { ev: event }, built.refund_of ? { refund_of: named(built.refund_of) } : {}, built.numbering ? { numbering: Object.assign(named(built.numbering), { within_post: true }) } : {});
}

/** "the same transfer": the line is claimed for the entry already there and nothing is written; the answer names that entry */
async function claimOn(handle, entity, event) {
  const entry = await require('./own-transfer').claimSame(handle, entity, event, event.ask);
  return { ok: true, entry_id: event.ask.same_entry, entry_no: entry.entry_no };
}

/** what may have changed while a move waited, asked before the write: its months signed off, the other answer given (same order as the direct door) */
async function askAgain(handle, entity, event, body) {
  if (event.type === 'contra' && body && body.line_account) await require('./bank-transfers').refuseSignedMove(entity, body);
  if (!(event.ask && event.ask.same_entry)) await require('./own-transfer').guardOtherAnswer(handle, entity, event);
}

/** → the writer's answer ({ off } and { duplicate } are the caller's to refuse) */
async function post(handle, entity, built, event, body) {
  await askAgain(handle, entity, event, body);
  if (event.ask && event.ask.same_entry) return claimOn(handle, entity, event);
  const steps = guard().writeSteps(entity, underRef(built, event), {});
  if (steps.before) await steps.before(handle);
  const out = await require('./books').postEntry(handle, entity, event);
  if (steps.after && out && !out.off && !out.duplicate) await steps.after(handle, out);
  return out;
}

/** `figure` null = the action carries no money (a lock, an unlock, a year close): nothing is added. A refused accept rolls back and the entry stays in the queue: the refusal also says what this entry is for and how to leave that state */
const AGAIN = 'send it back with a note, and it can be entered again.';
/* a move sent back cannot be sent unchanged from the Bank transfers page (bank-transfers heldFor): its line is open again on the Bank page, and is answered there */
const AGAIN_MOVE = 'send it back with a note; the line is then answered again on the Bank page.';
const isMove = (body) => { const inner = require('./books-event-kind').innerOf(body) || body || {}; return inner.kind === 'contra' || inner.type === 'contra'; };
const stillHeld = (figure, body) => (failure) => {
  if (figure && failure && (failure.refused || (failure.status >= 400 && failure.status < 500))) {
    const more = ' This entry is for ' + figure + '. It is still waiting: ' + (isMove(body) ? AGAIN_MOVE : AGAIN);
    failure.message += more;
    if (failure.words) failure.words += more;
  }
  throw failure;
};

module.exports = { post, stillHeld, underRef };
