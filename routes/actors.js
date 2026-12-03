/* ⭐ Every kind of id, its shape and which of them may be sent to: docs/NAMESPACE.md, with the
 * OWNS  /api/actors: the shop's people and co-assists — their hats, sessions, breaks and the task hand-over when one goes.
 * CALLED BY server.js (mounted at /api/actors), the People page and the Task panel.
 * FLOW  auth → validate → the owner gate → one transaction (withEntity) → the answer with may/why
 * CARD 17-people-employees-hr-and-payroll/add-edit-switch-off-a-person
   machine-checked table in docs/namespace.yaml (guard: tests/namespace.test.cjs). */
// routes/actors.js — B3 Actor model API
// All endpoints for create login manage actors

const { frag } = require('../lib/sql-frag'); /* a built SQL fragment is marked; a value is a $n parameter */
const { shopCountrySql } = require('../lib/country-setup'); /* GOV-AU1 #164 · STD2: the owning shop's country, one fragment */
const logger = require('../lib/logger');
const { tolerate: tolerateSecret } = require('../lib/identity-secret'); /* b874-tolerant: the credential view is read only once it exists */
const express = require('express');
const PL = require('../lib/page-limit'); /* LIM2: the ONE pager — asked = a page (server max), not asked = every row, as before */
const PAGE_DEFAULT = 50,
  PAGE_MAX = 200; /* one page of this file's lists */
/** the break_status each ?status= of the people list keeps (the same four filters the list always had) */
const STATUS_FILTER = new Map([
  ['active', ` AND break_status = 'active'`],
  ['leave', ` AND break_status IN ('short_break','leave')`],
  ['inactive', ` AND break_status = 'deactivated'`],
  ['removed', ` AND break_status = 'removed'`]
]);
const empCode = require('../lib/employee-code'); // M02: the one place an employee's first code is minted, e-mailed and shown
/** The e-mail on file for an employee (identities.email), or '' — a read that can never fail the request. */
const actorEmail = async (id) => {
  try {
    const r = await boundRead(db, id, 'SELECT email FROM identities WHERE identity_id = $1', [id]);
    return (r.rows[0] && r.rows[0].email) || '';
  } catch (e) {
    logger.fellBack('actors actorEmail: the read failed — left blank', e);
    return '';
  }
};
const devOtp = require('../lib/dev-otp'); // NEVER gate OTP exposure on process.env.DEV_OTP directly
const identityAuth = require('../lib/identity-auth'); // [capability: sign-in] the one token issuer, entity or coassist
const accessEvents = require('../lib/access-events'); // b172 — who changed whose access
const schema = require('../lib/schema'); // b173 — deploy-before-migration column probe
const access = require('../lib/access'); // b173 — the one place that knows what a level means (FX-L2C: the INSERT writes it)
const assignPeople = require('../lib/assign-people'); // I4/I9: open load per person and the one suggested holder
const railActions = require('../lib/rail-actions'); // T1-RAIL — who is moving the copy (the rail's level ladder)
const router = express.Router();
/**
 * ⭐ SEC-145 · emailWriteCap — a per-OWNER hourly budget on Add / Edit calls that carry an e-mail (ACTOR_EMAIL_WRITES_PER_HOUR, default 40), counted before the write, so an owner cannot walk a list of
 * addresses through Add or Edit to see which are held on the platform. Over it: the one 429 RATE_LIMITED. Calls without an e-mail are never counted.
 */
const emailWriteCap = require('../lib/rate-limit').rateLimit({
  name: 'actors-email-writes',
  windowMs: 60 * 60 * 1000,
  max: require('../lib/limits').intFromEnv('ACTOR_EMAIL_WRITES_PER_HOUR', 40),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => 'owner:' + String((req.identity && (req.identity.parent_entity_id || req.identity.identity_id)) || 'nobody'),
  skip: (req) => !(req.body && typeof req.body.email === 'string' && req.body.email.trim()),
  message: { error: 'Too many tries', message: 'That is a lot of e-mail changes in an hour. Wait a while, then try again.' }
});
/* SEC2 · THE ONE owner gate on every people WRITE (lib/owner.js ownerOnly, the sentence lib/people.js already shows on the
   People screen). Before it, delegate and settings had no check at all and the others refused a person by an accidental 404. */
const people = require('../lib/people'); // PP-03b: stateOf, the one reader of on · away · off
const ownerWrite = require('../lib/owner').ownerOnly(people.OWNER_ONLY);
const { boundRead } = require('../lib/bound-read'); /* SEC-198: the identities read runs under its own id's binding */
/* PEOPLE-EMAIL (SEC2): identities.email is UNIQUE across every sign-in (000_baseline_part2.sql identities_email_key), so the
   owner's own address on a staff row collides. Said in words with a code — never "Key taken", never a 500 (the answer is words.emailTaken, lib/actors-contract.js). */
const emailTaken = (err) => !!(err && err.code === '23505' && /email/i.test(String(err.constraint || err.detail || '')));
/**
 * ⭐ SEC-145 · emailRefusal(entity_id, email) → the 409 spec for an e-mail the platform already holds. Two answers only: the honest words (EMAIL_TAKEN) when the address is on THIS owner's own
 * list (their own sign-in or a person they added: they may know that), and ONE fixed sentence (EMAIL_UNAVAILABLE) for every other holder, so a signed-in owner cannot use Add or Edit to
 * test whether an address has an account elsewhere. Both branches run the same one read, so the time says nothing either.
 */
async function emailRefusal(entity_id, email) {
  const mine = await withEntity(entity_id, (shop) =>
    shop.query('SELECT 1 FROM identities WHERE LOWER(email) = LOWER($1) AND (identity_id = $2 OR parent_entity_id = $2) LIMIT 1', [String(email || '').trim(), entity_id])
  );
  return { status: 409, ...(mine.rows.length ? words.emailTaken() : words.emailUnavailable()) };
}

/**
 * ── loginIdFor — THE LOGIN A CO-ASSIST ACTUALLY TYPES ──────────────────────────────────────────────────────
 *
 * Athi, 2026-08-23: *"when you create the employee user id, you have created as kavya@chola auto care — it
 * cannot be the case. As the user id, there should not be any space allowed. It has to be
 * employeename@entity-user-id."*
 *
 * ⚠️⚠️ FOUR PLACES BUILT IT FROM `display_name`, WHICH IS THE ONE PART THAT IS ALLOWED TO CHANGE. It happens to
 * work today only because the login route resolves `user_id` FIRST and `display_name` SECOND — a deliberate
 * compatibility path so nobody is locked out. So the app was not handing out a broken string; it was **teaching
 * the wrong handle**, and the difference only shows up later: rename the workshop and every login taught this
 * way stops matching, while `user_id` — chosen at registration and never changed — would still be true.
 *
 * ⚠️ AND A HANDLE WITH SPACES IS WRONG ON ITS FACE. `kavya@Chola Auto Care` is not something a person believes
 * they should type into a username box, so the correct-looking one gets guessed at instead.
 *
 * ⭐ Three other sites already did this properly (they read `user_id` and fall back). This is that lookup, once,
 * so the four that did not can stop inventing it. `slug()` is the fallback rather than the raw name, because a
 * fallback that reintroduces spaces defeats the whole point.
 */
async function loginIdFor(actor_key, req) {
  let handle = null;
  try {
    const r = await boundRead(db, req.identity.identity_id, 'SELECT user_id FROM identities WHERE identity_id = $1', [req.identity.identity_id]);
    handle = r.rows[0] && r.rows[0].user_id;
  } catch (e) {
    logger.fellBack(
      'actors loginIdFor: the read failed — carried on without it',
      e
    ); /* unreadable → fall through to the slug, never to a name with spaces in it */
  }
  return `${actor_key}@${handle || require('../lib/handle').slug(req.identity.display_name || '')}`;
}

/* splitLogin — the ONE splitter for what somebody types at a sign-in box — moved to lib/identity-auth.js with the
   sign-in itself (M06); nothing in this file splits a login any more. */
const mintuserid = require('../lib/mintuserid'); /* the ONE builder for an employee id */

const { body } = require('express-validator');
const { v4: uuidv4 } = require('uuid');
const { query: db, withEntity } = require('../db');
const { validate, validateAsProblem, schemaValidate, sanitise } = require('../middleware/validate');
const { problem, uuidParam } = require('../lib/problem'); // API-STANDARD S1: the one error writer; each answer's old body is frozen in docs/contracts/api-legacy.json
const { declaresStatuses } = require('../lib/contract-kit'); // a gate that refuses nothing and says which statuses a call under it can answer
const { VERIFY_REFUSALS } = require('../lib/signin-contract');
const contract = require('../lib/actors-contract'); // the contract (each route's operation) and the words of a refusal
const { words, failed, failedBare } = contract;
const auth = require('../middleware/auth');
const signin = require('./signin');

/** the schema check of one route, to spread after its chain (lib/actors-contract.js): a body that is not an object, or a page asked twice, is refused 400 in the chains' own "Validation failed" body; a route with no input has none */
/* PPL-26 (BH-12, the api #649 pattern): a person id in the address that is not a uuid names nobody in this shop. Answered 404 in words here, before the database puts its own words into a 500 */
router.param('id', uuidParam(words.coAssistGone)); /* K-1: the one shared guard, the same words */
router.param('chit_id', uuidParam(words.chitNotFound)); /* K-1: chit_status.chit_id is a uuid column; a bad id names no chit */

/* PPL-26: a chain's trim() turns a list or an object into the text "[object Object]" BEFORE the schema looks, so a field that is trimmed is checked for being one plain value first (the message is the chain's way, the body its old "Validation failed") */
const plainValue = (value) => value === null || typeof value !== 'object';
const PLAIN = 'Send one value, not a list or an object';

const checked = (route) => {
  const operation = contract.actors.operationFor(route);
  return operation.parameters || operation.requestBody ? [schemaValidate(operation, route === 'POST /login' ? contract.loginOptions : contract.schemaOptions)] : [];
};

/** the colleague a leaver's or leave-taker's open work goes to, read up-front so the transaction holds only writes → { actor }, or { refusal: words } (none named · not on shift or not allowed · `notThisId` is the one going) */
async function routeTargetOf(entity_id, target_actor_id, notThisId, held) {
  if (!target_actor_id) return { refusal: words.targetRequired() };
  const heir = await heirOf({ query: db }, entity_id, target_actor_id, held, notThisId);
  return heir.actor ? { actor: heir.actor } : { refusal: held && held.plugs && held.plugs.length > 1 ? words.targetNotFor(heir.failedPlug) : words.targetNotActive() }; /* one kind held: the old words; two: say which kind */
}

/** CRM leaver: their open FOLLOW-UPS leave with them on deactivate or remove (lib/crm-followups): to the colleague chosen for their tasks, else the shop's default assignee, else the Unassigned bucket → how many moved */
async function rerouteLeaverFollowups(client, entity_id, actor_id, action, targetActor) {
  if (action !== 'deactivate' && action !== 'remove') return 0;
  return crmFollowups.rerouteFollowups(client, entity_id, actor_id, await crmFollowups.heirOf(client, entity_id, actor_id, targetActor));
}

/**
 * SET-31 · the entity's own task ceiling: entity_actor_settings.default_max_tasks (Settings › Work), or null when
 * the owner never set one (then the 1-100 validator is the only bound, as before) or the table is absent.
 * Per-actor max_tasks may be lower, never higher. Read ONLY when the request carries max_tasks (round-trip budget).
 */
async function entityTaskCap(entity_id) {
  if (!(await schema.hasTable('entity_actor_settings'))) return null;
  const settingsRow = await withEntity(entity_id, (shop) => shop.query(`SELECT default_max_tasks FROM entity_actor_settings WHERE entity_id = $1`, [entity_id])); /* SEC-75: RLS */
  return (settingsRow.rows[0] && settingsRow.rows[0].default_max_tasks) || null;
}
/**
 * SET-31 · route guard for POST and PATCH /actors, run before the handler so the handlers stay as they were:
 * a per-actor max_tasks above the ceiling is a 400 naming the number (words.overTaskCap). No max_tasks in the body = no read, no change
 * (a new actor given none keeps today's default of 10; the stored default is not applied without a read).
 */
async function taskCapGuard(req, res, next) {
  try {
    const sent = req.body && req.body.max_tasks;
    if (sent === undefined || sent === null || sent === '' || typeof sent === 'object') return next(); /* PPL-26: a list or an object is the validators' to refuse, before any read */
    const ceiling = await entityTaskCap(auth.entityOf(req));
    if (ceiling && parseInt(sent, 10) > ceiling) return problem(req, res, { status: 400, ...words.overTaskCap(ceiling) });
    next();
  } catch (err) {
    next(err);
  }
}
const personSession = require('../lib/person-session'); // PEOPLE-SRV1 (G4): the one session listing — closeBy ends a person's phones
const keysRoute = require('../lib/api-keys'); // PEOPLE-SRV1 (G4): the one key list — endKeysBy ends the keys a person opened   // M06: the sign-in handlers live there; /login, /set-pin, /check-login are aliases

