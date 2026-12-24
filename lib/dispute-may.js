// @stage tested
// @stage-note T3-DISPUTES-ASSIST · may I raise / resolve a dispute — the server's answer the screens paint (greyed WITH this sentence).
'use strict';
/**
 * lib/dispute-may.js — RAISE and RESOLVE, answered the way the routes refuse (T3-DISPUTES-ASSIST, 14 Oct).
 *
 * Raise is the rail's own verdict (lib/rail.js can(…, 'dispute'): the access level, then "I hold a copy") — never re-derived here.
 * Resolve is not a rail action yet (engines are serial; queued: rail ACTIONS + `resolve_dispute`). Until it is, its rule is the one
 * PUT /chits/:id/disputes/:dispute_id/resolve already enforces, in the same order: the rail's level/held verdict, then still open
 * (400 "Dispute already resolved"), then raiser-only (403). The route asks THIS function, so the answer and the refusal cannot drift.
 *
 *   raise(railVerdict)                         → { ok } | { ok:false, why, say }
 *   resolve(railVerdict, { open, raisedByMe }) → { ok } | { ok:false, why, say }
 *   openOn(db, chit_id, entity_id)             → how many disputes are OPEN on my copies — null when unreadable (W2-RAIL R2)
 * `why` is a CODE (a screen branches on it, never on the sentence); `say` is what a person reads.
 * ⭐ NEW PATH (rule 4): lib/rail-actions.refuse only accepts the rail's own words; resolve's two words (not_raiser · already_resolved)
 *    are not rail words, so they live here beside the one function that answers them.
 *
 * OWNS  may I raise / resolve, and the one open-dispute COUNT the housekeeping guards read (delete · archive · close).
 * CALLED BY  routes/chits.js (GET /:id/disputes, resolve, DELETE /:id, /archive, moveStatus).
 * FLOW  route → openOn(db) on ITS transaction → rail-actions.canHousekeep(facts) → refuseHousekeep() or the write
 * // CARD 03-disputes-service-and-register/dispute-may
 */
const rail = require('./rail');
const { trySavepoint } = require('../db');
const log = require('./logger');

/** the one statement: my open dispute copies on this chit (per-copy: entity_id = me named in the SQL, SEC-127, as well as RLS) */
const openCountSql = (chit, entity) => `SELECT COUNT(*)::int AS count FROM chit_disputes WHERE chit_id = ${chit} AND entity_id = ${entity} AND status = 'open'`;
const OPEN_COUNT_SQL = openCountSql('$1', '$2');

/**
 * openOn(db, chit_id, entity_id) — the count of OPEN disputes on my copies, read on the caller's open transaction (savepointed, so a
 * missing table does not poison the statements after it). ⚠️ FAILS CLOSED: an unreadable count is null, logged — the
 * guard that asked refuses with disputes_unknown; it never reads null as "none" (W2-RAIL R2: archive used to).
 */
async function openOn(db, chit_id, entity_id) {
  let failure = null;
  if (!entity_id) return null; /* SEC-127: no caller named = unreadable, and unreadable refuses (never "none") */
  const count = await trySavepoint(
    db,
    async (savepoint) => {
      try {
        const result = await savepoint.query(OPEN_COUNT_SQL, [chit_id, entity_id]);
        return result.rows[0] ? Number(result.rows[0].count) || 0 : 0;
      } catch (e) {
        failure = e;
        throw e;
      }
    },
    null
  );
  if (count === null) log.fellBack('dispute-may openOn: open disputes could not be counted — the action is refused (disputes_unknown)', failure);
  return count;
}

/**
 * DISPUTED-READ (slice 1): the batch form of the same question, for the books' read-only flag: MY disputes on the chits of these ledger entries (journal_entry.source_chit_id), the columns of STATE only —
 * never reason, category, scope, roster, evidence or message text (the confidentiality line, DESIGN-DISPUTED-RAIL-READ s6). It sits beside OPEN_COUNT_SQL
 * so there is ONE place that words "my disputes". The other readers of chit_disputes, each decided by its owner: dispute-may.openOn (rail; housekeeping guards, the STORED status),
 * books-store.openDisputes (accounting; buyerGate's wait before acceptance — a different rule from the derived flag), books-store.adviceStates (accounting; payments),
 * home-facts (reports). The state AS AT a day is lib/dispute-state.stateAt, never a second definition of "open".
 */
