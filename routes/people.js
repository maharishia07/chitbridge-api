'use strict';
/**
 * OWNS      GET /api/people: the shop's people for the Employees app, with what this login may do to each.
 * routes/people.js — P1: GET /api/people, the shop's people for the Employees app. ONE read, ONE trip.
 *
 * The five actions (add · what they can do · reset code · switch off/on · cover) are NOT wrapped: routes/actors.js already
 * has them — POST /, PATCH /:id, DELETE /:id/pin, PUT /:id/status, PUT /:id/delegate — and the screen calls those. This route
 * only answers "who, and what may THIS login do to each" (lib/people.js), so a refused action is greyed WITH its sentence.
 * A person can read the list (colleagues); every action is then refused with the owner-only sentence. The actions still
 * refuse on their own — this is never the check, only the early word.
 * R112: each person also carries code_given (who gave their last first code, and when), one join on the code_issued trail row.
 * FLOW   auth → schema check (lib/people-contract.js) → readBatch (one trip, the shop's scope) → lib/people.view → JSON
 * CARD 17-people-employees-hr-and-payroll/people-list-with-may-why
 * CALLED BY server.js (mounted at /api/people)
 */
const express = require('express');
const pageLimit = require('../lib/page-limit'); /* LIM2: the ONE pager — asked = a page (server max), not asked = every row, as before */
const PAGE_DEFAULT = 50,
  PAGE_MAX = 200; /* one page of this file's lists */
const router = express.Router();
const auth = require('../middleware/auth');
const { readBatch } = require('../db'); /* R112: access_events is under RLS, so the list is read in the shop's own scope — still ONE trip */
const { isOwner } = require('../lib/owner');
const people = require('../lib/people');
const { problem } = require('../lib/problem'); // API-STANDARD S1: the one error writer; its old body is frozen in docs/contracts/api-legacy.json
const { failed, contract } = require('../lib/people-contract'); // the contract (the route's operation) and the words of a fault

const PAY_OWNER_ONLY = 'Only the owner can see or change how pay runs are approved.';

/** W6: one small read says whether this shop is a practice, so the Add-a-person picker speaks its words (Bookkeeper · Reviewer); no list is read */
const isPractice = async (entity_id, identity_id) => (await people.practiceOf(entity_id, identity_id)) === true;

// @does Optionally for=add in -> we read the shop's people, not removed, with their access levels, or the add-a-person view -> the list.
router.get('/', auth, ...contract.checked('GET /'), async (req, res) => {
  try {
    /* ?for=add — the Add-a-person form only needs may/why + the picker: no list is read (no query past auth) */
    const entity_id = auth.entityOf(req);
    if (req.query.for === 'add') return res.json(people.addView({ owner: isOwner(req), firm: await isPractice(entity_id, req.identity.identity_id) }));
    /* one statement: the shop's human people (not removed) and the owner's handle for the user-id fallback.
       access_level / whole_entity are b173 columns — the row is read with `to_jsonb` so a shop that has not had it yet
       still answers (the level then comes from the old hat, lib/access.js). */
    /* CX6 (E1): the shop row is the left side, so its country comes back even with no people yet (one row, identity_id null) */
    const [peopleRead] = await readBatch(entity_id, req.identity.identity_id, [
      {
        text: `SELECT i.identity_id, i.display_name, i.actor_key, i.user_id, i.actor_role, i.phone, i.hat, i.break_status,
              i.can_see_costs, i.current_task_count, i.last_active_at, i.delegate_actor_id,
              (i.access_level::text) AS access_level, ((i.whole_entity::text)::boolean) AS whole_entity,
              i.email, (i.email IS NOT NULL AND i.email <> '') AS has_email,
              e.user_id AS entity_handle, e.country AS entity_country, ${people.firmSql('e')} AS entity_firm,
              ci.at AS code_at, ci.by_name AS code_by, ci.channel AS code_channel
         FROM identities e
         LEFT JOIN identities i ON i.parent_entity_id = e.identity_id AND ${people.peopleSql('i')}
         LEFT JOIN LATERAL (
              SELECT ev.at, ev.after_value->>'channel' AS channel, g.display_name AS by_name
                FROM access_events ev LEFT JOIN identities g ON g.identity_id = ev.changed_by
               WHERE ev.subject_identity_id = i.identity_id AND ev.action = 'code_issued'
               ORDER BY ev.at DESC LIMIT 1) ci ON true
        WHERE e.identity_id = $1
        ORDER BY (i.break_status = 'deactivated'), i.display_name`,
        params: [entity_id]
      }
    ]);
    const country = peopleRead.rows[0] && peopleRead.rows[0].entity_country;
    const view = people.view(
      peopleRead.rows.filter((row) => row.identity_id),
      { owner: isOwner(req), country, firm: !!(peopleRead.rows[0] && peopleRead.rows[0].entity_firm) }
    );
    res.json(Object.assign(view, pageLimit.pageOut('people', view.people, pageLimit.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))));
  } catch (err) {
    problem(req, res, failed(err, req)); /* the real error is logged with the request id (safeErr, inside failed) */
  }
});

/* PPL-59: the owner's pay settings: the flag and the read-only facts behind it (the accounts a pay run posts to, the pack version). Owner only: a staff seat gets 403 and nothing is read. */
// @does Optionally nothing in -> we read the shop's pay settings (the approve flag, the pay accounts, the pack version), owner only -> one answer.
router.get('/pay-settings', auth, ...contract.checked('GET /pay-settings'), async (req, res) => {
  if (!isOwner(req)) return problem(req, res, { status: 403, code: 'OWNER_ONLY', detail: PAY_OWNER_ONLY, legacy: { error: PAY_OWNER_ONLY, message: PAY_OWNER_ONLY } });
  try {
    res.json(await require('../lib/pay-settings').read(auth.entityOf(req), req.identity.identity_id));
  } catch (err) {
    problem(req, res, failed(err, req));
  }
});

router.openapi = { paths: contract.pathsOf(), schemas: {} }; // S9: the route (lib/people-contract.js)
module.exports = router;