// ── Helpers ─────────────────────────────────────────────────

// ⚠️ ONE generator (lib/bridgeid.js) — this was one of six copies, on the weak-PRNG side of the split.
const generateBridgeId = require('../lib/bridgeid').generateBridgeId;
const crmFollowups = require('../lib/crm-followups'); // CRM leaver: a leaver's open follow-ups move with their tasks
const { ASSIGN_JOBS } = require('../lib/actors-assign-jobs'); // the three jobs of PUT /assign/:chit_id

/* ⚠️ SECURITY FIX BY CONSOLIDATION. This issued a co-assist LOGIN OTP from Math.random(), whose V8 state is
   recoverable — an attacker able to observe some output can predict a victim's code. The S4 reviewer fix said
   exactly this in 2026-07-13 and was applied to routes/entities.js only; this copy never got it. */
const generateOTP = require('../lib/otp').generateOTP;
const { taskCount, assignChit, rerouteOpenTasks, openHeld, assignableActor, heirOf, jobPlugOf } = require('../lib/assign-chit');
const { clientAccessOf, pickUpOf } = require('../lib/assign-register'); /* ⭐ TA1 · W1-RAIL: the one writer of who holds a chit and of a person's task count */

// Suggest actor_key from full name
// Ravi Kumar → ravik
const suggestKey = (name) => {
  const parts = name.trim().toLowerCase().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 8);
  return parts[0] + parts[1][0];
};

// Check if actor_key is available under entity
/**
 * ⚠️⚠️ THIS EXCLUDED `removed` AND THE DATABASE DOES NOT, so the app promised a key was free and the INSERT then
 * violated `uq_actor_key_per_entity UNIQUE (actor_key, parent_entity_id)` — a 500 reading *"Something went
 * wrong — please try again"*, which invites exactly the retry that can never work. Found 2026-08-23 removing
 * three test co-assists and trying to recreate them with the same names: the checker said available, the
 * create failed, and nothing on screen connected the two.
 *
 * ⭐⭐ AND THE DATABASE IS RIGHT, WHICH IS WHY THE CHECK MOVED RATHER THAN THE CONSTRAINT. A departed
 * co-assist's key is stamped into history: `by_actor` on every line event they ever recorded says "Ramesh".
 * Re-issuing `ramesh` to a different person would silently make those records ambiguous — the job card would
 * claim work was done by someone who had not joined yet. A key is not a slot to be recycled; it is a name in an
 * audit trail.
 *
 * ⚠️ So the fix is to stop LYING about availability, not to free the key. `removed` counts as taken.
 */
const isKeyAvailable = async (actor_key, parent_entity_id) => {
  const result = await db(
    `SELECT 1 FROM identities
     WHERE actor_key = $1
     AND parent_entity_id = $2`,
    [actor_key, parent_entity_id]
  );
  return result.rows.length === 0;
};

// ── POST /api/actors/suggest-key ────────────────────────────
// Suggest actor_key from display_name
// Used live as admin types name
// @does A display name in -> we suggest a free login key, adding a number if it is taken -> the suggested key and whether it is available.
router.post('/suggest-key', auth, [body('display_name').custom(plainValue).withMessage(PLAIN).trim().notEmpty()], validateAsProblem, ...checked('POST /suggest-key'), async (req, res) => {
  try {
    const entity_id = req.identity.identity_id;
    const name = req.body.display_name;
    let suggested = suggestKey(name);
    let suffix = 1;
    let available = await isKeyAvailable(suggested, entity_id);

    // If taken — suggest with suffix
    // ravik → ravik2 → ravik3
    while (!available && suffix < 10) {
      suggested = suggestKey(name) + (suffix + 1);
      available = await isKeyAvailable(suggested, entity_id);
      suffix++;
    }

    res.json({
      suggested_key: suggested,
      available,
      login_format: await loginIdFor(suggested, req),
      alternatives: [suggestKey(name) + '2', suggestKey(name) + 'r', name.trim().toLowerCase().replace(/\s+/, '').slice(0, 6)]
    });
  } catch (err) {
    problem(req, res, failed(err, req, 'Suggest failed'));
  }
});

/** AK: the Bookkeeper or Accountant label sets the manager hat, in a SHOP only (a practice, or an unknown, keeps the hat sent) */
async function hatForNewActor(actorRole, accessLevel, hatSent, entityId, byIdentity) {
  const asked = access.labelHat(actorRole, accessLevel);
  return (asked && (await require('../lib/people').practiceOf(entityId, byIdentity)) === false ? asked : null) || hatSent;
}

// ── POST /api/actors ─────────────────────────────────────────
// Create a new actor under entity
// @does Name, optional e-mail, login key and role in -> we let the owner add a co-assist under the shop with a first sign-in code -> the new co-assist (owner only).
router.post(
  '/',
  auth,
  ownerWrite,
  taskCapGuard,
  emailWriteCap,
  [
    body('display_name').custom(plainValue).withMessage(PLAIN).trim().isLength({ min: 2, max: 100 }).withMessage('Name is required, 2 to 100 characters') /* H-h1: PATCH already caps 100; an unbounded POST name reached the column and answered 500 */,
    /* PEOPLE-EMAIL (SEC2): stored, so the first code — and every reset / reactivate — has somewhere to go */
    body('email').optional({ checkFalsy: true }).custom(plainValue).withMessage(PLAIN).trim().isEmail().withMessage('That e-mail does not look right').isLength({ max: 200 }),
    /* ⚠ 4–12. An employee's sign-in is `key@entity-user-id` — two names joined — and this half had no maximum
       at all, so a 40-character key would have produced a login nobody could type. The cap is on CREATE only:
       an actor_key is never re-validated on edit, so no existing co-assist is locked out by it. */
    body('actor_key')
      .custom(plainValue)
      .withMessage(PLAIN)
      .trim()
      .isLength({ min: 4, max: 12 })
      .matches(/^[a-z0-9]+$/)
      .withMessage('Lowercase and numbers only — 4 to 12 characters'),
    body('actor_role').optional().custom(plainValue).withMessage(PLAIN).trim().isLength({ max: 100 }),
    body('phone').optional().custom(plainValue).withMessage(PLAIN).trim().isLength({ max: 20 }),
    body('max_tasks').optional().isInt({ min: 1, max: 100 }),
    /* ⚠️ `hat` STAYS ACCEPTED until b173's column is retired — an older client may still send it, and
       refusing it would break a screen that has not been redeployed yet. lib/access.js maps it. */
    body('hat').optional().isIn(['view_only', 'act', 'audit', 'mis', 'manager']),
    body('access_level').optional().isIn(['viewer', 'commenter', 'editor']),
    body('whole_entity').optional().isBoolean(),
    body('can_see_costs').optional().isBoolean() /* RC-3 (19 Nov): the Reviewer seat in ONE step (commenter + whole entity + sees costs = the auditor seat); the PATCH was the only way to the third fact */
  ],
  validateAsProblem,
  ...checked('POST /'),
  async (req, res) => {
    try {
      /**
       * ⭐⭐ PROVISIONING AN IDENTITY IS THE ENTITY'S, NOT A CO-ASSIST'S. IAM-SPEC §29 left this unstated and
       * Athi asked me to decide, so: creating and modifying co-assists requires the ENTITY login.
       *
       * ⚠️ THIS IS NOT ROLE-AS-PERMISSION, which Athi ruled out. Access is binary — editable or read-only —
       * and that governs WORK. Who may mint an identity is a different axis: it is ownership of the namespace,
       * not a level in an org chart. The precedent is already in this file: "only the account owner can change
       * who sees costs and margin."
       *
       * ⚠️⚠️ AND IT CLOSES A REAL DEFECT. `entity_id` was req.identity.identity_id — for an ACTOR that is
       * their OWN id, so an act-hat co-assist (who passes the hat gate) creating a co-assist would parent it
       * to THEMSELVES: an actor whose parent is an actor. It would belong to no entity, never appear in the
       * co-assist list that queries parent_entity_id, and take its login handle from the actor's own row. On
       * PATCH the same bug was harmless BY ACCIDENT — the WHERE matched nothing and returned 404 — which is
       * exactly why it survived: it looked like a permission working.
       */
      /* SEC2: the refusal itself is `ownerWrite` on the route (lib/owner.js) — one gate for every people write. */

      const entity_id = auth.entityOf(req);
      /**
       * ⭐⭐ THE LOGIN HANDLE IS `key@user_id`, NOT `key@display name`. Athi, 2026-08-18: *"can we say how the
       * userid of the employee exists — employee-given-name@entity-use-id; this combination should be unique."*
       *
       * ⚠️ HE IS RIGHT, AND display_name COULD NEVER HAVE CARRIED IT. display_name has NO unique index;
       * `user_id` does (idx_identities_user_id, on lower(user_id)). So today:
       *   · two businesses may both be "Alpha Timers" — `ravi@Alpha Timers` names neither
       *   · an owner renames the business and every employee's login changes under them, silently
       *   · it carries spaces and capitals, typed at a counter, in a hurry, often on a phone
       *
       * ⚠️ ONE CORRECTION TO THE BRIEF: uniqueness is not enforced on the combined string. The constraint is
       * `UNIQUE(actor_key, parent_entity_id)` — per entity, which is stronger and already right. A globally
       * unique user_id makes the RENDERED handle unique as a consequence. The constraint does not change.
       *
       * ⚠️ AND IT IS READ FRESH, NOT TAKEN FROM THE TOKEN. user_id is mutable; a copy in a JWT would print a
       * handle the owner had already changed. Same reasoning as the hat in middleware/auth.js.
       */
      let entity_handle = req.identity.display_name;
      /**
       * ⭐⭐ AND THE PARENT'S BRIDGE ID, because the STORED employee id falls back to it.
       * ⚠️ The displayed handle and the stored id are NOT the same value and must not be conflated: the display
       * may fall back to a display_name (readable, not unique), while the stored id may only ever fall back to
       * the bridge id (unique, non-null, stable). A display_name in a user_id would break the unique index the
       * first time two businesses shared a name.
       */
      let entity_row = null;
      try {
        const _u = await boundRead(db, entity_id, 'SELECT user_id, display_name, bridge_id FROM identities WHERE identity_id = $1', [entity_id]);
        entity_row = _u.rows[0] || null;
        if (entity_row) entity_handle = entity_row.user_id || entity_row.display_name || entity_handle;
      } catch (e) {
        logger.fellBack('actors: the read failed — carried on without it', e); /* fall back to the name we already have — never print an empty handle */
      }
      const entity_name = entity_handle;
      const display_name = sanitise(req.body.display_name);
      const actor_key = req.body.actor_key.toLowerCase().trim();
      const actor_role = sanitise(req.body.actor_role || '');
      const phone = req.body.phone || null;
      const max_tasks = req.body.max_tasks || 10;
      const list = ['view_only', 'act', 'audit', 'mis', 'manager'].includes(req.body.hat) ? req.body.hat : 'act';

      // Check key available
      const available = await isKeyAvailable(actor_key, entity_id);
      if (!available) return problem(req, res, { status: 400, ...words.keyTaken(actor_key, entity_name) });

      // Generate IDs
      const identity_id = uuidv4();
      const bridge_id = generateBridgeId();
      // ⭐ [capability: sign-in] fixedOtp('entity') closes the isSealed() gap generateOTP() never checked —
      // see lib/identity-auth.js. Same fixed code as an entity's own OTP on a LOCAL stack; a real code anywhere else (SEC1).
      // M02: 24 h, and refused up front in a sealed env with no Resend / no e-mail (nothing is written then).
      const toEmail = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const refused = await empCode.mayIssue(toEmail);
      if (refused) return problem(req, res, words.fromLibrary(refused));
      /**
       * ── ⭐⭐⭐ THE EMPLOYEE ID IS STORED, from 2026-09-15 ─────────────────────────────────────────────────────
       *
       * Athi: *"each employee must be having an employee id, which is his username what he types while creating
       * the id, username@entityid, now I am asking you to add .br and that information has to be stored in the
       * table as user id, which cannot be drifted."*
       *
       * ⚠️ UNTIL TODAY THIS INSERT WROTE NO `user_id` AT ALL, and the handle was composed at display time. That
       * made an employee unaddressable — nothing could look one up — and left `identities.user_id` holding only
       * entities. One column now carries all three kinds, each saying which it is by its suffix.
       *
       * ⚠️ IT CANNOT COLLIDE. `UNIQUE(actor_key, parent_entity_id)` already makes one key unique per business,
       * and the business half is itself unique, so the composed id is unique by construction. An ENTITY can
       * never collide with it either: `checkRoot` forbids "@" in a registered handle.
       *
       * ⚠️ AND IT IS BUILT BY lib/mintuserid, NEVER HERE. Two builders is two spellings of one identity.
       */
      const employee_id = entity_row
        ? mintuserid.employee(actor_key, entity_row).handle
        : null; /* no parent row readable → store nothing rather than store a guess */

      /**
       * ⚠️⚠️ THE LEVEL IS WRITTEN HERE, OR THE "VIEWER" IS AN EDITOR (FX-L2C, 2026-10-13). This INSERT validated
       * `access_level` (above) and then never stored it, so the column took b173's default — `editor` — and
       * lib/access.levelOf, which reads the column before the hat, let a "view-only" co-assist through the hat gate
       * on EVERY mutating route (leads, stage moves, follow-ups, chits/send …). The walk WX-L2C hid it by PATCHing the
       * level after the POST. Now: the body's level, else the old hat's meaning (lib/access.FROM_HAT), else editor —
       * the same answer PATCH /actors/:id writes. WX-P2P-18 found the same on the real stack and adds the reach (whole_entity) as chosen. Before b173 the column is absent: not SELECTed, not written (lib/schema).
       */
      const access_level = access.LEVELS.includes(req.body.access_level) ? req.body.access_level : access.FROM_HAT[list] || access.EDITOR;
      const hatToStore = await hatForNewActor(actor_role, access_level, list, entity_id, req.identity.identity_id);
      const _lvlCol = await schema.hasColumn('identities', 'access_level');
      const costsCol = access.seesCostsInsert(req.body, _lvlCol); /* RC-3: written only when asked */
      /* PEOPLE-EMAIL (SEC2): the Add form's e-mail is STORED (identities.email, $13) — before, it was used once to send the first
         code and dropped, so every later reset / reactivate (actorEmail) found nothing and a sealed host refused it. */
      await db(
        `INSERT INTO identities (
          identity_id, bridge_id, display_name, actor_key, user_id,
          actor_type, parent_entity_id, actor_role, phone,
          max_tasks, identity_type, status, break_status,
          hat, entity_kind, country, email${_lvlCol ? ', access_level, whole_entity' : ''}${costsCol.column}
        ) VALUES ($1,$2,$3,$4,$10,'human',$5,$6,$7,$8,'actor','active','active',$9,'actor',${shopCountrySql(5)},$11${_lvlCol ? ',$12,$13' : ''}${costsCol.placeholder})`,
        [
          identity_id,
          bridge_id,
          display_name,
          actor_key,
          entity_id,
          actor_role || null,
          phone,
          max_tasks,
          hatToStore,
          employee_id,
          toEmail || null
        ].concat(_lvlCol ? [access_level, req.body.whole_entity === true] : []).concat(costsCol.params)
      );

      /* SEC-106: the code is made AFTER the row, by the one issuer — a keyed hash is kept, the code itself only goes to the e-mail or the owner's screen */
      const { otp, expires } = await empCode.issue(db, identity_id, { entity_id, by: req.identity.identity_id, channel: empCode.channelOf(toEmail) });

      /* SEC2: a REAL code is never logged — only the local stack's fixed code, which is a known constant anyway */
      console.log(`Actor created: ${actor_key}@${entity_name}` + (devOtp.fixedOtp('entity') ? ` — OTP: ${otp}` : ''));

      /**
       * ⭐ A CO-ASSIST IS A SEAT, and seats are the most conventional thing a platform bills. b99 names
       * "extra co-assists" in its own header. Metered on CREATION; whether a seat is charged monthly or once
       * is a pricing question the ledger does not need to answer — it records that one was taken, and when.
       */
      try {
        require('../lib/meter').meter(entity_id, 'coassist.create', { detail: identity_id, rid: req.id }).catch(logger.orElse('actors: failed — carried on without it'));
      } catch (e) {
        logger.fellBack('actors: the helper failed — carried on without it', e);
      }

      res.json({
        message: 'Actor created successfully',
        actor: {
          identity_id,
          bridge_id,
          display_name,
          actor_key,
          actor_role: actor_role || null,
          login_format: `${actor_key}@${entity_name}`,
          parent_entity: entity_name
        },
        ...(await empCode.deliver({ to: toEmail, name: display_name, otp, show: true, expires })),
        ...(devOtp.mayExposeOtp() && { dev_otp: otp }),
        /* SEC2: the code reaches the person by e-mail, or the owner reads it off the screen (R112); this text names only the user id */
        login_instruction:
          `Ask ${display_name} to login with:\nUsername: ${actor_key}@${entity_name}` +
          (empCode.channelOf(toEmail) === 'email' ? '\nThe first code was sent to their e-mail.' : '\nThe first code is shown on your screen. Give it to them in person.')
      });
    } catch (err) {
      /**
       * ⚠️ A UNIQUE VIOLATION IS NOT A SERVER ERROR AND MUST NOT READ AS ONE. `23505` here means the key is
       * already held — most often by someone who was REMOVED, whose key stays reserved because their name is
       * stamped into every line event they recorded. Returning a 500 with "please try again" invited a retry
       * that could never succeed and gave no way to learn why.
       */
      if (emailTaken(err)) return problem(req, res, await emailRefusal(auth.entityOf(req), req.body.email));
      if (err && err.code === '23505') return problem(req, res, { status: 409, ...words.keyHeld() });
      console.error('Create actor error:', err.message);
      problem(req, res, failed(err, req, 'Create failed'));
    }
  }
);

