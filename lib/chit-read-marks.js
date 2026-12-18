'use strict';
/**
 * lib/chit-read-marks.js - what opening a chit writes and reads about "who has read it", lifted unchanged from routes/chits.js GET /:chit_id (28 Nov 2026, develop clean-up 2: filesize ratchet; behaviour unchanged).
 * OWNER     cb-rail
 * OWNS      markRead (the actor's own read mark) · firstOpened (the first-opened stamp and its log row) · participantsRows (who holds a copy); each does NOTHING under a books grant (SEC-117: a firm reading a client's source document is read only)
 * CALLED BY routes/chits.js GET /:chit_id (tests/sec-117-auditor-source-chit.test.cjs pins the grant guard on each, via tools/chits-files.cjs)
 * RISK      access
 * FLOW      req + the entity's db handle → under a grant: nothing / [] · else the chit_reads upsert (SAVEPOINT) · the chit_status stamp + state_log row (one CTE) · chit_participants($1) with the self-scoped fallback
 * CARD      01-rail-core-the-chit/chit-crossing
 */
const { trySavepoint } = require('../db');
const cbLog = require('./logger');

/** the actor's own "read" mark on a chit; best-effort, and NEVER written for a grant (a firm reading a client's source document under X-Books-For: the request is read only, SEC-117) */
async function markRead(db, req, chit_id) {
  if (req.acting_for_grant) return;
  // Per-actor read: opening the chit marks it read for THIS actor (clears its unread flag).
  // Best-effort — never let read-tracking break the chit view (chit_reads is not RLS-scoped).
  if (req.identity.identity_type === 'actor') {
    // SAVEPOINT so a failure here (e.g. a missing table) can't poison the outer transaction and 500 the read.
    try {
      await db.query('SAVEPOINT mark_read');
      await db.query(
        `INSERT INTO chit_reads (chit_id, actor_id, read_at) VALUES ($1, $2, NOW())
         ON CONFLICT (chit_id, actor_id) DO UPDATE SET read_at = NOW()`,
        [chit_id, req.identity.identity_id]
      );
      await db.query('RELEASE SAVEPOINT mark_read');
    } catch (e) {
      console.error('mark-read skipped:', e.message);
      try {
        await db.query('ROLLBACK TO SAVEPOINT mark_read');
      } catch (rollbackError) {
        cbLog.fellBack('chits GET /:chit_id: the read failed — carried on without it', rollbackError);
      }
    }
  }

}
/** the "first opened" stamp and its log row, in one statement; never written for a grant (SEC-117) */
async function firstOpened(db, req, chit_id, entity_id) {
  if (req.acting_for_grant) return;
  /**
   * ⭐ THE OLD VALUE AND THE NEW ONE, IN ONE STATEMENT. This read `read_at` and then immediately
   * overwrote it — two round trips to learn one fact ("was this already read?") and set one column.
   *
   * ⚠️ THE CTE IS WHAT MAKES IT CORRECT, not a trick: every sub-statement of a data-modifying statement
   * sees the SAME SNAPSHOT, taken before the UPDATE, so `prev` returns the value as it was. Reading
   * `RETURNING read_at` instead would return NOW() and every chit would look like it had always been read
   * — the log entry for "first opened" would never be written again.
   *
   * ⚠️ No row at all still means unread: an entity with no `chit_status` row has never opened it, which is
   * exactly what the old `!preCheck.rows[0]?.read_at` said.
   */
  /**
   * ⭐ AND THE "FIRST OPENED" LOG ROW RIDES IN THE SAME STATEMENT. Three round trips became one: read the
   * old `read_at`, stamp the new one, and write the log line only if this was the first open.
   *
   * ⚠️ `upd` IS DELIBERATELY UNREFERENCED. A data-modifying CTE always executes whether or not anything
   * selects from it, so the stamp happens regardless — while making the INSERT depend on it would suppress
   * the log row for an entity that has no `chit_status` row yet, which the old code logged.
   *
   * ⚠️ `NOT EXISTS (… WHERE read_at IS NOT NULL)` is exactly the old `!preCheck.rows[0]?.read_at`: no row
   * at all, or a row never read, both count as unread. A plain `read_at IS NULL` would miss the first case.
   */
  await db.query(
    `WITH prev AS (SELECT read_at FROM chit_status WHERE chit_id = $1 AND entity_id = $2),
          upd  AS (UPDATE chit_status SET read_at = NOW()
                    WHERE chit_id = $1 AND entity_id = $2 RETURNING 1)
     INSERT INTO state_log
       (chit_id, entity_id, action, action_by_identity_id, action_by_display_name, detail)
     SELECT $1, $2, 'read', $2, $3, 'Chit opened and read'
      WHERE NOT EXISTS (SELECT 1 FROM prev WHERE read_at IS NOT NULL)`,
    [chit_id, entity_id, req.identity.display_name]
  );
}
/** who holds a copy of the chit (the b50 function, else the self-scoped fallback); NEVER read for a grant: the cross-entity panel is not a source document (SEC-117) */
async function participantsRows(db, req, chit_id) {
  if (req.acting_for_grant) return [];
  const viaFunction = await trySavepoint(db, (c) => c.query(`SELECT * FROM chit_participants($1)`, [chit_id]).then((reply) => reply.rows), null);
  /* The b50 fallback, still scoped to self under FORCE — a degraded panel, never a leak. */
  return (
    viaFunction ||
    (await trySavepoint(
      db,
      (mark) =>
        mark
          .query(
            `SELECT cs.entity_id, cs.current_status, cs.read_at,
                cs.assigned_to_actor_display_name, cs.updated_at,
                i.display_name, i.bridge_id
           FROM chit_status cs
           JOIN identities i ON i.identity_id = cs.entity_id
          WHERE cs.chit_id = $1`,
            [chit_id]
          )
          .then((reply) => reply.rows),
      []
    ))
  );
}

module.exports = { markRead, firstOpened, participantsRows };
