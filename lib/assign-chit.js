// @stage tested
// @stage-note The ONE write of who holds a chit copy (assigned_to_actor_id …) and of a person's task count. Every door that assigns, returns or re-routes work calls it.
'use strict';
/**
 * CARD 01-rail-core-the-chit/assign
 * assign-chit.js — ⭐⭐ THE ONE WRITER OF A CHIT'S ASSIGNMENT AND OF A PERSON'S TASK COUNT (TA1 14 Oct · W1-RAIL 15 Oct).
 *
 * OWNS chit_status.assigned_to_actor_id · assigned_to_actor_display_name · assigned_at · assignment_type
 *            identities.current_task_count · last_assigned_at
 * CALLED BY routes/actors.js (pull · push · return · admin route · deactivate · leave) · routes/chits.js (auto-assign · assign-bulk)
 *            routes/connectors.js (a signal's default assignee) · lib/raiseticket.js (a ticket's routed assignee)
 * FLOW       door reads its copy → assignChit() [UPDATE → rail-status.statusGate → pending] → taskCount() → the door's own state_log row
 * flow step  O2C step 4 · delivery — the seller's staff take or are handed the task (web docs/process/flows.json: PUT /api/actors/assign/:chit_id)
 *
 * WHY. identities.current_task_count is what auto-assign ranks people by and what the break/leave gate refuses on. Taking, pushing,
 * returning, reassigning, routing on leave and the bulk assign each wrote it with their own UPDATE — 13 statements in two files, two
 * spellings of "minus one" and one "plus one" that forgot last_assigned_at was the tie-break (TA1). The ASSIGNMENT itself had the
 * same disease: nine `UPDATE chit_status SET assigned_to_actor_id …` across four files, one of which never wrote the display name
 * (so the screen showed the previous person) and two of which left the name behind on a return. The "back to pending" step after
 * an assignment was copied three times. They all come here now; tests/one-writer.test.cjs fails on a second writer of either.
 *
 * taskCount(runner, identity_id, change) — on the caller's transaction:
 *   'take'     +1 and last_assigned_at = now (the round-robin tie-break)
 *   'release'  −1, never below zero
 *   'clear'    0 (a person whose work was routed elsewhere)
 *   { add: n } +n (work routed TO this person in one go; last_assigned_at is not moved, as before)
 *   plug       the 4th argument, the plug of the chit being moved: a JOB chit (a plug other than 'task') is never counted (DECISIONS-SLICE1 (d), 18 Nov: a seat holding 150 clients keeps a task count of 0);
 *              no plug = a task, as before; a job 'take' still stamps last_assigned_at (the tie-break). The cap (max_tasks) is a limit on TASKS and on auto-assign only.
 *
 * assignChit(runner, entity_id, chit_id, assignee, kind, opts) — who holds MY copy of one chit:
 *   assignee   { identity_id, display_name } → that person · null → back to the pool
 *   kind       'pull' · 'push' · 'auto' (the pool has no kind)
 *   opts.copy  'received' → only my received copy (the auto doors); default: every copy I hold of this chit (a self-chit has two)
 *   opts.me    who is moving it (railActions.meOf(req) or rail-status.SYSTEM). When given, the received copy goes back to pending
 *              through the ONE status write (lib/rail-status statusGate) — never a bare SET; a refusal leaves the assignment standing
 *              and is logged; a sent-only copy keeps its status (not_received is the expected answer, not a fault).
 *   opts.from  the copy's status when the door already read it in this transaction (saves the read)
 *   → { rows, moved, from } · { refused: 'taken_back' } when the books already took the bill back (RAIL-173): nothing written, the door answers 409
 *
 * openHeld(runner, entity_id, actor_id) — { total, tasks } of what a person holds open: the gates ask total > 0, a colleague's count grows by tasks.
 * rerouteOpenTasks(runner, entity_id, from_actor_id, assignee) — everything one person still holds → a colleague ('push') or the pool.
 *   Closed copies (completed · cancelled · rejected) are never re-routed. → how many copies moved.
 *
 * runner — a query function (sql, params) or a connection with .query. A missing id is a no-op.
 */