/**
 * accessRowBefore(actor_id, entity_id) → the access fields a person held BEFORE a PATCH (hat · can_see_costs · break_status, and the level once b173 has run), or null — the audit trail's "what was it before". Moved out of PATCH /:id unchanged; a failed read is said in the log and never stops the change.
 */
async function accessRowBefore(actor_id, entity_id) {
  /**
   * ⭐⭐ READ THE BEFORE-ROW. IAM-SPEC §29 — until now nothing recorded that a hat changed, let alone what
   * it changed FROM. "Ravi is now view_only" does not answer the question actually asked when something
   * has gone wrong, which is what he was before and who moved him.
   *
   * ⚠️ ONE EXTRA READ ON A ROUTE THAT RUNS RARELY. Access changes are not a hot path — this is the
   * cheapest place in the product to buy provenance, and the only place it can be bought at all: after
   * the UPDATE the previous value is gone for good.
   */
  /**
   * ⚠️⚠️ access_level AND whole_entity WERE MISSING FROM THIS SELECT, so the trail recorded
   * `{"access_level":null} → {"access_level":"viewer"}` for a person who was a COMMENTER a moment earlier.
   * Confirmed live 2026-08-20.
   *
   * ⭐ "WHAT WAS IT BEFORE" IS THE ONLY QUESTION THIS TABLE EXISTS TO ANSWER. A trail that records the new
   * value correctly and the old one as null is not a partial record — it is a wrong one, and it reads as
   * "they had no access until someone granted it", which is a different event from a demotion.
   *
   * Third correction to this trail today, after the RLS predicate and the invented break_changed. Every
   * one was silent, because the writer swallows by design — which is exactly why each needed a live check
   * rather than a reading of the code.
   */
  let beforeRow = null;
  try {
    const _pre = await schema.hasColumn('identities', 'access_level');
    const _b = await db(
      `SELECT hat, can_see_costs, break_status${_pre ? ', access_level, whole_entity' : ''} FROM identities
        WHERE identity_id = $1 AND parent_entity_id = $2 AND identity_type = 'actor'`,
      [actor_id, entity_id]
    );
    beforeRow = _b.rows[0] || null;
  } catch (e) {
    logger.fellBack('actors PATCH /:id: the read failed — carried on without it', e); /* the audit trail must never be the reason a change fails */
  }
  return beforeRow;
}

