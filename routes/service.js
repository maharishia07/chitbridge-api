'use strict';
// OWNS      the seven service clock routes of a chit (read, start, respond, resolve, pause, end, answer) and their plain answers when an id, a time or a text value is not valid.
// CALLED BY server.js (app.use('/api/service')) · the web service panel (cap-service.js) · tools/api-register.cjs (router.openapi) · tests/api-problem-service.test.cjs · tests/rail-158-service-errors.test.cjs · tests/rail-161-service-catches.test.cjs
// FLOW      router.param id guard (404, before sign-in) → auth → schemaValidate (lib/service-contract.js) → handler: mine(entity, chit) → withEntity → chit_sla / pause functions → res | failed() (503 not migrated · 400 a value no column can hold · 500)
// INIT      express → middleware/auth · lib/sla · lib/problem · lib/service-contract · db
// CARD 03-disputes-service-and-register/service-request-sla-pause
/**
 * routes/service.js — a chit AS A SERVICE REQUEST. The clock, and the pause that gets argued about.
 *
 * The owner, 2026-08-13: *"are you not bridging the gap for ITIL? the SLA clock cycle or whatever required?"* — and he
 * was right to push. The arithmetic (lib/sla.js) and the storage (b147) existed; the module did not.
 *
 * ⚠️ EVERY ROUTE DEGRADES BEFORE THE MIGRATION. b147 lands when the owner runs it, and the API deploys first — so a
 * missing table answers "not migrated" plainly rather than throwing a 500 that reads like a bug in the feature.
 * This has cost two evenings already: a swallowed 42P01 sent him back to the SQL editor twice for migrations that
 * had applied perfectly.
 */
const { waiting } = require('../lib/not-migrated');
const express = require('express');
const { body } = require('express-validator');
const crypto = require('crypto');
const router = express.Router();

const auth = require('../middleware/auth');
const { validateAsProblem: validate } = require('../middleware/validate'); // ⚠️ a NAMED export — the default is the module object; the same verdict as validate(), answered as a Problem that keeps the old keys
const { withEntity, onEntity } = require('../db');
const sla = require('../lib/sla');
const { problem, fromError } = require('../lib/problem');
const { declaresStatuses } = require('../lib/contract-kit');
const { contract } = require('../lib/service-contract'); // the operations of the seven routes (each reads the chit id in the address)
const { UUID_RE } = require('../lib/trace');

const notMigrated = (e) => e && (e.code === '42P01' || e.code === '42703' || e.code === '42883');
/* K-1: Postgres refuses a NUL byte in text (22021; 22P05 inside a jsonb policy) and a time it cannot read (22007, 22008). That is the caller's value, not our fault: a 400 naming nothing of the database. */
const BAD_TEXT = ['22021', '22P05'];
const BAD_TIME = ['22007', '22008'];
/** a refusal's words: the sentence we say (detail) and the body this route always answered with, frozen in docs/contracts/api-legacy.json (error alone, or error and message) */
const said = (error, message) => ({ detail: message || error, legacy: message ? { error, message } : { error } });
/** every handler writes its refusals itself (a literal problem() with its status and code), so the register reads them from the handler's own text; only the not-migrated 503 of a catch is a gate's (declaresStatuses) */
const NOT_MIGRATED = declaresStatuses([503]);
const gone = (req, res) => problem(req, res, { status: 503, code: 'SERVICE_NOT_MIGRATED', ...said('Not migrated', waiting('The service clock', false, 'Nothing was started.')) });
const ctx = (req) => auth.entityOf(req);
/** what every catch answers: the migration not run (503), a value no column can hold (400), else the fault in no words of its cause (500). timeField names the time this route reads. */
function failed(req, res, e, timeField) {
  if (notMigrated(e)) return gone(req, res);
  if (BAD_TEXT.includes(e && e.code)) return problem(req, res, { status: 400, code: 'VALIDATION_FAILED', detail: 'A value holds a character we cannot keep.', legacy: { error: 'Cannot save this text. Type it again.' } });
  if (timeField && BAD_TIME.includes(e && e.code)) return problem(req, res, { status: 400, code: 'VALIDATION_FAILED', detail: 'That time is not a time we can read.', field: timeField, legacy: { error: 'Cannot read this time. Pick it again.' } });
  return fromError(req, res, e, { error: 'Failed' });
}