const railStatus = require('./rail-status');
const log = require('./logger');

/* a copy in one of these is finished work: it stays with whoever did it when their open work is re-routed */
/* W2-RAIL R2: the ONE table (lib/rail-actions) — rail-status already loads rail-actions, so nothing new is required here */
const { CLOSED_STATES: CLOSED_STATUSES, CLOSED_SQL } = require('./rail-actions');
/* how a copy came to be held: a person took it, someone gave it, or the shop's own rule placed it */
const ASSIGNMENT_KINDS = ['pull', 'push', 'auto'];
/* the SET halves — one spelling each, so a scanner finds exactly one writer */
const SET_HOLDER = `SET assigned_to_actor_id = $1, assigned_to_actor_display_name = $2, assigned_at = NOW(), assignment_type = $3, updated_at = NOW()`;
const SET_POOL = `SET assigned_to_actor_id = NULL, assigned_to_actor_display_name = NULL, assigned_at = NULL, assignment_type = NULL, updated_at = NOW()`;
/* ⭐ "holds open work" in ONE spelling (on chit_status AS cs): reroute moves exactly these rows, the gates count exactly these, the auto door ranks by exactly these — task chits AND job chits (DECISIONS-SLICE1 (d) follow-up, 18 Nov) */
const openHeldWhere = (actorRef, entityRef) => `cs.assigned_to_actor_id = ${actorRef} AND cs.entity_id = ${entityRef} AND cs.current_status NOT IN (${CLOSED_SQL})`;

/* the two shapes a caller hands in: a bare query function, or a client with .query */
const queryOf = (runner) => (typeof runner === 'function' ? runner : (sql, params) => runner.query(sql, params));
const clientOf = (runner) => (typeof runner === 'function' ? { query: runner } : runner);
const rowsOf = (written) => (written && written.rowCount) || 0;

async function taskCount(runner, identity_id, change, plug) {
  if (!identity_id) return null;
  const execute = queryOf(runner);
  /* (d) a job chit is not a task: the COUNT never moves. A 'take' still stamps last_assigned_at: it is the round-robin tie-break the auto door ranks equal counts by (T18: least_loaded over jobs alternates A, B, A, B) */
  if (plug && plug !== 'task') return change === 'take' ? queryOf(runner)(`UPDATE identities SET last_assigned_at = NOW() WHERE identity_id = $1`, [identity_id]) : null;
  return countTask(execute, identity_id, change);
}

/** the count of a TASK moved by one word: take +1 (and the tie-break stamp) · release −1, never below zero · clear 0 · { add: n } +n */
function countTask(execute, identity_id, change) {
  if (change === 'take') return execute(`UPDATE identities SET current_task_count = current_task_count + 1, last_assigned_at = NOW() WHERE identity_id = $1`, [identity_id]);
  if (change === 'release') return execute(`UPDATE identities SET current_task_count = GREATEST(0, current_task_count - 1) WHERE identity_id = $1`, [identity_id]);
  if (change === 'clear') return execute(`UPDATE identities SET current_task_count = 0 WHERE identity_id = $1`, [identity_id]);
  if (change && Number.isInteger(change.add)) return execute(`UPDATE identities SET current_task_count = current_task_count + $1 WHERE identity_id = $2`, [change.add, identity_id]);
  throw new Error('taskCount: unknown change ' + JSON.stringify(change));
}