// ── PATCH /api/actors/:id ────────────────────────────────────
// Edit a co-assist's owner-controlled profile fields (name / role / max_tasks / phone).
// Does NOT touch login key, type, status, or shift — those have dedicated routes. Entity-scoped.
// @does Name, role, phone, task cap or access level in -> we let the owner change that co-assist's profile, never their login key or status -> the updated co-assist (owner only).
router.patch(
  '/:id',
  auth,
  ownerWrite,
  taskCapGuard,
  emailWriteCap,
  [
    body('display_name').optional().custom(plainValue).withMessage(PLAIN).trim().isLength({ min: 2, max: 100 }),
    body('actor_role').optional({ nullable: true }).custom(plainValue).withMessage(PLAIN).trim().isLength({ max: 100 }),
    body('phone').optional({ nullable: true }).custom(plainValue).withMessage(PLAIN).trim().isLength({ max: 20 }),
    body('max_tasks').optional().isInt({ min: 1, max: 100 }),
    /* ⚠️ `hat` STAYS ACCEPTED until b173's column is retired — an older client may still send it, and
       refusing it would break a screen that has not been redeployed yet. lib/access.js maps it. */
    body('hat').optional().isIn(['view_only', 'act', 'audit', 'mis', 'manager']),
    body('access_level').optional().isIn(['viewer', 'commenter', 'editor']),
    body('whole_entity').optional().isBoolean(),
    body('can_see_costs').optional().isBoolean(),
    body('email').optional({ nullable: true, checkFalsy: true }).custom(plainValue).withMessage(PLAIN).trim().isEmail().withMessage('That e-mail does not look right').isLength({ max: 200 })
  ],
  validateAsProblem,
  ...checked('PATCH /:id'),
  async (req, res) => {
    try {
      /**
       * ⭐⭐ PROVISIONING AN IDENTITY IS THE ENTITY'S, NOT A CO-ASSIST'S. IAM-SPEC §29 left this unstated and
       * Athi asked me to decide, so: creating and modifying co-assists requires the ENTITY login.
       *
       * ⚠️ THIS IS NOT ROLE-AS-PERMISSION, which Athi ruled out. Access is binary — editable or read-only —
       * and that governs WORK. Who may mint an identity is a different axis: it is ownership of the namespace,
       * not a level in an org chart. The precedent is already in this file: "only the account owner can change
       * who sees costs and margin."
       *
       * ⚠️⚠️ AND IT CLOSES A REAL DEFECT. `entity_id` was req.identity.identity_id — for an ACTOR that is
       * their OWN id, so an act-hat co-assist (who passes the hat gate) creating a co-assist would parent it
       * to THEMSELVES: an actor whose parent is an actor. It would belong to no entity, never appear in the
       * co-assist list that queries parent_entity_id, and take its login handle from the actor's own row. On
       * PATCH the same bug was harmless BY ACCIDENT — the WHERE matched nothing and returned 404 — which is
       * exactly why it survived: it looked like a permission working.
       */
      /* SEC2: the refusal itself is `ownerWrite` on the route (lib/owner.js) — one gate for every people write. */

      const entity_id = auth.entityOf(req); // the entity that owns it — never the caller's own id
      const actor_id = req.params.id;
      /**
       * ⚠️ ONLY THE ENTITY LOGIN MAY GRANT MONEY ACCESS (b145).
       *
       * `entity_id` above is `req.identity.identity_id`, so an ACTOR calling this route would be scoping the
       * update to their own identity — which happens to be harmless for the other fields but would let a co-assist
       * hand themselves `can_see_costs` and read the buying price and the margin. A permission that can grant
       * itself is not a permission.
       *
       * ⚠️ AND THIS IS THE ONLY WAY IN. `can_see_costs` was shipped read-only by mistake: the column and the read
       * gate existed with nothing able to set them, so the permission was permanently false for everyone and the
       * feature only worked in its denying half.
       */
      if ('can_see_costs' in req.body && req.identity.identity_type === 'actor') {
        return problem(req, res, { status: 403, ...words.costsOwnerOnly() });
      }
      const beforeRow = await accessRowBefore(actor_id, entity_id); /* the before-row of the audit trail: see accessRowBefore */

      const sets = [],
        vals = [];
      let index = 1;
      if ('display_name' in req.body) {
        sets.push(`display_name = $${index++}`);
        vals.push(sanitise(req.body.display_name));
      }
      if ('actor_role' in req.body) {
        sets.push(`actor_role = $${index++}`);
        vals.push(sanitise(req.body.actor_role || '') || null);
      }
      if ('phone' in req.body) {
        sets.push(`phone = $${index++}`);
        vals.push((req.body.phone || '').trim() || null);
      }
      if ('max_tasks' in req.body) {
        sets.push(`max_tasks = $${index++}`);
        vals.push(parseInt(req.body.max_tasks, 10));
      }
      /* PEOPLE-EMAIL (SEC2): editable, so a person added without one can still get a reset code; empty clears it */
      if ('email' in req.body) {
        sets.push(`email = $${index++}`);
        vals.push(
          String(req.body.email || '')
            .trim()
            .toLowerCase() || null
        );
      }
      /**
       * ⚠️⚠️ THE `$` HERE IS LOAD-BEARING AND I DELETED IT ONCE. Commit 5196018 turned a working
       * `hat = $${n++}` into `hat = ${n++}` — a scripted edit collapsed the doubled dollar — and added the two
       * lines below already broken. The generated SQL became `SET hat = 5`: a bare integer where a placeholder
       * belongs, so EVERY co-assist access edit failed. It reads as a typo and behaves as an outage.
       *
       * `$${n++}` inside a template literal is ONE literal dollar plus the interpolation. Anything that
       * rewrites these lines must preserve both.
       */
      if ('hat' in req.body) {
        sets.push(`hat = $${index++}`);
        vals.push(req.body.hat);
      }
      /* ⚠️ b173 MAY NOT BE APPLIED YET. Writing to a column that does not exist is Postgres 42703 and fails the
         WHOLE PATCH, not just this field — so the level is not written until the migration lands, and `hat`
         (which the UI sends alongside for exactly this window) carries the change on its own. lib/schema.js. */
      const _lvlCols = await schema.hasColumn('identities', 'access_level');
      if (_lvlCols && 'access_level' in req.body) {
        sets.push(`access_level = $${index++}`);
        vals.push(req.body.access_level);
      }
      /* ⚠️ REACH IS THE ENTITY'S TO GRANT, LIKE MONEY. Guarded above with can_see_costs: an actor calling this
         route is refused outright, so a co-assist cannot widen their own reach. */
      if (_lvlCols && 'whole_entity' in req.body) {
        sets.push(`whole_entity = $${index++}`);
        vals.push(!!req.body.whole_entity);
      }
      /* b145 — the ONLY way this column is ever set. Guarded above: an actor calling this route is refused. */
      if ('can_see_costs' in req.body) {
        sets.push(`can_see_costs = $${index++}`);
        vals.push(!!req.body.can_see_costs);
      }
      if (!sets.length) return problem(req, res, { status: 400, ...words.nothingToUpdate() });
      vals.push(actor_id, entity_id);
      const r = await db(
        `UPDATE identities SET ${sets.join(', ')}
         WHERE identity_id = $${index++} AND parent_entity_id = $${index} AND identity_type = 'actor'
         RETURNING identity_id, display_name, actor_role, phone, email, max_tasks, hat, can_see_costs${_lvlCols ? ', access_level, whole_entity' : ''}`,
        vals
      );
      if (r.rows.length === 0) return problem(req, res, { status: 404, ...words.coAssistGone() });
      /* ⭐ The audit trail (b172). ONE EVENT PER ACCESS FIELD THAT MOVED — a PATCH setting both hat and
         can_see_costs is TWO access changes, and collapsing them loses which one a reason referred to.
         Swallows everything: recording a change must never be the reason a change fails. */
      /**
       * ⚠️⚠️ ENTITY-SCOPED, BECAUSE access_events IS WITH RLS. This passed the plain `db` helper, which never
       * sets app.current_entity — so every insert was refused by the policy, and because this writer swallows
       * all errors by design, it was refused SILENTLY. Confirmed live 2026-08-20: the PATCH returned 200 and
       * GET /actors/access-events returned []. Every access change since b172 went unrecorded.
       *
       * ⭐ AN EXTRA TRANSACTION IS THE RIGHT PRICE HERE. Round trips are the thing this app is slowest at, but
       * this runs only when someone's access actually changes — not on any read path — and an audit trail that
       * is cheap and empty is worth less than nothing, because it is believed.
       */
      /* ⚠️ the change stands either way; a lost audit row is SAID — in the answer and in the log (review 2026-09-25) */
      const audit = await withEntity(entity_id, (entityDb) =>
        accessEvents.recordChanges((sql, args) => entityDb.query(sql, args), {
          entity_id,
          subject_identity_id: actor_id,
          before: beforeRow,
          after: r.rows[0],
          changed_by: req.identity && req.identity.identity_id,
          reason: (req.body.reason || '').trim() || null, inTransaction: true
        })
      );
      if (audit && audit.failed) console.error('[actors] access change saved but', audit.failed, 'audit row(s) lost', { actor_id });

      const saved = r.rows[0];
      /* S34: the person is the columns the UPDATE above RETURNs, in that sequence (access_level and whole_entity only once b173 has run) */
      res.json({
        message: 'Co-assist updated',
        actor: {
          identity_id: saved.identity_id,
          display_name: saved.display_name,
          actor_role: saved.actor_role,
          phone: saved.phone,
          email: saved.email,
          max_tasks: saved.max_tasks,
          hat: saved.hat,
          can_see_costs: saved.can_see_costs,
          access_level: saved.access_level,
          whole_entity: saved.whole_entity
        },
        audit: { recorded: (audit && audit.written) || 0, failed: (audit && audit.failed) || 0 }
      });
    } catch (err) {
      if (emailTaken(err)) return problem(req, res, await emailRefusal(auth.entityOf(req), req.body.email));
      console.error('Update actor error:', err.message);
      problem(req, res, failed(err, req, 'Update failed'));
    }
  }
);

// ── GET /api/actors/check-login — MOVED to routes/signin.js (checkLogin), answering exactly as before (M06) ─────────
// ⚠️ NOT 410 YET: app.html#/login reads it before every key@Display Name sign-in, and app.html is untouched until PR 14.
// @does A typed co-assist login in, no sign-in needed -> we look nothing up, so nobody can learn who exists -> the same fixed answer for everyone (valid, no PIN known).
router.get('/check-login', ...checked('GET /check-login'), signin.handlers.checkLogin);

// ── POST /api/actors/set-pin — ALIAS (M06): the SAME handler as POST /api/signin/pin ───────────────────────────────
// @does A new 4-digit PIN and its repeat in -> we save the PIN for the signed-in co-assist, the same as the common sign-in PIN door (old address) -> a confirmation.
router.post('/set-pin', auth, ...checked('POST /set-pin'), signin.pinChecks, validate, signin.handlers.pin);

// ── PUT /api/actors/change-pin ──────────────────────────────
// Actor changes own PIN from profile page
// @does Current PIN, new PIN and its repeat in -> we check the current one and save the new PIN for the signed-in co-assist -> a confirmation.
router.put(
  '/change-pin',
  auth,
  [
    body('current_pin').isLength({ min: 4, max: 4 }).isNumeric(),
    body('new_pin').isLength({ min: 4, max: 4 }).isNumeric().bail().custom(identityAuth.notWeakPin),
    body('confirm_pin').custom((val, { req }) => {
      if (val !== req.body.new_pin) throw new Error('New PINs do not match');
      return true;
    })
  ],
  validateAsProblem,
  ...checked('PUT /change-pin'),
  async (req, res) => {
    try {
      const identity_id = req.identity.identity_id;
      if (req.identity.identity_type !== 'actor') {
        return problem(req, res, { status: 400, ...words.onlyActorsChangePin() });
      }
      const actor = await db(await tolerateSecret(`SELECT s.pin_hash AS pin_hash, pin_attempts, pin_locked_at FROM identities LEFT JOIN ops.identity_secret s ON s.for_identity = identities.identity_id WHERE identity_id = $1`), [identity_id]);
      if (actor.rows.length === 0) {
        return problem(req, res, { status: 404, ...words.actorGone() });
      }
      const a = actor.rows[0];
      if (!a.pin_hash) {
        return problem(req, res, { status: 400, ...words.noPinSet() });
      }
      // PPL-30: the sign-in door's own check (ONE PIN engine) — a locked person is turned away, a wrong PIN is counted and locks at MAX_PIN_ATTEMPTS (ASVS V2.2.1)
      const check = await identityAuth.verifyCredential(db, { ...a, identity_id, identity_type: 'actor' }, { pin: req.body.current_pin });
      if (!check.ok) {
        return problem(req, res, { status: 400, ...(check.reason === 'PIN_LOCKED' ? words.pinLocked() : words.pinIncorrect()) });
      }
      const new_pin_hash = await identityAuth.hashPin(req.body.new_pin);
      await db(
        `UPDATE identities
         SET pin_hash = $1, pin_set_at = NOW(), pin_attempts = 0
         WHERE identity_id = $2`,
        [new_pin_hash, identity_id]
      );
      res.json({ message: 'PIN changed successfully' });
    } catch (err) {
      problem(req, res, failed(err, req, 'Change PIN failed'));
    }
  }
);

/**
 * codeRefusal(actor) → a refusal to send with problem(), or null — PP-03b: no sign-in code for a person who cannot sign in.
 * Sign-in already turns a switched-off or removed person away (routes/signin.js); the two code doors (DELETE /:id/pin,
 * POST /:id/otp) say so first, in words, before anything is written. "Off" is lib/people.stateOf, the reader the list greys by.
 */
function codeRefusal(actor) {
  if (actor.break_status === 'removed') return { status: 404, ...words.notInYourShop() };
  if (people.stateOf(actor.break_status) === 'off') return { status: 400, ...words.switchedOff(actor.display_name) };
  return null;
}

/**
 * PPL-40 · A RESET IS A SIGN-OUT. A person whose code or PIN is reset may have lost the phone or the secret — the reset is the owner's answer —
 * so every phone and browser session they opened is unlisted in the same act (lib/person-session closeBy, the one writer switch-off already uses),
 * and what a request in between cached is forgotten. Their next entry is the new code. Counter keys stay: a key is the shop's, not the person's secret.
 * The answer body is unchanged (no new key). Runs only after the reset was allowed (mayIssue), before the new code is written.
 */
async function endSessionsOnReset(entity_id, actor_id) {
  const ended = await personSession.closeBy((fn) => withEntity(entity_id, fn), entity_id, actor_id);
  ended.jtis.forEach(personSession.forget);
  return ended.ended;
}

// ── DELETE /api/actors/:id/pin ──────────────────────────────
// Admin clears actor PIN — forces new PIN setup on next OTP login
// @does Which co-assist in -> we let the owner wipe that person's PIN so they must set a new one at their next code sign-in -> a confirmation (owner only).
router.delete('/:id/pin', auth, ownerWrite, ...checked('DELETE /:id/pin'), async (req, res) => {
  try {
    const entity_id = req.identity.identity_id;
    const actor_id = req.params.id;
    // Verify actor belongs to this entity
    const actor = await db(
      `SELECT identity_id, display_name, actor_key, break_status FROM identities
         WHERE identity_id = $1 AND parent_entity_id = $2
         AND identity_type = 'actor'`,
      [actor_id, entity_id]
    );
    if (actor.rows.length === 0) {
      return problem(req, res, { status: 404, ...words.actorGone() });
    }
    const noCode = codeRefusal(actor.rows[0]);
    if (noCode) return problem(req, res, noCode);
    // Clear the PIN AND issue a fresh OTP. The actor's original OTP was consumed at first login, so without
    // a new one they'd have no way back in. One admin action = full re-onboard: new OTP -> they set a new PIN.
    // ⭐ [capability: sign-in] fixedOtp('entity') — see lib/identity-auth.js.
    const toEmail = await actorEmail(actor_id);
    const refused = await empCode.mayIssue(toEmail, { entity_id, identity_id: actor_id });
    if (refused) return problem(req, res, words.fromLibrary(refused));
    await endSessionsOnReset(entity_id, actor_id); // PPL-40
    const { otp, expires } = await empCode.issue(db, actor_id, {
      entity_id,
      by: req.identity.identity_id,
      channel: empCode.channelOf(toEmail),
      also: 'pin_hash = NULL, pin_set_at = NULL, pin_attempts = 0, pin_locked_at = NULL'
    });
    res.json({
      message: 'PIN reset — share the new one-time code; they set a new PIN on next login',
      actor_name: actor.rows[0].display_name,
      ...(await empCode.deliver({ to: toEmail, name: actor.rows[0].display_name, otp, show: true, expires })),
      ...(devOtp.mayExposeOtp() && { dev_otp: otp }),
      login_format: await loginIdFor(actor.rows[0].actor_key, req)
    });
  } catch (err) {
    problem(req, res, failed(err, req, 'Clear PIN failed'));
  }
});