/* RAIL-158 — an id in the address that is not a uuid names nothing this shop holds: answered 404 here, before the database
   puts its own words ("invalid input syntax for type uuid") into the 500. One guard for every route of this file. */
const noSuch = (req, res, next, id) => (UUID_RE.test(String(id)) ? next() : problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'We could not find that request.', legacy: { error: 'Not found' } }));
router.param('chit_id', noSuch);
router.param('pause_id', noSuch);

/**
 * A chit I actually hold. Same gate the amend route uses — an id in a URL is not authority.
 *
 * ⚠️ TAKES AN OPTIONAL CLIENT — `onEntity(id, db, fn)` runs on a transaction the caller already owns, or opens
 * its own when passed nothing (db/index.js). Every one of the eight existing callers passes nothing and is
 * untouched; the one that has a transaction in hand now shares it instead of opening a second.
 *
 * ⚠️ THE ALTERNATIVE WAS TO INLINE THIS QUERY at the one call site that needed it, which is how a check that
 * eight endpoints share becomes nine slightly different checks. One answerer, optionally hosted.
 */
async function mine(entity_id, chit_id, db) {
  const r = await onEntity(entity_id, db, (c) => c.query(`SELECT role FROM chit_header WHERE chit_id = $1 AND entity_id = $2`, [chit_id, entity_id]));
  return !!r.rows.length;
}

/**
 * GET /api/service/:chit_id — the clock, computed BOTH WAYS.
 *
 * ⚠️ THE RESPONSE ALWAYS CARRIES as_agreed AND contested, even when they are identical. A screen that only saw one
 * number when the parties happen to agree would have no place to put the second when they stop agreeing, and the
 * disagreement is the entire point of the feature.
 */