/**
 * ⭐ THE ONE CAPACITY RULE (CAPACITY, 3 Dec 2026): a person is FULL when the tasks they hold (plus any handed over earlier in the same call, `extra`) reach their max_tasks (the column is never null: the shop's default is copied in at creation; `defaultMax` is the last word). Pure.
 * Tasks only: a job chit is never counted (DECISIONS-SLICE1 (d)), so the doors ask it for a task and never for a job. Asked by: the bulk door (per copy, `skip` ASSIGN_AT_CAPACITY), the single push and pull (409 ASSIGN_AT_CAPACITY)
 * and the auto door's least_loaded pick (who has room). The auto door's OVERFLOW to the default assignee when everyone is full is a decided rule (DECISIONS-SLICE1), not a second capacity rule.
 */
const atCapacity = (person, defaultMax, extra) => (Number(person.current_task_count) || 0) + (extra || 0) >= (person.max_tasks || defaultMax || 10);

/**
 * overloadWords(name, held, max, adds) → THE sentence every door says when a hand-assign takes someone over their task limit (Athi, 3 Dec 2026: it goes through, with a warning that names who and by how much). One place, so the
 * single push, the single pull and the bulk tick-bar never word it twice; shown as a WARNING, never an error (the answer is a 200). `held` = the tasks they hold now, `max` their limit, `adds` how many this call hands them (1 for a single door).
 */
const overloadWords = (name, held, max, adds) => `${name} already has ${held} of a maximum ${max} tasks. This makes ${held + (adds || 1)}: you are overloading them.`;

/** the direction clause for opts.copy — a literal, so the SQL stays plain to RLS and to the one-writer scanner */
function copyClause(copy) {
  if (copy === undefined || copy === null) return '';
  if (!railStatus.COPIES.includes(copy)) throw new Error('assignChit: copy must be received or sent, not "' + copy + '"');
  return ` AND direction = '${copy}'`;
}

/**
 * RAIL-106: the copy's new status (pending) is a status move like any other, so a party on another installation is told by the same event moveStatus sends. Fire-and-forget after the caller's
 * transaction (this runs inside it): a failure is logged by lib/ctpreturn and never fails the assignment.
 */
function tellOtherInstallations(entity_id, chit_id, gate) {
  setImmediate(() => {
    try {
      Promise.resolve(require('./ctpreturn').onStatusMoved(entity_id, chit_id, { status: 'pending', previous_status: gate.from, copy: gate.copy })).catch((e) => log.warn('assign: the other installations were not told', { chit_id, error: String((e && e.message) || e) }));
    } catch (e) {
      log.warn('assign: could not tell the other installations', { chit_id, error: String((e && e.message) || e) });
    }
  });
}

/** after an assignment the received copy goes back to pending through the ONE status write; a refusal is logged, never silent */
async function backToPending(entity_id, chit_id, kind, gate) {
  if (gate.ok) {
    const moved = await gate.write();
    if (moved) tellOtherInstallations(entity_id, chit_id, gate);
    return { moved, from: gate.from };
  }
  if (gate.why !== 'not_received') log.warn('assign ' + kind + ': status not moved to pending', { chit_id, from: gate.from, why: gate.why });
  return { moved: false, from: gate.from };
}

/**
 * lockHolder(runner, entity_id, chit_id) → the rows of MY copies of the chit (assigned_to_actor_id), read FOR UPDATE: the ONE lock path of the holder (R9, 20 Nov; PULLRACE, 3 Dec). Every door that decides on "who holds it now"
 * (bulk assign, PUT /actors/assign) reads through here BEFORE it decides, so a second request on the same copy waits for the first to commit and then reads the NEW holder: no last-write-wins, no two winners.
 */
function lockHolder(runner, entity_id, chit_id) {
  return queryOf(runner)(`SELECT assigned_to_actor_id FROM chit_status WHERE chit_id = $1 AND entity_id = $2 AND deleted_at IS NULL FOR UPDATE`, [chit_id, entity_id]);
}