// ── POST /api/actors/login — ALIAS (M06): the SAME handler as POST /api/signin/verify, on its actor-login door ──────
// key@Display Name or key@user-id · OTP the first time, PIN after. The lookup, the words and the token are unchanged;
// the PIN check is lib/identity-auth.js verifyCredential() — this file's own hash-compare + lock copy is gone (one PIN engine).
// @does Co-assist key and PIN or first code in -> we sign them in exactly as the common sign-in does (an old address kept alive) -> a session token or a refusal.
router.post('/login', signin.door('actor-login'), declaresStatuses(VERIFY_REFUSALS), ...checked('POST /login'), signin.verifyChecks, validate, signin.handlers.verify);

/* ACC-237: the level and the reach for the list's SELECT, so the owner sees a viewer / commenter login is read-only. Read off the row's JSON: a database before b173 (no such column)
   answers null here instead of failing, with NO probe round trip (lib/schema hasColumn would be a 3rd statement on a cold process; the otp_code_hash read in the list is the same pattern) */
const LEVEL_COLUMNS = " access_level, whole_entity,";

/** how many co-assists of the shop sit in each break_status (active, short_break, leave, …): the summary band of GET /api/actors */
async function breakStatusCounts(entityId, queryInShop = db) {
  const counts = await queryInShop(
    `SELECT break_status, COUNT(*) as count
       FROM identities
      WHERE parent_entity_id = $1 AND identity_type = 'actor'
      GROUP BY break_status`,
    [entityId]
  );
  const byStatus = {};
  counts.rows.forEach((item) => { byStatus[item.break_status] = parseInt(item.count); });
  return byStatus;
}

/* GET /: the people, the break counts and the open load, read in ONE shop binding (ACC-382). */
async function readActorList(req, entity_id, status, actor_type) {
  let where = `parent_entity_id = $1 AND identity_type = 'actor'`;
  const params = [entity_id];
  let p = 1;
  where += STATUS_FILTER.get(status) || ''; // the ?status= filter: none for 'all' or an unknown word

  // Filter by type
  if (actor_type) {
    p++;
    where += ` AND actor_type = $${p}`;
    params.push(actor_type);
  }

  /* ACC-382 (walk W21): the open-load column reads chit_status, a tenant table: it must run INSIDE the shop's binding or RLS hides every row and each person reads "holds 0". One binding for the whole answer: the people, the counts and the load all read the same rows the practice list's holder column reads. */
  const { result, summary, assignFacts } = await withEntity(entity_id, async (shop) => {
  const queryInShop = (sql, args) => shop.query(sql, args);
  const result = await queryInShop(
    await tolerateSecret(`SELECT
         identity_id, bridge_id, display_name,
         actor_key, actor_role, actor_type, hat, can_see_costs,${LEVEL_COLUMNS}
         break_status, break_type, break_started_at,
         return_date, max_tasks, current_task_count,
         phone, created_at, last_active_at,
         delegate_actor_id, last_assigned_at,
         /* SEC2: NEVER the code. Any signed-in colleague reads this list, and it carried every pending first code
            (otp_code). The screen only needs to know which of three states the sign-in is in. */
         CASE WHEN s.has_pin THEN 'set'
              WHEN s.has_code AND (otp_expires_at IS NULL OR otp_expires_at > NOW()) THEN 'pending'
              ELSE 'none' END AS pin_state,
         ${assignPeople.LOAD_COLUMN},
         site, last_seen, connector_type, connector_config   /* a connector actor: where it runs, when it last checked in, what it is */
       FROM identities LEFT JOIN ops.identity_secret s ON s.for_identity = identities.identity_id
       WHERE ${where}
       ORDER BY
         CASE break_status
           WHEN 'active' THEN 1
           WHEN 'short_break' THEN 2
           WHEN 'leave' THEN 3
           WHEN 'deactivated' THEN 4
           WHEN 'removed' THEN 5
         END,
         display_name ASC`),
    params
  );

  const summary = await breakStatusCounts(entity_id, queryInShop);
  const assignFacts = await assignPeople.factsOf(queryInShop, entity_id, result.rows, req.query.for); /* I4/I9: open_load per person + the ONE suggested */
  return { result, summary, assignFacts };
  });
return { result, summary, assignFacts };
}
/* GET /: the page answer; a colleague's phone and a connector's config are masked unless owner or manager (S11). */
async function actorListAnswer(req, result, summary, assignFacts, pg) {
  /* S11: a colleague's phone and a connector's config are for the owner and a manager; anyone else sees only their own row's phone */
  const ownerOrManager = require('../lib/owner').isOwner(req) || require('../lib/owner').isManager(req);
  const maskedFor = (row) => (ownerOrManager || (req.identity && row.identity_id === req.identity.identity_id) ? row : Object.assign({}, row, { phone: null, connector_config: null }));
  const answer = PL.pageOut('actors', result.rows.map((row) => assignPeople.withFacts(contract.listedActor(maskedFor(row)), assignFacts, req.identity && req.identity.identity_id)), pg);
  /* S34: the pager's keys named (capped and cap_note only when it cut the list); each person stays the row the statement above selects, since connector_config is the connector's own object */
  return ({
    actors: answer.actors,
    total: answer.total,
    page: answer.page,
    limit: answer.limit,
    capped: answer.capped,
    cap_note: answer.cap_note, suggested: assignFacts.suggested, ...(await require('../lib/assign-register').verdictFor(req)), /* A2: may_assign + may_take: the page shows the Assign bar on this verdict, never on a token read */
    summary: {
      active: summary.active || 0,
      on_break: (summary.short_break || 0) + (summary.leave || 0),
      deactivated: summary.deactivated || 0,
      removed: summary.removed || 0,
      total: result.rows.length
    }
  });
}
// ── GET /api/actors ──────────────────────────────────────────
// List all actors under entity — with filters
// @does Optional status, type and page in -> we list your co-assists with their role, load and access level, for you or a colleague -> a page of co-assists.
router.get('/', auth, ...checked('GET /'), async (req, res) => {
  try {
    // Actors can also call this to see colleagues — use parent entity id
    const entity_id = auth.entityOf(req);
    const status = req.query.status || 'active';
    const actor_type = req.query.type || null;
    const pg = PL.pageArgs(req.query, PAGE_DEFAULT, PAGE_MAX);

    const { result, summary, assignFacts } = await readActorList(req, entity_id, status, actor_type);
    res.json(await actorListAnswer(req, result, summary, assignFacts, pg));
  } catch (err) {
    console.error('List actors error:', err.message);
    problem(req, res, failed(err, req, 'Failed to list actors'));
  }
});

// ── POST /api/actors/:id/otp ─────────────────────────────────
// Regenerate OTP for actor — admin only
// @does Which co-assist in -> we let the owner issue a fresh one-time sign-in code for that person -> the new code details (owner only).
router.post('/:id/otp', auth, ownerWrite, ...checked('POST /:id/otp'), async (req, res) => {
  try {
    const entity_id = req.identity.identity_id;
    const actor_id = req.params.id;

    // Verify actor belongs to this entity
    const actor = await db(
      `SELECT identity_id, display_name, actor_key, break_status
         FROM identities
         WHERE identity_id = $1
         AND parent_entity_id = $2
         AND identity_type = 'actor'`,
      [actor_id, entity_id]
    );

    if (actor.rows.length === 0) {
      return problem(req, res, { status: 404, ...words.actorGoneInWords() });
    }
    const noCode = codeRefusal(actor.rows[0]);
    if (noCode) return problem(req, res, noCode);

    // ⭐ [capability: sign-in] fixedOtp('entity') — see lib/identity-auth.js.
    const toEmail = await actorEmail(actor_id);
    const refused = await empCode.mayIssue(toEmail, { entity_id, identity_id: actor_id });
    if (refused) return problem(req, res, words.fromLibrary(refused));
    await endSessionsOnReset(entity_id, actor_id); // PPL-40
    const { otp, expires } = await empCode.issue(db, actor_id, { entity_id, by: req.identity.identity_id, channel: empCode.channelOf(toEmail) });

    res.json({
      message: 'OTP reset successfully',
      actor_name: actor.rows[0].display_name,
      ...(await empCode.deliver({ to: toEmail, name: actor.rows[0].display_name, otp, show: true, expires })),
      ...(devOtp.mayExposeOtp() && { dev_otp: otp }),
      login_format: await loginIdFor(actor.rows[0].actor_key, req)
    });
  } catch (err) {
    problem(req, res, failed(err, req, 'OTP reset failed'));
  }
});

/**
 * recordBreak(entity_id, subject, before, after, by, reason) → { recorded, failed } — PEOPLE-SRV1 (compliance, 2026-10-14):
 * THE OWNER'S ACTS ON A PERSON'S ACCESS GO ON THE IAM TRAIL. lib/access-events (b172, IAM-SPEC §29) already names
 * break_status → break_changed and PATCH /:id records it, but switch off · remove · back on (PUT /:id/status) and away · back
 * (PUT /break — now the owner's act too, G6) wrote no event: the trail missed exactly the acts a reviewer asks about.
 * One helper, both routes. It runs AFTER the action's COMMIT, in its own withEntity (access_events is under RLS, like the
 * PATCH's): a refused INSERT inside the action's transaction would abort the action, and the trail must never fail the act.
 * A lost row is SAID — access-events logs it, this warns, and the answer carries `audit` (as the PATCH's does).
 */
async function recordBreak(entity_id, subject, before, after, by, reason) {
  if (before === after) return { recorded: 0, failed: 0 };
  const out = await withEntity(entity_id, (edb) =>
    accessEvents.recordChanges((sql, args) => edb.query(sql, args), {
      entity_id,
      subject_identity_id: subject,
      before: { break_status: before || null },
      after: { break_status: after },
      changed_by: by,
      reason, inTransaction: true
    })
  );
  if (out.failed) logger.warn("actors: the person's state changed but the access event was not written — the trail has a gap", { subject, after, reason });
  return { recorded: out.written, failed: out.failed };
}

/**
 * clearDisputeHandlerIn(client, entity_id, actor_id) → 1 when this (gone) person was the shop's dispute handler and is now cleared, else 0 (the web reads it as > 0).
 * PPL-45: the handler is identities.dispute_handler_actor_id of the shop's own row (chit_disputes has no such column). It runs inside the removal's
 * transaction (the caller's withEntity client), so a failure rolls the removal back with a 500 instead of leaving a gone person as handler.
 */
async function clearDisputeHandlerIn(client, entity_id, actor_id) {
  const cleared = await client.query(`UPDATE identities SET dispute_handler_actor_id = NULL WHERE identity_id = $1 AND dispute_handler_actor_id = $2`, [entity_id, actor_id]);
  return cleared.rowCount || 0;
}