// @does A chit id in -> we read its service clock, response and resolution targets and any pauses -> the service state, or 404.
router.get('/:chit_id', auth, NOT_MIGRATED, ...contract.checked('GET /:chit_id'), async (req, res) => {
  try {
    const entity_id = ctx(req);
    const chit_id = req.params.chit_id;
    /**
     * ⭐⭐ THREE TRANSACTIONS BECOME ONE. This opened one for the ownership check, then `Promise.all`'d TWO
     * more — twelve round trips, since `withEntity` costs four each (BEGIN · set_config · query · COMMIT).
     *
     * ⚠️ AND Promise.all WAS THE WRONG INSTINCT HERE, not just an inefficient one. The pool is max:10, so two
     * parallel transactions per request means five concurrent readers of this screen exhaust it and the sixth
     * queues. That trades a slow page for connection timeouts — a worse failure and much harder to diagnose.
     * Parallelism is close to free in the BROWSER (six connections per origin); it has a real budget on the
     * server. The two rules point opposite ways, and this call site had the browser's instinct on the server.
     *
     * ⭐ HOW THIS ENDPOINT IS USED: `svcGet` — the SERVICE panel on an open chit (cap-service.js), 2 call
     * sites. It is opened per chit, so its cost is paid every time someone looks at a service request, not once
     * per session.
     *
     * ⚠️ THE OWNERSHIP CHECK STILL RUNS FIRST AND STILL SHORT-CIRCUITS. Sharing a transaction is not merging
     * the queries: a chit that is not yours still 404s before either SLA row is read.
     */
    const found = await withEntity(entity_id, async (db) => {
      if (!(await mine(entity_id, chit_id, db))) return null;
      const nestedRec = await db.query(`SELECT * FROM chit_sla WHERE entity_id=$1 AND chit_id=$2`, [entity_id, chit_id]);
      const nestedPauses = await db.query(
        `SELECT pause_id, paused_from, paused_to, reason, note, on_counterparty,
                claimed_by_entity_id, claimed_by_name, accepted, accepted_at, accepted_by
           FROM chit_sla_pause WHERE entity_id=$1 AND chit_id=$2 ORDER BY paused_from`,
        [entity_id, chit_id]
      );
      return { rec: nestedRec, pauses: nestedPauses };
    });
    if (!found) return problem(req, res, { status: 404, code: 'NOT_FOUND', ...said('Not found') });
    const { rec, pauses } = found;

    const r = rec.rows[0] || null;
    if (!r)
      return res.json({
        tracked: false,
        chit_id,
        resolution_codes: sla.RESOLUTION_CODES,
        pause_reasons: sla.PAUSE_REASONS,
        impacts: sla.IMPACT,
        urgencies: sla.URGENCY
      });

    const clock = sla.clock({
      raised_at: r.raised_at,
      responded_at: r.responded_at,
      resolved_at: r.resolved_at,
      priority: r.priority,
      impact: r.impact,
      urgency: r.urgency,
      policy: r.policy,
      pauses: pauses.rows.map((item) => ({
        from: item.paused_from,
        to: item.paused_to,
        reason: item.reason,
        on_counterparty: item.on_counterparty,
        accepted: item.accepted
      }))
    });

    res.json({
      tracked: true,
      chit_id,
      record: r,
      clock,
      /* ⚠️ `mine` says which pauses I claimed, because the accept/reject control must not appear on my own —
         a party answering its own claim is refused in SQL, and offering a button that always errors is worse
         than not offering it. */
      pauses: pauses.rows.map((item) => ({ ...item, mine: String(item.claimed_by_entity_id) === String(entity_id) })),
      readable: {
        respond: sla.readable(clock.as_agreed.respond_ms),
        resolve: sla.readable(clock.as_agreed.resolve_ms),
        contested_resolve: sla.readable(clock.contested.resolve_ms),
        disputed: sla.readable(clock.disputed_pause_ms)
      },
      resolution_codes: sla.RESOLUTION_CODES,
      pause_reasons: sla.PAUSE_REASONS,
      impacts: sla.IMPACT,
      urgencies: sla.URGENCY
    });
  } catch (e) {
    failed(req, res, e);
  }
});

/**
 * PUT /api/service/:chit_id — start tracking, or change impact/urgency.
 *
 * ⚠️ PRIORITY IS DERIVED, NOT TYPED. impact × urgency is the whole reason ITIL separates them; accepting a bare
 * priority would let every ticket be a P1 by assertion, which is exactly what the matrix exists to stop. An
 * explicit override is allowed but recorded as what it is.
 */