/** the one UPDATE that hands my copy of a chit to a person — the kind must be one of the three */
function writeHolder(execute, entity_id, chit_id, assignee, kind, copy) {
  if (!ASSIGNMENT_KINDS.includes(kind)) throw new Error('assignChit: kind must be pull, push or auto, not ' + JSON.stringify(kind));
  return execute(`UPDATE chit_status ${SET_HOLDER} WHERE chit_id = $4 AND entity_id = $5${copyClause(copy)}`, [
    assignee.identity_id,
    assignee.display_name || null,
    kind,
    chit_id,
    entity_id
  ]);
}

/** the one UPDATE that puts my copy of a chit back in the pool */
function writePool(execute, entity_id, chit_id, copy) {
  return execute(`UPDATE chit_status ${SET_POOL} WHERE chit_id = $1 AND entity_id = $2${copyClause(copy)}`, [chit_id, entity_id]);
}

/** the assignee names a person (not the pool) */
const isPerson = (assignee) => !!(assignee && assignee.identity_id);

/** the rail's verdict on moving my copy back to pending (`from`: the status the door already read, saving the read) */
function pendingGate(runner, entity_id, chit_id, given) {
  return railStatus.statusGate(clientOf(runner), entity_id, chit_id, 'pending', given.me, given.from === undefined ? undefined : { from: given.from });
}

/** who holds my copy of one chit — a person (then back to pending when a mover is given) or the pool; see the header */
async function assignChit(runner, entity_id, chit_id, assignee, kind, opts) {
  const notMoved = { rows: 0, moved: false, from: null };
  if (!chit_id || !entity_id) return notMoved;
  const given = opts || {};
  const toPerson = isPerson(assignee);
  /* RAIL-173: the rail's verdict is read BEFORE the holder is written: a bill the books took back stays rejected / cancelled and is not handed to anyone (the door answers 409) */
  const gate = toPerson && given.me ? await pendingGate(runner, entity_id, chit_id, given) : null;
  if (gate && gate.why === 'taken_back') return Object.assign(notMoved, { refused: 'taken_back', from: gate.from });
  const written = toPerson
    ? await writeHolder(queryOf(runner), entity_id, chit_id, assignee, kind, given.copy)
    : await writePool(queryOf(runner), entity_id, chit_id, given.copy);
  const outcome = Object.assign({}, notMoved, { rows: rowsOf(written) });
  if (!gate) return outcome;
  return Object.assign(outcome, await backToPending(entity_id, chit_id, kind, gate));
}

/**
 * openHeld(runner, entity_id, actor_id) → { total, tasks } — what a person holds open: every chit (a task or a job chit) and, of those, the TASKS (the only ones identities.current_task_count counts, (d)).
 * The leave / switch-off / remove gates ask `total > 0` ("holds any open work", never the count column, which a seat with 150 clients and no tasks leaves at 0);
 * `tasks` is what a colleague's count must grow by when the work moves; `plugs` are the kinds of work held ('task', 'client' …): the heir must be allowed to hold each kind (routes/actors routeTargetOf). One statement; the same rows rerouteOpenTasks moves.
 */
async function openHeld(runner, entity_id, actor_id) {
  if (!actor_id || !entity_id) return { total: 0, tasks: 0 };
  const found = await queryOf(runner)(
    `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE COALESCE(ch.business_json -> 'job' ->> 'plug', 'task') = 'task')::int AS tasks,
            COALESCE(ARRAY_AGG(DISTINCT COALESCE(ch.business_json -> 'job' ->> 'plug', 'task')), '{}') AS plugs
       FROM chit_status cs LEFT JOIN chit_header ch ON ch.chit_id = cs.chit_id AND ch.entity_id = cs.entity_id
      WHERE ${openHeldWhere('$1', '$2')}`,
    [actor_id, entity_id]
  );
  const row = (found && found.rows && found.rows[0]) || {};
  return { total: Number(row.total) || 0, tasks: Number(row.tasks) || 0, plugs: Array.isArray(row.plugs) ? row.plugs : [] };
}