// ── PUT /api/actors/:id/status ───────────────────────────────
// Deactivate or remove actor — admin only
// @does Deactivate, remove or reactivate plus what to do with their tasks in -> we let the owner change that person's standing and hand their work on -> the updated status (owner only).
router.put(
  '/:id/status',
  auth,
  ownerWrite,
  [
    body('action').isIn(['deactivate', 'remove', 'reactivate']).withMessage('Action must be deactivate remove or reactivate'),
    body('task_action').optional().isIn(['pool', 'actor']).withMessage('task_action must be pool or actor'),
    body('target_actor_id').optional().isUUID(),
    body('return_date').optional().isDate(),
    body('confirm').optional().equals('REMOVE')
  ],
  validateAsProblem,
  ...checked('PUT /:id/status'),
  async (req, res) => {
    try {
      const entity_id = req.identity.identity_id;
      const actor_id = req.params.id;
      const { action, task_action, target_actor_id, return_date, confirm } = req.body;

      // Verify actor belongs to entity
      const actor = await db(
        `SELECT identity_id, display_name, actor_key,
                break_status, current_task_count, delegate_actor_id
         FROM identities
         WHERE identity_id = $1
         AND parent_entity_id = $2
         AND identity_type = 'actor'`,
        [actor_id, entity_id]
      );

      if (actor.rows.length === 0) {
        return problem(req, res, { status: 404, ...words.notFound() });
      }

      const a = actor.rows[0];
      /* "holds any open work" — a task, a job chit (client) — never the task count: a seat with only clients has count 0 and its clients would be orphaned (DECISIONS-SLICE1 (d) follow-up) */
      const held = await withEntity(entity_id, (conn) => openHeld(conn, entity_id, actor_id));

      // Remove requires REMOVE confirmation (words.confirmRemove: the screen asks "Remove?" on its code, never on the words)
      if (action === 'remove' && confirm !== 'REMOVE') {
        return problem(req, res, { status: 400, ...words.confirmRemove(held.total) });
      }

      // If tasks exist — require routing decision
      if (held.total > 0 && !task_action) {
        return problem(req, res, { status: 400, ...words.tasksToRoute(held.total) });
      }

      // Reactivate is a single write (no task routing) — handle and return.
      if (action === 'reactivate') {
        // ⭐ [capability: sign-in] fixedOtp('entity') — see lib/identity-auth.js.
        const toEmail = await actorEmail(actor_id);
        const refused = await empCode.mayIssue(toEmail, { entity_id, identity_id: actor_id });
        if (refused) return problem(req, res, words.fromLibrary(refused));
        const { otp, expires } = await empCode.issue(db, actor_id, {
          entity_id,
          by: req.identity.identity_id,
          channel: empCode.channelOf(toEmail),
          also: "break_status = 'active', deactivated_at = NULL, return_date = NULL"
        });
        const nestedAudit = await recordBreak(entity_id, actor_id, a.break_status, 'active', req.identity.identity_id, 'reactivate');
        return res.json({
          message: 'Actor reactivated',
          audit: nestedAudit,
          ...(await empCode.deliver({ to: toEmail, name: a.display_name, otp, expires })), // R112: reactivate never shows a code (it mails, or says to use Reset code)
          ...(devOtp.mayExposeOtp() && { dev_otp: otp }),
          login_format: await loginIdFor(a.actor_key, req)
        });
      }

      // Validate the target actor up-front (read) so the transaction below holds only writes.
      let targetActor = null;
      if (task_action === 'actor' && (held.total > 0 || target_actor_id)) {
        const routeTarget = await routeTargetOf(entity_id, target_actor_id, actor_id, held); /* L13 (20 Nov): never hand a leaver's work to the leaver */
        if (routeTarget.refusal) return problem(req, res, { status: 400, ...routeTarget.refusal });
        targetActor = routeTarget.actor;
      }

      // Atomic: route this actor's active tasks AND apply the status change together.
      let tasks_routed = 0,
        followups_routed = 0,
        covers_removed = 0,
        was_default_assignee = false,
        disputes_cleared = 0;
      let signed_out = { sessions: 0, keys_closed: 0, keys_revoked: 0 },
        endedJtis = [],
        endedKeys = [];
      // B1 RLS: all task-routing chit_status updates are this entity's own rows -> withEntity(me).
      await withEntity(entity_id, async (client) => {
        if (held.total > 0 && task_action) {
          /* W1-RAIL: the one assignment writer (lib/assign-chit) — their open work → the pool or the colleague */
          if (task_action === 'pool') {
            tasks_routed = await rerouteOpenTasks(client, entity_id, actor_id, null);
          } else if (task_action === 'actor' && targetActor) {
            tasks_routed = await rerouteOpenTasks(client, entity_id, actor_id, targetActor);
            await taskCount(client, target_actor_id, { add: held.tasks }); /* the colleague's COUNT grows by the tasks that moved; job chits move with them but are never counted, (d) */
          }
          await taskCount(client, actor_id, 'clear');
        }
        followups_routed = await rerouteLeaverFollowups(client, entity_id, actor_id, action, targetActor);
        const clearHash = await empCode.clearSql(); // SEC-106: a held code's hash goes with the code
        if (action === 'deactivate') {
          await client.query(
            `UPDATE identities
             SET break_status = 'deactivated', deactivated_at = NOW(), deactivated_by = $1,
                 return_date = $2, otp_code = NULL${frag(clearHash)}, delegate_actor_id = NULL
             WHERE identity_id = $3`,
            [req.identity.identity_id, return_date || null, actor_id]
          );
        } else if (action === 'remove') {
          await client.query(
            `UPDATE identities
             SET break_status = 'removed', removed_at = NOW(), removed_by = $1,
                 otp_code = NULL${frag(clearHash)}, otp_expires_at = NULL, delegate_actor_id = NULL
             WHERE identity_id = $2`,
            [req.identity.identity_id, actor_id]
          );
        }
        // Cover cleanup: a deactivated/removed actor can no longer be anyone's leave-cover — clear inbound
        // pointers too (its own cover pointer was cleared above). Leaves no dangling cover to a gone actor.
        const _cc = await client.query(`UPDATE identities SET delegate_actor_id = NULL WHERE delegate_actor_id = $1 AND parent_entity_id = $2`, [actor_id, entity_id]);
        covers_removed = _cc.rowCount || 0;
        disputes_cleared = await clearDisputeHandlerIn(client, entity_id, actor_id);
        // Default auto-assign assignee: if it points to this actor, clear it (would otherwise route to a gone actor).
        const _da = await client.query(
          `UPDATE entity_actor_settings SET default_assignee_actor_id = NULL WHERE entity_id = $1 AND default_assignee_actor_id = $2`,
          [entity_id, actor_id]
        );
        was_default_assignee = (_da.rowCount || 0) > 0;
        /* PEOPLE-SRV1 (G4): SWITCHED OFF OR REMOVED = SIGNED OUT, in this same transaction. Every phone/browser session they
           opened is unlisted (lib/person-session closeBy) and every key they opened ends (routes/keys endKeysBy: a counter key is
           closed as Release closes it, any other key is revoked). Before, the listings stayed: switching them back on revived
           every old phone, and a counter they opened kept billing — its key is the shop's, so auth's actor check never saw it. */
        const ss = await personSession.closeBy((fn) => fn(client), entity_id, actor_id);
        const kk = await keysRoute.endKeysBy(client, entity_id, actor_id);
        signed_out = { sessions: ss.ended, keys_closed: kk.closed, keys_revoked: kk.revoked };
        endedJtis = ss.jtis;
        endedKeys = kk.jtis;
      });
      /* after COMMIT: a request in between may have re-cached the old "listed" answer */
      endedJtis.forEach(personSession.forget);
      endedKeys.forEach(auth.forgetKey);

      /* PEOPLE-SRV1 (compliance): switched off / removed goes on the IAM trail — by whom, from what state */
      const audit = await recordBreak(entity_id, actor_id, a.break_status, action === 'remove' ? 'removed' : 'deactivated', req.identity.identity_id, action);

      res.json({
        message: `Actor ${action}d successfully`,
        actor_name: a.display_name,
        action,
        audit,
        tasks_routed,
        followups_routed,
        task_action: task_action || null,
        return_date: return_date || null,
        covers_removed,
        was_default_assignee,
        disputes_cleared,
        signed_out,
        had_cover: !!a.delegate_actor_id
      });
    } catch (err) {
      console.error('Actor status error:', err.message);
      problem(req, res, failed(err, req, 'Status change failed'));
    }
  }
);

/**
 * breakSubject(req) — PEOPLE-SRV1 (G6): WHOSE break this is. A person says their own (no actor_id, or their own id); the OWNER
 * marks someone away or back by naming them (`actor_id`) — owner only (ownerWrite, before this runs), one of the shop's own
 * people, not switched off or removed. → { id, name|null, other, before } or { status, code, detail, legacy } to refuse with (the words of
 * lib/actors-contract.js, a code on every refusal; sent by problem()). ONE read serves both paths (compliance): `before` is the state the access event says the person was in — a person's
 * own break reads their row too (+1 trip, counted by hand) rather than writing "was null" on the trail.
 */
async function breakSubject(req) {
  const asked = req.body.actor_id,
    isOwnBreak = !asked || asked === req.identity.identity_id;
  if (isOwnBreak && req.identity.identity_type !== 'actor') return { status: 400, ...words.nameThePerson() };
  const r = await db(
    `SELECT identity_id, display_name, break_status FROM identities
      WHERE identity_id = $1 AND parent_entity_id = $2 AND identity_type = 'actor'`,
    [isOwnBreak ? req.identity.identity_id : asked, auth.entityOf(req)]
  );
  const t = r.rows[0];
  if (!t || t.break_status === 'removed') return { status: 404, ...words.notInYourShop() };
  if (!isOwnBreak && t.break_status === 'deactivated') return { status: 400, ...words.switchedOff(t.display_name) };
  return { id: t.identity_id, name: isOwnBreak ? null : t.display_name, other: !isOwnBreak, before: t.break_status };
}
/* the owner gate only when somebody ELSE is named — a person's own break stays theirs (hat-gate lets it through) */
const ownerWhenOther = (req, res, next) =>
  req.body && req.body.actor_id && req.body.actor_id !== req.identity.identity_id ? ownerWrite(req, res, next) : next();

/**
 * coverConflict(actor_id, who, youre) → the words of a 400 when going off would leave someone uncovered (they cover somebody who is away, or their
 * own leave-cover is away), else null. PEOPLE-SRV1: split out of PUT /break so the handler does not grow.
 */
async function coverConflict(actor_id, subject, youre) {
  const refusal = (message) => words.coverConflict(message);
  const deps = (await db(`SELECT display_name FROM identities WHERE delegate_actor_id = $1 AND break_status IN ('short_break','leave')`, [actor_id])).rows;
  if (deps.length)
    return refusal(
      `${youre} covering ${deps.map((item) => item.display_name).join(', ')} subject ${deps.length > 1 ? 'are' : 'is'} away — ${subject.other ? 'they' : 'you'} can't go off until they're back.`
    );
  const covered = (await boundRead(db, actor_id, `SELECT delegate_actor_id FROM identities WHERE identity_id = $1`, [actor_id])).rows[0];
  if (!covered || !covered.delegate_actor_id) return null;
  const cover = (await boundRead(db, covered.delegate_actor_id, `SELECT display_name, break_status FROM identities WHERE identity_id = $1`, [covered.delegate_actor_id])).rows[0];
  return cover && cover.break_status !== 'active'
    ? refusal(`${subject.other ? subject.name + "'s" : 'Your'} leave-cover ${cover.display_name} is also away — both can't be off at once.`)
    : null;
}
// ── PUT /api/actors/break ────────────────────────────────────
// Actor goes on break — short or leave. PEOPLE-SRV1 (G6): the owner may name the person (actor_id).
// @does Short break, leave or end of break, and what to do with open tasks in -> we set the status, holding or passing the work on -> the new status (the owner may name the person).
router.put(
  '/break',
  auth,
  [
    body('break_type').isIn(['short_break', 'leave', 'end_break']).withMessage('break_type must be short_break leave or end_break'),
    body('task_action').optional().isIn(['hold', 'pool', 'actor']),
    body('target_actor_id').optional().isUUID(),
    body('actor_id').optional().isUUID()
  ],
  validateAsProblem,
  ...checked('PUT /break'),
  ownerWhenOther,
  async (req, res) => {
    try {
      const entity_id = auth.entityOf(req); // B1 RLS context
      const { break_type, task_action, target_actor_id } = req.body;
      const who = await breakSubject(req);
      if (who.status) return problem(req, res, who);
      const actor_id = who.id;
      const you = who.other ? who.name : 'You',
        youre = who.other ? who.name + ' is' : "You're";
      /* compliance: every break goes on the IAM trail — whose act (the owner's or the person's own), from what state */
      const trail = (after) => recordBreak(entity_id, actor_id, who.before, after, req.identity.identity_id, (who.other ? 'owner: ' : 'own: ') + break_type);

      // Buddy-cover concurrency: don't leave anyone uncovered when going off (both directions; skip on end_break).
      const conflict = break_type !== 'end_break' && (await coverConflict(actor_id, who, youre));
      if (conflict) return problem(req, res, { status: 400, ...conflict });

      if (break_type === 'end_break') {
        // Return from any break
        await db(
          `UPDATE identities
           SET break_status = 'active',
               break_type = NULL,
               break_started_at = NULL
           WHERE identity_id = $1`,
          [actor_id]
        );
        return res.json({
          message: who.other ? who.name + ' is back' : 'Break ended — you are now active',
          actor_id,
          state: 'on',
          audit: await trail('active')
        });
      }

      if (break_type === 'short_break') {
        // Tasks HELD — no routing needed
        await db(
          `UPDATE identities
           SET break_status = 'short_break',
               break_type = 'short_break',
               break_started_at = NOW()
           WHERE identity_id = $1`,
          [actor_id]
        );
        return res.json({
          message: who.other ? who.name + ' is on a short break — their tasks are held' : 'Short break started — your tasks are held',
          actor_id,
          state: 'away',
          break_type: 'short_break',
          tasks: 'held — nobody else can pull them',
          audit: await trail('short_break')
        });
      }

      if (break_type === 'leave') {
        // Tasks must be routed before leave confirmed — active tasks only
        const held = await withEntity(entity_id, (conn) => openHeld(conn, entity_id, actor_id));
        const count = held.total;

        if (count > 0 && !task_action) {
          return problem(req, res, { status: 400, ...words.routeTasksFirst(you, who.other ? 'has' : 'have', count) });
        }

        // Validate the target up-front (read) so the transaction holds only writes.
        let targetActor = null;
        if (count > 0 && task_action === 'actor') {
          /* PEOPLE-SRV1: the stand-in must be one of THIS shop's people (this read had no shop filter — any shop's person could be handed the tasks), and not the one going */
          const routeTarget = await routeTargetOf(entity_id, target_actor_id, actor_id, held);
          if (routeTarget.refusal) return problem(req, res, { status: 400, ...routeTarget.refusal });
          targetActor = routeTarget.actor;
        }

        // Atomic: route tasks + reset count + set leave together.
        // B1 RLS: the chit_status routing updates are this entity's own rows -> withEntity(me).
        await withEntity(entity_id, async (client) => {
          if (count > 0) {
            /* W1-RAIL: the one assignment writer (lib/assign-chit); the colleague's count follows the work, as on deactivate */
            if (task_action === 'pool') {
              await rerouteOpenTasks(client, entity_id, actor_id, null);
            } else if (task_action === 'actor' && targetActor) {
              await rerouteOpenTasks(client, entity_id, actor_id, targetActor);
              await taskCount(client, targetActor.identity_id, { add: held.tasks }); /* only the tasks are counted, (d) */
            }
            await taskCount(client, actor_id, 'clear');
          }
          await client.query(
            `UPDATE identities
             SET break_status = 'leave', break_type = 'leave', break_started_at = NOW()
             WHERE identity_id = $1`,
            [actor_id]
          );
        });

        return res.json({
          message: who.other ? who.name + ' is on leave — tasks routed' : 'Leave started — tasks routed',
          actor_id,
          state: 'away',
          break_type: 'leave',
          task_action: task_action || null,
          tasks_routed: count,
          audit: await trail('leave')
        });
      }
    } catch (err) {
      console.error('Break error:', err.message);
      problem(req, res, failed(err, req, 'Break failed'));
    }
  }
);