// @does A chit id with impact, urgency or priority in -> we start or update its service clock with that priority's targets -> the saved service state, or a refusal for a bad priority.
router.put(
  '/:chit_id',
  auth, NOT_MIGRATED, ...contract.checked('PUT /:chit_id'),
  [body('impact').optional().isString(), body('urgency').optional().isString(), body('priority').optional().isString()],
  validate,
  async (req, res) => {
    try {
      const entity_id = ctx(req);
      const chit_id = req.params.chit_id;
      if (!(await mine(entity_id, chit_id))) return problem(req, res, { status: 404, code: 'NOT_FOUND', ...said('Not found') });

      const impact = req.body.impact ? String(req.body.impact).toLowerCase() : null;
      const urgency = req.body.urgency ? String(req.body.urgency).toLowerCase() : null;
      let priority = sla.priorityOf(impact, urgency);
      if (!priority && req.body.priority) {
        const p = String(req.body.priority).toUpperCase();
        if (!sla.PRIORITIES.includes(p))
          return problem(req, res, { status: 400, code: 'VALIDATION_FAILED', field: 'priority', ...said('Bad priority', 'priority must be one of: ' + sla.PRIORITIES.join(', ')) });
        priority = p;
      }
      /* ⚠️ NOT REFUSED WHEN THERE IS NO PRIORITY YET. Tracking a request before anyone has classified it is the
         normal first minute of a service desk, and the clock still needs to start. lib/sla reports has_target
         false rather than pretending nothing is late. */
      const r = await withEntity(entity_id, (db) =>
        db.query(
          `INSERT INTO chit_sla (chit_id, entity_id, impact, urgency, priority, policy)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)
         ON CONFLICT (entity_id, chit_id) DO UPDATE
            SET impact = COALESCE(EXCLUDED.impact, chit_sla.impact),
                urgency = COALESCE(EXCLUDED.urgency, chit_sla.urgency),
                priority = COALESCE(EXCLUDED.priority, chit_sla.priority),
                policy = COALESCE(EXCLUDED.policy, chit_sla.policy),
                updated_at = now()
         RETURNING *`,
          [chit_id, entity_id, impact, urgency, priority, req.body.policy ? JSON.stringify(req.body.policy) : null]
        )
      );
      res.json({ message: 'Service clock updated', record: r.rows[0] });
    } catch (e) {
      failed(req, res, e);
    }
  }
);

/** POST /:chit_id/respond — someone picked it up. Idempotent: the FIRST response is the one that counts. */
// @does A chit id in -> we record when we first responded, once only -> the response time.
router.post('/:chit_id/respond', auth, NOT_MIGRATED, ...contract.checked('POST /:chit_id/respond'), async (req, res) => {
  try {
    const entity_id = ctx(req);
    if (!(await mine(entity_id, req.params.chit_id))) return problem(req, res, { status: 404, code: 'NOT_FOUND', ...said('Not found') });
    /* ⚠️ COALESCE, so a second tap does not move the response time later and quietly turn a met target into a
       breach — or the reverse. */
    const r = await withEntity(entity_id, (db) =>
      db.query(
        `UPDATE chit_sla SET responded_at = COALESCE(responded_at, now()), updated_at = now()
        WHERE entity_id=$1 AND chit_id=$2 RETURNING responded_at`,
        [entity_id, req.params.chit_id]
      )
    );
    if (!r.rows.length) return problem(req, res, { status: 404, code: 'SERVICE_NOT_TRACKED', ...said('Not tracked', 'Start the service clock first.') });
    res.json({ message: 'Response recorded', responded_at: r.rows[0].responded_at });
  } catch (e) {
    failed(req, res, e);
  }
});

/** POST /:chit_id/resolve — WHAT was done. Closure (did they accept it) is a separate act, deliberately. */
// @does A chit id, a resolution code and a note in -> we record what was done to resolve the request -> the resolution time and code.
router.post('/:chit_id/resolve', auth, NOT_MIGRATED, ...contract.checked('POST /:chit_id/resolve'), [body('resolution_code').isString()], validate, async (req, res) => {
  try {
    const entity_id = ctx(req);
    if (!(await mine(entity_id, req.params.chit_id))) return problem(req, res, { status: 404, code: 'NOT_FOUND', ...said('Not found') });
    const code = String(req.body.resolution_code);
    if (!sla.RESOLUTION_CODES.includes(code))
      return problem(req, res, { status: 400, code: 'VALIDATION_FAILED', field: 'resolution_code', ...said('Bad resolution', 'resolution_code must be one of: ' + sla.RESOLUTION_CODES.join(', ')) });
    const r = await withEntity(entity_id, (db) =>
      db.query(
        `UPDATE chit_sla SET resolved_at = COALESCE(resolved_at, now()), resolution_code = $3,
              resolution_note = $4, updated_at = now()
        WHERE entity_id=$1 AND chit_id=$2 RETURNING resolved_at, resolution_code`,
        [entity_id, req.params.chit_id, code, req.body.note ? String(req.body.note).slice(0, 500) : null]
      )
    );
    if (!r.rows.length) return problem(req, res, { status: 404, code: 'SERVICE_NOT_TRACKED', ...said('Not tracked', 'Start the service clock first.') });
    res.json({ message: 'Resolution recorded', ...r.rows[0] });
  } catch (e) {
    failed(req, res, e);
  }
});