/** everything one person still holds → a colleague (push) or the pool; closed copies stay put. → how many copies moved */
async function rerouteOpenTasks(runner, entity_id, from_actor_id, assignee) {
  if (!from_actor_id || !entity_id) return 0;
  const execute = queryOf(runner);
  const toPerson = !!(assignee && assignee.identity_id);
  const written = toPerson
    ? await execute(`UPDATE chit_status AS cs ${SET_HOLDER} WHERE ${openHeldWhere('$4', '$5')}`, [
        assignee.identity_id,
        assignee.display_name || null,
        'push',
        from_actor_id,
        entity_id
      ])
    : await execute(`UPDATE chit_status AS cs ${SET_POOL} WHERE ${openHeldWhere('$1', '$2')}`, [
        from_actor_id,
        entity_id
      ]);
  return rowsOf(written);
}

/* ── ⭐ THE ONE ASSIGNABLE RULE (ASSIGN-1 W1, cb-people) ─────────────────────────────────────────────────────────────────────────────────────────────
 * "May this person hold this kind of work?" had two answers: the server tested the hat against a list of two, in eight places, the web said access_level = 'editor'. They disagree for a
 * person whose level was set apart from the hat, and neither let a read-only seat hold a read-only job. It is ONE rule now, and it composes teamAmong (lib/team-member): on the team
 * first, then the register's word for the plug (lib/assign-register `assignable`):
 *   act_or_manager → an EDITOR by lib/access.levelOf (the one level function: the column, else the hat's)   team / seat → any person of the team, whatever their level
 * `seat` is the job chit's word: a read-only holder is allowed, because holding a job writes nothing (the writes are gated by the holder's own level, lib/access.writeGate).
 * Callers keep their own "is on shift" test where they have one and their own columns. */
const access = require('./access');
const { teamAmong } = require('./team-member');
const { entryOf } = require('./assign-register');

/** the register word of a plug; a plug this code does not know is the strictest (the task rule) */
const wordOf = (plug) => (entryOf(plug) || entryOf('task')).assignable;

/** mayHold(plug, person) → may this identity row (hat, access_level) hold work of this plug? Pure; no database. */
const mayHold = (plug, person) => {
  const word = wordOf(plug);
  if (word === 'seat') return !isViewOnly(person);
  return word !== 'act_or_manager' || access.canEdit({ identity_type: 'actor', access_level: person.access_level, hat: person.hat });
};
/** A5 (least privilege, 18 Nov): a VIEW-ONLY seat (level viewer; with no level set, hat view_only) holds nothing; the level wins over the hat, as access.levelOf reads it */
const isViewOnly = (person) => (access.LEVELS.includes(person.access_level) ? person.access_level === access.VIEWER : person.hat === 'view_only');

/** the access_level column, named: a whole-row JSON read of the row hits the sec-186 credential-column revoke (42501) */
const LEVEL_SQL = 'access_level';
const quoted = (words) => words.map((word) => `'${word}'`).join(',');
/** holderSql(plug) → the WHERE fragment (on `identities`, unaliased) that is mayHold in SQL: the same ladder as access.levelOf, built from access.FROM_HAT so there is no second table */
function holderSql(plug) {
  const word = wordOf(plug);
  if (word === 'seat') return `NOT (CASE WHEN ${LEVEL_SQL} IN (${quoted(access.LEVELS)}) THEN ${LEVEL_SQL} = '${access.VIEWER}' ELSE COALESCE(hat = 'view_only', false) END)`;
  if (word !== 'act_or_manager') return 'TRUE';
  const hats = Object.keys(access.FROM_HAT);
  const editorHats = hats.filter((hatName) => access.FROM_HAT[hatName] === access.EDITOR);
  return `(CASE WHEN ${LEVEL_SQL} IN (${quoted(access.LEVELS)}) THEN ${LEVEL_SQL} = '${access.EDITOR}' WHEN hat IN (${quoted(hats)}) THEN hat IN (${quoted(editorHats)}) ELSE TRUE END)`;
}