// ── PUT /api/actors/assign/:chit_id ─────────────────────────
// Pull push or return a chit assignment
// @does A chit and pull, push or return in -> we move the assignment: take it, hand it to a named co-assist, or give it back to the pool -> the new assignment.
router.put(
  '/assign/:chit_id',
  auth,
  [body('action').isIn(['pull', 'push', 'return']).withMessage('Action must be pull push or return'), body('target_actor_id').optional().isUUID(), body('note').optional().isString().isLength({ min: 1, max: 200 })],
  validateAsProblem,
  ...checked('PUT /assign/:chit_id'),
  async (req, res) => {
    try {
      const chit_id = req.params.chit_id;
      // entity_id   = participant entity context (parent for actors, self for entities)
      // action_by_* = whoever is performing — entity admin or actor, never remapped
      const entity_id = auth.entityOf(req);
      const action_by_id = req.identity.identity_id;
      const action_by_name = req.identity.display_name;
      const { action, target_actor_id } = req.body;

      // B1 RLS: the whole assignment (chit_status + state_log, all own-entity) runs in withEntity(me); `db` is
      // shadowed to the tx client so the existing calls flow through the context (and the assign becomes atomic).
      await withEntity(entity_id, async (client) => {
        const handle = (t, p) => client.query(t, p);
        await require('../lib/assign-chit').lockHolder(client, entity_id, chit_id); /* PULLRACE: the holder is locked BEFORE it is read, as the bulk door does: a second request waits, then reads the new holder */
        // Verify chit belongs to this entity
        const chit = await handle(
          `SELECT cs.*, i.display_name as actor_name,
                (SELECT h.business_json -> 'job' ->> 'plug' FROM chit_header h WHERE h.chit_id = cs.chit_id AND h.entity_id = cs.entity_id) AS job_plug
         FROM chit_status cs
         LEFT JOIN identities i ON i.identity_id = cs.assigned_to_actor_id
         WHERE cs.chit_id = $1 AND cs.entity_id = $2`,
          [chit_id, entity_id]
        );

        if (chit.rows.length === 0) {
          return problem(req, res, { status: 404, ...words.chitNotFound() });
        }

        const cs = chit.rows[0];

        /* ASSIGN-1 (W3): a JOB chit's push / return needs the partner, a manager or its current holder; pull is self only (lib/assign-register jobRefusalOf) */
        const jobRefused = await require('../lib/assign-register').jobRefusalOf(client, req, { entity_id, chit_id, action, holder_id: cs.assigned_to_actor_id });
        if (jobRefused) return problem(req, res, { status: 403, code: jobRefused.code, detail: jobRefused.words });
        const assignJob = ASSIGN_JOBS[action];
        if (assignJob) return assignJob({ req, res, client, handle, entity_id, chit_id, action_by_id, action_by_name, chitRow: cs, target_actor_id });
      });
    } catch (err) {
      console.error('Assign error:', err.message);
      problem(req, res, failed(err, req, 'Assignment failed'));
    }
  }
);


// ── GET /api/actors/settings ─────────────────────────────────
// @does Nothing in -> we read your shop's rules for handing out work (pull or push, default load, auto-assign) and make the defaults if there are none -> the settings.
router.get('/settings', auth, async (req, res) => {
  try {
    const entity_id = req.identity.identity_type === 'actor' ? req.identity.parent_entity_id : req.identity.identity_id;

    /* SEC-75: entity_actor_settings is under RLS (b842): read it, and create the default row, under the shop's own binding */
    const result = await withEntity(entity_id, async (shop) => {
      const found = await shop.query(`SELECT * FROM entity_actor_settings WHERE entity_id = $1`, [entity_id]);
      if (found.rows.length) return found;
      return require('../lib/assign-register').newFirmRow(shop, entity_id); // default settings if none; a NEW firm starts on client_access = assigned (Athi 21 Nov)
    });

    const x = result.rows[0];
    /* S34: SELECT * of entity_actor_settings (migrations/000_baseline_2026-10-21.sql), named in the table's column order; no row at all answers {} as before */
    // prettier-ignore
    res.json({ settings: x && { setting_id: x.setting_id, entity_id: x.entity_id, assignment_model: x.assignment_model, default_max_tasks: x.default_max_tasks, all_task_visible: x.all_task_visible, auto_return_on_short_break: x.auto_return_on_short_break, created_at: x.created_at, updated_at: x.updated_at, auto_assign_mode: x.auto_assign_mode, default_assignee_actor_id: x.default_assignee_actor_id, client_access: clientAccessOf(x.client_access), staff_pick_up: pickUpOf(x.staff_pick_up) } });
  } catch (err) {
    problem(req, res, failed(err, req, 'Failed to get settings'));
  }
});

// ── PUT /api/actors/settings ─────────────────────────────────
// @does Assignment model, default load, visibility and auto-assign rules in -> we let the owner save how work is handed out in the shop -> the saved settings (owner only).
router.put(
  '/settings',
  auth,
  ownerWrite,
  [
    body('assignment_model').optional().isIn(['pull', 'push', 'both']),
    body('default_max_tasks').optional().isInt({ min: 1, max: 100 }),
    body('all_task_visible').optional().isBoolean(),
    body('auto_return_on_short_break').optional().isBoolean(),
    body('auto_assign_mode').optional().isIn(['off', 'default_assignee', 'least_loaded']),
    body('default_assignee_actor_id').optional({ nullable: true }).isUUID(),
    body('staff_pick_up').optional().isIn(['on', 'off']), body('client_access').optional().isIn(['all', 'assigned']) /* the two firm switches (FIELDS.md): W17 staff_pick_up, default on (b883) · A1 client_access, staff see only the clients they hold (b881) */
  ],
  validateAsProblem,
  ...checked('PUT /settings'),
  async (req, res) => {
    try {
      // Settings are entity-level. Actors resolve to their parent entity (must match GET /settings).
      const entity_id = auth.entityOf(req);
      const { assignment_model, default_max_tasks, all_task_visible, auto_return_on_short_break, auto_assign_mode, default_assignee_actor_id, client_access, staff_pick_up } = req.body;

      // If a default assignee is named, it must be an assignable (Act/Manager) actor of this entity.
      if (default_assignee_actor_id) {
        const chk = await assignableActor({ query: db }, entity_id, 'task', default_assignee_actor_id, { columns: 'identity_id', onShift: false });
        if (!chk) return problem(req, res, { status: 400, ...words.badDefaultAssignee() });
      }

      /* SEC-75: the upsert and the read-back run under the shop's own binding (RLS on entity_actor_settings) */
      const updatedBoth = await withEntity(entity_id, async (shop) => {
        const before = ((await shop.query(`SELECT to_jsonb(s) AS j FROM entity_actor_settings s WHERE s.entity_id = $1`, [entity_id])).rows[0] || {}).j || {}; /* H-h1: the before-row of the switches, for the audit row below */
        await shop.query(
          `INSERT INTO entity_actor_settings
             (entity_id, assignment_model, default_max_tasks, all_task_visible, auto_return_on_short_break,
              auto_assign_mode, default_assignee_actor_id)
           VALUES ($1, COALESCE($2,'both'), COALESCE($3,10), COALESCE($4,false), COALESCE($5,false), COALESCE($6,'off'), $7)
           ON CONFLICT (entity_id) DO UPDATE SET
             assignment_model = COALESCE($2, entity_actor_settings.assignment_model),
             default_max_tasks = COALESCE($3, entity_actor_settings.default_max_tasks),
             all_task_visible = COALESCE($4, entity_actor_settings.all_task_visible),
             auto_return_on_short_break = COALESCE($5, entity_actor_settings.auto_return_on_short_break),
             auto_assign_mode = COALESCE($6, entity_actor_settings.auto_assign_mode),
             default_assignee_actor_id = COALESCE($7, entity_actor_settings.default_assignee_actor_id),
             updated_at = NOW()`,
          [
            entity_id,
            assignment_model,
            default_max_tasks,
            all_task_visible,
            auto_return_on_short_break,
            auto_assign_mode || null,
            default_assignee_actor_id || null
          ]
        );
        if (client_access) await shop.query(`UPDATE entity_actor_settings SET client_access = $2 WHERE entity_id = $1`, [entity_id, client_access]); else if (!before.entity_id) await require('../lib/assign-register').newFirmAccess(shop, entity_id); /* a row first made by this save = a new firm: assigned */ /* A1: its own statement, so a database before b881 fails only when the switch is asked for */
        if (staff_pick_up) await shop.query(`UPDATE entity_actor_settings SET staff_pick_up = $2 WHERE entity_id = $1`, [entity_id, staff_pick_up]); /* W17: the same, b883 */
      const now = await shop.query(`SELECT * FROM entity_actor_settings WHERE entity_id = $1`, [entity_id]);
        /* H-h1 (ISO 27001 A.8.15): who sees which client is an access control: each switch that moved leaves one access_events row, before and after, the real person (never fails the change; a lost row is counted in /health) */
        return { now, was: before };
      });
      await require('../lib/practice-switch-audit').record(withEntity, entity_id, updatedBoth, req.identity.identity_id); /* its own transaction: a refused audit row (b886 not run) must never abort the change */
      const saved = updatedBoth.now.rows[0];
      /* S34: SELECT * of entity_actor_settings, named in the table's own column sequence, as GET /settings names it */
      // prettier-ignore
      res.json({ message: 'Settings updated', settings: saved && { setting_id: saved.setting_id, entity_id: saved.entity_id, assignment_model: saved.assignment_model, default_max_tasks: saved.default_max_tasks, all_task_visible: saved.all_task_visible, auto_return_on_short_break: saved.auto_return_on_short_break, created_at: saved.created_at, updated_at: saved.updated_at, auto_assign_mode: saved.auto_assign_mode, default_assignee_actor_id: saved.default_assignee_actor_id, client_access: clientAccessOf(saved.client_access), staff_pick_up: pickUpOf(saved.staff_pick_up) } });
    } catch (err) {
      problem(req, res, failed(err, req, 'Settings update failed'));
    }
  }
);