/**
 * ⭐ POST /:chit_id/pause — stop the clock, and say on whom.
 *
 * ⚠️ THIS WRITES INTO EVERY PARTICIPANT'S COPY via the b147 SECURITY DEFINER function, gated the same way
 * chit_line_deliver is. A pause only I can see is not a disputable fact — it is my private opinion about time,
 * which is what every other service desk already has.
 */
// @does A chit id and a reason in -> we pause its service clock, one open pause at a time -> the new pause.
router.post('/:chit_id/pause', auth, NOT_MIGRATED, ...contract.checked('POST /:chit_id/pause'), [body('reason').isString()], validate, async (req, res) => {
  try {
    const entity_id = ctx(req);
    const chit_id = req.params.chit_id;
    /* ⚠️ THE CHEAP REFUSAL FIRST — a bad reason needs no database at all, so it is checked before any
       connection is taken. Validating after opening a transaction pays for a round trip to say "no". */
    const reason = String(req.body.reason);
    if (!sla.PAUSE_REASONS.includes(reason))
      return problem(req, res, { status: 400, code: 'VALIDATION_FAILED', field: 'reason', ...said('Bad reason', 'reason must be one of: ' + sla.PAUSE_REASONS.join(', ')) });

    const pause_id = crypto.randomUUID();

    /**
     * ⭐⭐ THREE TRANSACTIONS BECOME ONE — ownership, the already-paused check, and the write. Twelve round
     * trips, since `withEntity` costs four each (BEGIN · set_config · query · COMMIT, db/index.js).
     *
     * ⚠️⚠️ AND HERE IT IS A CORRECTNESS FIX, NOT ONLY A SPEED ONE. The "one open pause at a time" check and the
     * insert it guards ran in SEPARATE transactions, so two requests arriving together could both read zero
     * open pauses and both start one. lib/sla merges overlapping pauses from the same claimant, so the second
     * would look recorded and silently change nothing — the exact outcome the check exists to prevent. Inside
     * one transaction the read and the write are the same unit of work.
     *
     * ⭐ HOW THIS ENDPOINT IS USED: `svcPause` — the PAUSE button on the service panel of an open chit
     * (cap-service.js). One call site, and it is the write that the whole SLA clock hangs off.
     */
    const out = await withEntity(entity_id, async (db) => {
      if (!(await mine(entity_id, chit_id, db))) return { notFound: true };

      /* ⚠️ ONE OPEN PAUSE AT A TIME, PER CLAIMANT. Two open pauses from the same party overlap by construction,
         and lib/sla would merge them into one — so the second would look recorded and change nothing. */
      const open = await db.query(
        `SELECT pause_id FROM chit_sla_pause
          WHERE entity_id=$1 AND chit_id=$2 AND paused_to IS NULL AND claimed_by_entity_id=$1 LIMIT 1`,
        [entity_id, chit_id]
      );
      if (open.rows.length) return { already: true };

      const n = await db.query(`SELECT chit_sla_pause_start($1,$2,$3,$4,$5,$6) AS copies`, [
        chit_id,
        pause_id,
        req.body.from || null,
        reason,
        req.body.note ? String(req.body.note).slice(0, 300) : null,
        req.body.on_counterparty === true
      ]);
      return { copies: n.rows[0].copies };
    });

    if (out.notFound) return problem(req, res, { status: 404, code: 'NOT_FOUND', ...said('Not found') });
    if (out.already)
      return problem(req, res, { status: 409, code: 'SERVICE_ALREADY_PAUSED', ...said('Already paused', 'This request is already paused by you — end that pause before starting another.') });
    res.json({ message: 'Clock paused', pause_id, copies: out.copies });
  } catch (e) {
    failed(req, res, e, 'from');
  }
});