const DISPUTES_OF_SQL = `SELECT j.entry_id, d.chit_id, d.dispute_id, d.role, d.raised_by_entity_id, d.status, d.created_at, d.resolved_at
                           FROM journal_entry j JOIN chit_disputes d ON d.chit_id = j.source_chit_id AND d.entity_id = j.entity_id
                          WHERE j.entity_id = $1 AND j.entry_id = ANY($2::uuid[])`;

/** disputesOf(db, entity_id, entry_ids) → my disputes on the chits these ledger entries came from (one statement, one savepoint); null when unreadable (fails closed, logged — the caller says so, never "none") */
async function disputesOf(db, entity_id, entry_ids) {
  if (!entity_id) return null; /* SEC-127: no caller named = unreadable */
  const ids = (entry_ids || []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  if (!ids.length) return [];
  let failure = null;
  const rows = await trySavepoint(
    db,
    async (savepoint) => {
      try {
        return (await savepoint.query(DISPUTES_OF_SQL, [entity_id, ids])).rows;
      } catch (e) {
        failure = e;
        throw e;
      }
    },
    null
  );
  if (rows === null) log.fellBack('dispute-may disputesOf: my disputes could not be read — the books flag only, said in words', failure);
  return rows;
}

const REFUSAL_WORDS = {
  not_raiser: 'Only the business that raised this dispute can resolve it.',
  already_resolved: 'This dispute is already resolved.'
};
const YES = Object.freeze({ ok: true });

/** a rail verdict → the answer with its sentence (the rail's WHY table; an unknown word fails loudly, as rail.say does) */
function said(verdict) {
  return verdict && verdict.ok === false ? { ok: false, why: verdict.why, say: rail.say(verdict.why) } : YES;
}

function raise(railVerdict) {
  return said(railVerdict);
}

function resolve(railVerdict, given) {
  const x = given || {};
  if (railVerdict && railVerdict.ok === false) return said(railVerdict);
  if (!x.open) return { ok: false, why: 'already_resolved', say: REFUSAL_WORDS.already_resolved };
  if (!x.raisedByMe) return { ok: false, why: 'not_raiser', say: REFUSAL_WORDS.not_raiser };
  return YES;
}

/* FW24-D06 · the rows GET /chits/disputes/queue answers, each naming its bill (RISK money: a cost-blind seat gets no amount) */
/** what a dispute is about, read off my own copy of the chit */
function disputeBill(copy, blind) {
  const summary = (copy && copy.summary_json) || {};
  return {
    bill_no: require('./bill-no').billNoRawOf(copy && copy.business_json) || null,
    bill_total: !copy || blind ? null : require('./counter-bill').pickOf(copy).total,
    currency_code: (summary.money && summary.money.currency_code) || null
  };
}

/** the queue's search also reads the bill's number (lib/bill-no's own field list), since a row says "Bill FB-201"; `x` is the queue's inner select */
const BILL_NO_SEARCH_SQL = require('./bill-no')
  .BILL_NO_FIELDS.map((field) => "x._bill->'business_json'->>'" + field + "'")
  .join(', ');

async function queueRows(req, entity_id, finished, read) {
  const blind = read.length ? await require('./cost').isCostBlind(req, entity_id) : true;
  const named = new Map(read.map((item) => [item.dispute_id, disputeBill(item._bill, blind)]));
  /* S34: a dispute is chit_disputes' columns (cd.*, in table order: migrations/000_baseline_2026-10-21.sql and after) less evidence_snapshot and roster,
     the three subselects, then what finishDisputes adds. Named here, so a column added to the table later is not answered until it is named. */
  // prettier-ignore
  return finished.map((x) => ({ dispute_id: x.dispute_id, chit_id: x.chit_id, raised_by_entity_id: x.raised_by_entity_id, raised_by_display_name: x.raised_by_display_name, category: x.category, reason: x.reason, status: x.status, resolution_note: x.resolution_note, resolved_by_entity_id: x.resolved_by_entity_id, resolved_at: x.resolved_at, created_at: x.created_at, target_entity_id: x.target_entity_id, target_display_name: x.target_display_name, scope: x.scope, mode: x.mode, answerable: x.answerable, parity_state: x.parity_state, via: x.via, entity_id: x.entity_id, role: x.role, auto_subject: x.auto_subject, purpose: x.purpose, sender_display_name: x.sender_display_name, has_evidence: x.has_evidence, participants: x.participants, others: x.others, mine: x.mine, actions: x.actions, ...named.get(x.dispute_id) }));
}

module.exports = { queueRows, openCountSql, BILL_NO_SEARCH_SQL, raise, resolve, openOn, disputesOf, WHY: REFUSAL_WORDS, OPEN_COUNT_SQL, DISPUTES_OF_SQL };