/**
 * assignableActor(db, owner, plug, personId, { columns, onShift }) → the row (the columns asked) of a person of this shop who may hold work of this plug (and is on shift, unless onShift: false), or null.
 * db is anything with execute(sql, params). A stranger, a word that is no uuid and a person off shift answer the same null (no oracle).
 */
async function assignableActor(db, owner, plug, personId, { columns = 'identity_id, display_name', onShift = true } = {}) {
  if (!(await teamAmong(db, owner, [personId])).size) return null;
  const onShiftSql = onShift ? " AND break_status = 'active'" : '';
  /* RW-02 (Athi, 3 Dec): the firm's OWNER may hold clients like any staff (leaders: Karbon, Xero Practice Manager); the seat word only, never tasks, which stay with an editor of the team. Written as the LAST arm so the question to a team member reads as it always did. */
  const ownerArm = wordOf(plug) === 'seat' ? ` OR (identity_id = $1 AND identity_id = $2${onShiftSql} AND ${holderSql(plug)})` : '';
  const found = await db.query(
    `SELECT ${columns} FROM identities WHERE identity_id = $1 AND parent_entity_id = $2 AND identity_type = 'actor'${onShiftSql} AND ${holderSql(plug)}${ownerArm}`,
    [personId, owner]
  );
  return found.rows[0] || null;
}

/**
 * heirOf(db, owner, personId, held, notThisId) → { actor } or { failedPlug } — the colleague who takes a leaver's open work must be allowed to hold EACH kind of work the leaver holds (held.plugs from openHeld: clients by the seat rule, tasks by act_or_manager);
 * nothing held (or no plugs read) is asked as a task. The leaver is never his own heir (L13). failedPlug is the first kind the colleague may not hold.
 */
async function heirOf(db, owner, personId, held, notThisId) {
  const plugs = held && held.plugs && held.plugs.length ? held.plugs : ['task'];
  let actor = null;
  for (const plug of plugs) {
    actor = await assignableActor(db, owner, plug, personId);
    if (!actor || (notThisId && actor.identity_id === notThisId)) return { failedPlug: plug };
  }
  return { actor };
}

/**
 * viewOnlyName(db, owner, plug, personId) → the display name of a person of this shop who is switched on but may NOT hold work of this plug (the one rule above, asked with onShift: false), or null (a stranger, a person off the team, or someone who may hold it).
 * RC-4: the ONE read behind the words "<name> has view-only access" (assign-bulk's refusal, like lib/crm-followups' ASSIGNEE_VIEW_ONLY).
 */
async function viewOnlyName(db, owner, plug, personId) {
  if (!(await teamAmong(db, owner, [personId])).size) return null;
  if (await assignableActor(db, owner, plug, personId, { onShift: false })) return null;
  const found = await db.query("SELECT display_name FROM identities WHERE identity_id = $1 AND parent_entity_id = $2 AND identity_type = 'actor'", [personId, owner]);
  return found.rows[0] ? found.rows[0].display_name : null;
}

/** jobPlugOf(db, owner, chitId) → the plug of a job chit ('client' …), or 'task' for any other chit: the word the assignable rule is asked in */
async function jobPlugOf(db, owner, chitId) {
  const found = await db.query(`SELECT business_json -> 'job' ->> 'plug' AS plug FROM chit_header WHERE chit_id = $1 AND entity_id = $2`, [chitId, owner]);
  return (found.rows[0] && found.rows[0].plug) || 'task';
}

module.exports = { taskCount, atCapacity, overloadWords, assignChit, lockHolder, rerouteOpenTasks, openHeld, openHeldWhere, CLOSED_STATUSES, ASSIGNMENT_KINDS, mayHold, holderSql, assignableActor, heirOf, viewOnlyName, jobPlugOf };