/** POST /:chit_id/pause/:pause_id/end — restart the clock. */
// @does A pause id and an optional end time in -> we end the pause and restart the clock on every copy -> a confirmation, or 409 if it was already ended.
router.post('/:chit_id/pause/:pause_id/end', auth, NOT_MIGRATED, ...contract.checked('POST /:chit_id/pause/:pause_id/end'), async (req, res) => {
  try {
    const entity_id = ctx(req);
    if (!(await mine(entity_id, req.params.chit_id))) return problem(req, res, { status: 404, code: 'NOT_FOUND', ...said('Not found') });
    const to = req.body.to || null;
    if (to !== null && (typeof to !== 'string' || Number.isNaN(Date.parse(to))))
      return problem(req, res, { status: 400, code: 'VALIDATION_FAILED', detail: 'The time the pause ended is not a time we can read.', field: 'to', legacy: { error: 'Cannot read this time. Pick it again.' } });
    const n = await withEntity(entity_id, (db) =>
      db.query(`SELECT chit_sla_pause_end($1,$2,$3) AS copies`, [req.params.chit_id, req.params.pause_id, to])
    );
    /* ⚠️ ZERO COPIES MEANS THE PAUSE WAS ALREADY CLOSED — said plainly rather than reported as success. Re-ending
       silently would let someone believe they had corrected an end time that never moved. */
    if (!Number(n.rows[0].copies)) return problem(req, res, { status: 409, code: 'SERVICE_PAUSE_ENDED', ...said('Not open', 'That pause is already ended — its end time cannot be moved.') });
    res.json({ message: 'Clock restarted', copies: n.rows[0].copies });
  } catch (e) {
    failed(req, res, e, 'to');
  }
});

/**
 * ⭐⭐ POST /:chit_id/pause/:pause_id/answer — accept or reject the OTHER side's pause.
 *
 * This is the disagreement, made into a fact. Everything else in this file is bookkeeping; this is the feature.
 */
// @does A pause id and accepted yes or no in -> we record accepting or rejecting the other side's pause, never your own -> a confirmation with the copies updated.
router.post('/:chit_id/pause/:pause_id/answer', auth, NOT_MIGRATED, ...contract.checked('POST /:chit_id/pause/:pause_id/answer'), [body('accepted').isBoolean()], validate, async (req, res) => {
  try {
    const entity_id = ctx(req);
    if (!(await mine(entity_id, req.params.chit_id))) return problem(req, res, { status: 404, code: 'NOT_FOUND', ...said('Not found') });
    const n = await withEntity(entity_id, (db) =>
      db.query(`SELECT chit_sla_pause_answer($1,$2,$3,$4) AS copies`, [
        req.params.chit_id,
        req.params.pause_id,
        req.body.accepted === true,
        req.identity.display_name || null
      ])
    );
    res.json({ message: req.body.accepted === true ? 'Pause accepted' : 'Pause rejected — the clock is now contested', copies: n.rows[0].copies });
  } catch (e) {
    /* The SQL refuses a party answering its own claim. That is a deliberate rule, not an internal failure, so it
       must not come back as a 500 the caller cannot act on. */
    if (/cannot answer its own/.test(e.message || '')) {
      return problem(req, res, { status: 409, code: 'SERVICE_OWN_CLAIM', ...said('Your own claim', 'You raised this pause — the other party is the one who accepts or rejects it.') });
    }
    failed(req, res, e);
  }
});

router.openapi = { paths: contract.pathsOf(), schemas: {} }; // S9: the seven routes (lib/service-contract.js)

module.exports = router;
