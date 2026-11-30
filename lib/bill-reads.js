'use strict';
/**
 * bill-reads.js — the journal reads of the bill step facts, split out of lib/bill-steps.js (the function-size ratchet): who posted a bill, and which walk-in day entry covers it
 * OWNER     cb-finance
 * RISK      money
 * OWNS      postedAndCovered(runQuery, quiet, entityId, chitIds) → [posted rows, covered rows]: the two journal_entry reads, each falling back to [] when its read fails
 * CALLED BY lib/bill-steps.js facts
 * FLOW      chit ids ──▶ journal_entry by source_chit_id (posted) and by source_chit_ids (a walk-in day entry, b273) ──▶ rows by chit
 * CARD      16-finance/collections-and-dues
 */
/** postedAndCovered(runQuery, quiet, myEntityId, ids) → [posted, covered]: both reads at once; a failed one is [] */
async function postedAndCovered(runQuery, quiet, myEntityId, ids) {
  const posted = await quiet(
    () =>
      runQuery(
        `SELECT source_chit_id AS chit_id, MIN(created_at) AS at, (array_agg(created_by ORDER BY created_at))[1] AS who_id
       FROM journal_entry WHERE entity_id = $1 AND source_chit_id = ANY($2::uuid[]) GROUP BY source_chit_id`,
        [myEntityId, ids]
      ),
    []
  );
  /* a walk-in day entry covers its bills through source_chit_ids (b273) — read apart, so a database without it costs nothing */
  const covered = await quiet(
    () =>
      runQuery(
        `SELECT x.id AS chit_id, MIN(j.created_at) AS at, (array_agg(j.created_by ORDER BY j.created_at))[1] AS who_id
       FROM journal_entry j, unnest(j.source_chit_ids) x(id)
      WHERE j.entity_id = $1 AND j.source_chit_ids && $2::uuid[] AND x.id = ANY($2::uuid[]) GROUP BY x.id`,
        [myEntityId, ids]
      ),
    []
  );
  return [posted, covered];
}

module.exports = { postedAndCovered };
