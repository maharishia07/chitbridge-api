'use strict';
/**
 * lib/chit-proposal-claim.js — one round is answered once: the claim, every copy in one transaction, the waiting mark and the close on a cancel; split out of lib/chit-proposal.js (a file may not pass its size).
 * OWNER     cb-rail
 * RISK      money
 * OWNS      baseHashOf(copy, asStamped) · oneDecision(local, copy, row, status, actor, write) · firstCopyOf(ids, copy) · markAwaiting(entity_id, proposal_id, actorName) · closeOpen(db, entity_id, chit_id, actor) · ANSWERED
 * CALLED BY lib/chit-proposal.js (decide and receive; lib/chit-move and routes/chits reach closeOpen through it)
 * FLOW      a decision ──▶ the round claimed on one copy, only while open ──▶ each local copy written under its own binding ──▶ commit, or a 409 and nothing written
 * CARD      01-rail-core-the-chit/chits-routes
 */
const { withEntity } = require('../db');
const schema = require('./schema');
const canon = require('./canon');
const sameId = (left, right) => String(left) === String(right);
const refused = (status, code, message) => Object.assign(new Error(message), { status, code, refused: true });

/* the history line is written by lib/chit-proposal (where the audit scan reads it); asked for when used, since that file requires this one */
const logRow = (...line) => require('./chit-proposal').logRow(...line);

const ANSWERED = 'This round has already been answered.';

/** a hash of what the agreed record is NOW: the live lines and the invoice. A proposal remembers the hash it was made against; a different one when it is accepted means it is stale */
function baseHashOf(copy, asStamped) {
  const bizJson = copy.header.business_json || {};
  const agreed = bizJson.agreed || null;
  /* agreed terms count by round and words: each copy stamps its own time and names on them. `asStamped` is the earlier reading, kept for rounds already open */
  return canon.hash(JSON.parse(JSON.stringify({ lines: copy.live.map((entry) => entry.live), invoice: bizJson.invoice || null, agreed: agreed && !asStamped ? { round: agreed.round, terms: agreed.terms } : agreed })));
}

/** the copy a decision is claimed on: the sender's when it is here, so that every decider of one round queues on the same row */
function firstCopyOf(ids, copy) {
  return ids.find((id) => sameId(id, copy.header.sender_entity_id)) || ids.slice().sort()[0];
}

/**
 * RAIL-269 · ONE ROUND IS ANSWERED ONCE, AND EVERY COPY MOVES WITH THE ANSWER. One transaction: the round is claimed first, only while still open (a rejection also only while nobody is
 * accepting it); whoever claims nothing gets the 409 and nothing is written; then each local copy is written under its own binding, so a failure part-way leaves every copy as it was.
 * The claim-first and set_config switch are the draft's (circlep2 e7198acde).
 */
async function oneDecision(local, copy, row, status, actor, write) {
  const first = firstCopyOf(local, copy);
  const ids = [first].concat(local.filter((id) => !sameId(id, first)));
  await withEntity(first, async (db) => {
    const claim = await db.query("UPDATE chit_proposal SET decided_at = now() WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed'" + (status === 'rejected' ? ' AND decided_at IS NULL' : ''), [first, row.proposal_id]);
    if (!claim.rowCount) throw refused(409, 'PROPOSAL_CLOSED', ANSWERED);
    for (const id of ids) {
      await db.query("SELECT set_config('app.current_entity', $1, true)", [String(id)]);
      await write(db, id);
    }
  });
}

/** I accepted a round whose proposer is elsewhere: mark it, so that only the proposer's confirmation of THIS acceptance is ever taken for it (R3-01) */
async function markAwaiting(entity_id, proposal_id, actorName) {
  const marked = await withEntity(entity_id, (db) => db.query("UPDATE chit_proposal SET decided_at = now(), decided_by = $3 WHERE entity_id = $1 AND proposal_id = $2 AND status = 'proposed' AND decided_at IS NULL", [entity_id, proposal_id, actorName || null]));
  if (!marked.rowCount) throw refused(409, 'PROPOSAL_CLOSED', ANSWERED);
}

/** ORD-107: a cancel closes my open round, inside the cancel's own transaction, with a history line */
async function closeOpen(db, entity_id, chit_id, actor) {
  if (!(await schema.hasTable('chit_proposal'))) return 0;
  const shut = await db.query("UPDATE chit_proposal SET status = 'superseded', decided_at = now(), decided_by = $3 WHERE entity_id = $1 AND chit_id = $2 AND status = 'proposed' AND decided_at IS NULL", [entity_id, chit_id, actor.name || null]);
  if (shut.rowCount) await logRow(entity_id, chit_id, actor.id || null, actor.name, 'proposal_closed', 'Open round closed: the order was cancelled', db);
  return shut.rowCount;
}

module.exports = { ANSWERED, baseHashOf, firstCopyOf, oneDecision, markAwaiting, closeOpen };