// ── PUT /api/actors/:id/delegate ── leave-cover delegate (D1) ──
// Who covers this actor's auto-assigned work while they're on leave. Loop-prevented: the chain that
// starts at the new delegate must never lead back to this actor.
// @does Which co-assist and who covers them on leave in -> we let the owner set that cover person, refusing self or an unfit person -> the saved delegate (owner only).
router.put('/:id/delegate', auth, ownerWrite, [body('delegate_actor_id').optional({ nullable: true }).isUUID()], validateAsProblem, ...checked('PUT /:id/delegate'), async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const actorId = req.params.id;
    const delegate = req.body.delegate_actor_id || null;

    if (delegate) {
      if (delegate === actorId) return problem(req, res, { status: 400, ...words.delegateSelf() });
      const d = await assignableActor({ query: db }, entity_id, 'task', delegate, { columns: 'delegate_actor_id', onShift: false });
      if (!d) return problem(req, res, { status: 400, ...words.delegateNotAssignable() });
      // Cycles (buddy pairs: A covers B, B covers A) are ALLOWED for leave-cover. Integrity is protected by
      // (a) the auto-assign resolver's runtime cycle guard, and (b) the /break concurrency check that stops
      // two people in a cover relationship from being away at the same time. Only self-delegation is blocked.
    }

    const upd = await db(
      `UPDATE identities SET delegate_actor_id = $1
           WHERE identity_id = $2 AND parent_entity_id = $3 AND identity_type = 'actor'
         RETURNING identity_id, display_name, delegate_actor_id`,
      [delegate, actorId, entity_id]
    );
    if (upd.rows.length === 0) return problem(req, res, { status: 404, ...words.delegatorGone() });
    const saved = upd.rows[0];
    /* S34: the person is the three columns the UPDATE above RETURNs, in its order */
    res.json({ message: delegate ? 'Delegate set' : 'Delegate cleared', actor: { identity_id: saved.identity_id, display_name: saved.display_name, delegate_actor_id: saved.delegate_actor_id } });
  } catch (err) {
    problem(req, res, failed(err, req, 'Delegate update failed'));
  }
});

// ── GET /api/actors/:id/tasks ───────────────────────────────
// Entity admin views tasks assigned to a specific actor
// Returns chits currently assigned to that actor
// @does A co-assist id and page in -> we find the chits currently assigned to that person in your shop -> their task list with their load and cap.
router.get('/:id/tasks', auth, ...checked('GET /:id/tasks'), async (req, res) => {
  try {
    const entity_id = req.identity.identity_id;
    const actor_id = req.params.id;
    const pg = PL.pageArgs(req.query, PAGE_DEFAULT, PAGE_MAX);

    // Verify actor belongs to this entity
    const actor = await db(
      `SELECT identity_id, display_name, actor_key,
                break_status, current_task_count, max_tasks
         FROM identities
         WHERE identity_id = $1
         AND parent_entity_id = $2
         AND identity_type = 'actor'`,
      [actor_id, entity_id]
    );

    if (actor.rows.length === 0) {
      return problem(req, res, { status: 404, ...words.tasksActorGone() });
    }

    const a = actor.rows[0];

    // Get all chits assigned to this actor under this entity — B1 RLS: withEntity(me).
    const tasks = await withEntity(entity_id, (c) =>
      c.query(
        `SELECT
           cs.chit_id,
           cs.current_status,
           cs.assigned_at,
           cs.assignment_type,
           cs.read_at,
           ch.auto_subject,
           ch.purpose,
           ch.created_at,
           sender.display_name AS sender_entity_display_name
         FROM chit_status cs
         JOIN chit_header ch ON ch.chit_id = cs.chit_id
         JOIN identities sender ON sender.identity_id = ch.sender_entity_id
         WHERE cs.entity_id = $1
         AND cs.assigned_to_actor_id = $2
         AND cs.current_status NOT IN (${frag(railActions.CLOSED_SQL)})
         ORDER BY cs.created_at ASC`,
        [entity_id, actor_id]
      )
    );

    const answer = PL.pageOut('tasks', tasks.rows, pg);
    /* S34: a task is the columns the statement above selects, in its order; the pager's capped and cap_note only when it cut the list */
    // prettier-ignore
    res.json({
      tasks: answer.tasks.map((x) => ({ chit_id: x.chit_id, current_status: x.current_status, assigned_at: x.assigned_at, assignment_type: x.assignment_type, read_at: x.read_at, auto_subject: x.auto_subject, purpose: x.purpose, created_at: x.created_at, sender_entity_display_name: x.sender_entity_display_name })),
      total: answer.total,
      page: answer.page,
      limit: answer.limit,
      capped: answer.capped,
      cap_note: answer.cap_note,
      actor: {
        identity_id: a.identity_id,
        display_name: a.display_name,
        actor_key: a.actor_key,
        break_status: a.break_status,
        current_task_count: a.current_task_count,
        max_tasks: a.max_tasks
      },
      count: tasks.rows.length
    });
  } catch (err) {
    console.error('Actor tasks error:', err.message);
    problem(req, res, failedBare(err, req, 'Failed to get actor tasks'));
  }
});

/** PUT /:id/tasks/route: the chit must be this shop's, and the person whose task count moves one of this shop's people
 *  (S41: another shop's person, or no one, answers as GET /:id/tasks does, before a count is touched). Returns the words key of the 404, or null. */
async function routeTargetMissing(handle, chit_id, from_actor_id, entity_id) {
  const chit = await handle(
    `SELECT chit_id, assigned_to_actor_id
     FROM chit_status
     WHERE chit_id = $1 AND entity_id = $2`,
    [chit_id, entity_id]
  );
  if (chit.rows.length === 0) return 'taskNotFound';
  const actor = await handle(
    `SELECT identity_id, display_name, actor_key,
            break_status, current_task_count, max_tasks
     FROM identities
     WHERE identity_id = $1
     AND parent_entity_id = $2
     AND identity_type = 'actor'`,
    [from_actor_id, entity_id]
  );
  return actor.rows.length === 0 ? 'tasksActorGone' : null;
}

// ── PUT /api/actors/:id/tasks/route ─────────────────────────
// Entity admin routes a specific task from an actor
// action: pool (return to pool) | push (assign to another actor)
// @does A chit and pool or another co-assist in -> we let the owner take it off this person and return it to the pool or give it to someone else, logged -> the routed task (owner only).
router.put('/:id/tasks/route', auth, ownerWrite, ...checked('PUT /:id/tasks/route'), async (req, res) => {
  try {
    const entity_id = req.identity.identity_id;
    const from_actor_id = req.params.id;
    const { chit_id, action, to_actor_id } = req.body;

    if (!chit_id || !action) {
      return problem(req, res, { status: 400, ...words.routeNeedsBoth() });
    }

    // B1 RLS: the whole route op (chit_status + state_log, own-entity) runs in withEntity(me); `db` shadowed to
    // the tx client so the existing calls flow through the context (and become atomic).
    await withEntity(entity_id, async (client) => {
      const handle = (t, p) => client.query(t, p);
      const missing = await routeTargetMissing(handle, chit_id, from_actor_id, entity_id);
      if (missing) return problem(req, res, { status: 404, ...words[missing]() });

      if (action === 'pool') {
        // Return to entity pool — W1-RAIL: the one writer (this copy also clears the name it used to leave behind)
        await assignChit(client, entity_id, chit_id, null);
        // Decrement from_actor task count (a job chit was never counted: (d))
        await taskCount(handle, from_actor_id, 'release', await jobPlugOf({ query: handle }, entity_id, chit_id));
        // Log
        await handle(
          `INSERT INTO state_log
           (chit_id, entity_id, action,
            action_by_identity_id, action_by_display_name, detail)
           VALUES ($1,$2,'returned',$3,$4,'Returned to pool by admin override')`,
          [chit_id, entity_id, entity_id, req.identity.display_name]
        );
        return res.json({ message: 'Task returned to pool' });
      } else if (action === 'push' && to_actor_id) {
        // Push to another actor
        /* W1: the plug of THIS chit decides who may hold it (a job may go to a read-only seat) */
        const routePlug = await jobPlugOf({ query: handle }, entity_id, chit_id);
        const ta = await assignableActor({ query: handle }, entity_id, routePlug, to_actor_id, { columns: 'identity_id, display_name, current_task_count, max_tasks' });
        if (!ta) {
          return problem(req, res, { status: 400, ...words.targetNotActive() });
        }
        /* W1-RAIL: the one writer — this door used to write the id but NOT the display name, so the row still showed the previous person */
        await assignChit(client, entity_id, chit_id, ta, 'push');
        // Update task counts
        await taskCount(handle, from_actor_id, 'release', routePlug);
        await taskCount(handle, to_actor_id, 'take', routePlug);
        // Log
        await handle(
          `INSERT INTO state_log
           (chit_id, entity_id, action,
            action_by_identity_id, action_by_display_name, detail)
           VALUES ($1,$2,'assigned',$3,$4,$5)`,
          [chit_id, entity_id, entity_id, req.identity.display_name, `Routed to ${ta.display_name} by admin override`]
        );
        return res.json({
          message: `Task routed to ${ta.display_name}`,
          to_actor: ta.display_name
        });
      }

      problem(req, res, { status: 400, ...words.invalidAction() });
    });
  } catch (err) {
    console.error('Route task error:', err.message);
    problem(req, res, failedBare(err, req, 'Failed to route task'));
  }
});

/**
 * GET /api/actors/access-events — the IAM audit trail (b172).
 *
 * IAM-SPEC §29. Athi's employee tab says *"request your manager to modify"* — this is what makes the answer
 * to "did they?" a fact rather than a memory.
 *
 * ⭐ DELIBERATELY READABLE BY A READ-ONLY HAT. GET is never gated, and an auditor who cannot read the access
 * trail cannot audit access — which is the one thing that hat exists for. Athi: *"he is internal gate keeper."*
 *
 * ⚠️ SCOPED BY entity_id AND BY RLS BOTH. The WHERE clause is not the protection — the policy on the table is.
 * The clause is there so that a missing session variable yields an empty list rather than a cross-tenant read,
 * which is the failure mode that would not announce itself.
 *
 * ⚠️ SELF-HEALING: an absent table (pre-b172) returns an empty list with applied:false, never a 500. Code
 * deploys before Athi runs migrations, always.
 *
 * ⚠️ Declared AFTER the parameterised routes on purpose — there is no bare GET /:id here today, but adding one
 * later above this line would capture '/access-events' and the failure would look like an empty audit log.
 */
// @does Optional person and page in -> we read the sign-in and access trail kept for your shop -> a page of who did what and when.
router.get('/access-events', auth, ...checked('GET /access-events'), async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const subject = String(req.query.subject || '').trim();
    const pg = PL.pageArgs(req.query, PAGE_DEFAULT, PAGE_MAX);
    const params = [entity_id];
    let where = 'e.entity_id = $1';
    if (subject) {
      params.push(subject);
      where += ' AND e.subject_identity_id = $2';
    }

    /**
     * ⚠️⚠️ withEntity ON THE READ TOO — and forgetting it here is why the audit trail still looked empty
     * AFTER b175 fixed the policy and the write was scoped. access_events is WITH RLS, so a plain query has
     * no app.current_entity, matches no rows, and returns [] — beside `applied: true`, which reads as
     * "the feature is installed and there is simply nothing to show".
     *
     * ⭐ THAT IS THE WHOLE LESSON OF THIS BUG, TWICE OVER: a WITH RLS table needs the tenant on EVERY
     * statement, reads included. Fixing the write and leaving the read is indistinguishable, from the
     * outside, from not having fixed anything.
     */
    const r = await withEntity(entity_id, (edb) =>
      edb.query(
        `SELECT e.event_id, e.subject_identity_id, s.display_name AS subject_name, s.actor_key,
                e.action, e.before_value, e.after_value, e.reason, e.at,
                e.changed_by, c.display_name AS changed_by_name
           FROM access_events e
           LEFT JOIN identities s ON s.identity_id = e.subject_identity_id
           LEFT JOIN identities c ON c.identity_id = e.changed_by
          WHERE ${frag(where)}
          ORDER BY e.at DESC
          LIMIT 200`,
        params
      )
    );

    const answer = PL.pageOut('events', r.rows, pg);
    /* S34: an event is the columns the statement above selects (access_events + the two identities it names: migrations/000_baseline_2026-10-21.sql), in its order; before_value and after_value
       stay the objects the trail wrote; LIMIT 200 under a 200-row page max, so the pager never cuts this list (no capped, no cap_note) */
    // prettier-ignore
    res.json({ events: answer.events.map((x) => ({ event_id: x.event_id, subject_identity_id: x.subject_identity_id, subject_name: x.subject_name, actor_key: x.actor_key, action: x.action, before_value: x.before_value, after_value: x.after_value, reason: x.reason, at: x.at, changed_by: x.changed_by, changed_by_name: x.changed_by_name })), total: answer.total, page: answer.page, limit: answer.limit, applied: true });
  } catch (err) {
    if (/access_events/.test(err.message || '')) return res.json({ events: [], applied: false, total: 0, page: 1, limit: 0 });
    console.error('Access events error:', err.message);
    problem(req, res, failed(err, req, 'Read failed'));
  }
});

router.openapi = { paths: contract.actors.pathsOf(), schemas: {} }; // the 17 swept routes; GET /check-login, POST /set-pin and POST /login are routes/signin.js's
module.exports = router;
