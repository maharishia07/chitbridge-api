'use strict';
/**
 * lib/actors-assign-jobs.js — the three jobs of PUT /assign/:chit_id: pull (take an unassigned chit), push (hand it to a colleague), return (back to the pool).
 * OWNS      ASSIGN_JOBS · pullChit · pushChit · returnChit (no route, no state)
 * CALLED BY routes/actors.js (PUT /assign/:chit_id picks the job by the action)
 * FLOW      job({ req, res, client, handle, entity_id, chit_id, ... }) -> the one assignment writer (lib/assign-chit) -> state_log rows -> res.json
 * CARD      17-people-employees-hr-and-payroll/add-edit-switch-off-a-person
 */
const { problem } = require('./problem'); // API-STANDARD S1: the one error writer
const { words } = require('./actors-contract');
const railActions = require('./rail-actions'); // T1-RAIL — who is moving the copy (the rail's level ladder)
const { taskCount, assignChit, assignableActor, atCapacity, lockHolder, overloadWords } = require('./assign-chit'); /* TA1 · W1-RAIL: the one writer of who holds a chit and of a person's task count */

/**
 * PUT /assign/:chit_id does three jobs on one field (a mode switch: flagged, not split — the next major version of the route). Each job is one function below; `work` is what the route read:
 * the request, the transaction client (every statement runs in withEntity(me)), the chit row and who is moving it.
 */
/**
 * RW-03: the overload sentence has ONE key in every answer, `access_note` (the key the screen reads, as in the bulk answer): present only when set. `warning` carries the same words for the callers that read it before
 * (DEPRECATED, docs/FIELDS.md): always present, null when there is none.
 */
const overloadKeys = (sentence) => ({ warning: sentence || null, ...(sentence ? { access_note: sentence } : {}) });

/** pull — take an unassigned chit to my own tasks. */
async function pullChit(work) {
  const { req, res, client, handle, entity_id, chit_id, action_by_id, action_by_name, chitRow } = work;
  // Can only pull if unassigned: the holder was read under the lock (lockHolder), so the loser of two simultaneous pulls lands here: 409, "someone just took this"
  if (chitRow.assigned_to_actor_id) {
    return problem(req, res, { status: 409, ...words.alreadyAssigned(chitRow.actor_name) });
  }
  const overloaded = !chitRow.job_plug && atCapacity({ current_task_count: chitRow.my_task_count, max_tasks: chitRow.my_max_tasks }); /* the ONE capacity rule (lib/assign-chit atCapacity), a task only: a MANUAL take over the cap is allowed with the warning (DECISIONS-SLICE1 (d): the cap limits auto-assign; a human may exceed it); my count was read with the chit */
  /* W1-RAIL: the one assignment writer — the UPDATE and the back-to-pending step (rail-status statusGate) in one call */
  const movedOnPull = await assignChit(client, entity_id, chit_id, { identity_id: action_by_id, display_name: action_by_name }, 'pull', {
    me: railActions.meOf(req)
  });
  if (movedOnPull.refused) return problem(req, res, { status: 409, ...words.billTakenBack(movedOnPull.from) }); /* RAIL-173: nothing was written */
  await taskCount(handle, action_by_id, 'take', chitRow.job_plug); /* (d) a job is not counted */
  // Log assignment event
  await handle(
    `INSERT INTO state_log
           (chit_id, entity_id, action, action_by_identity_id,
            action_by_display_name, detail)
           SELECT $1, entity_id, 'assigned', $2, $3, $4
           FROM chit_status WHERE chit_id = $1 AND entity_id = $5`,
    [chit_id, action_by_id, action_by_name, `Pulled by ${action_by_name}`, entity_id]
  );
  // Log status reset to pending so it appears in Open tab for the new assignee — only when the copy actually moved
  if (movedOnPull.moved)
    await handle(
      `INSERT INTO state_log
           (chit_id, entity_id, action, action_by_identity_id,
            action_by_display_name, previous_status, new_status, detail)
           SELECT $1, entity_id, 'status_pending', $2, $3, $4, 'pending', $5
           FROM chit_status WHERE chit_id = $1 AND entity_id = $6`,
      [chit_id, action_by_id, action_by_name, movedOnPull.from, `Reset to pending — pulled by ${action_by_name}`, entity_id]
    );
  return res.json({
    message: 'Chit pulled to your My Task',
    action: 'pull',
    assigned_to: action_by_name,
    new_status: 'pending',
    ...overloadKeys(overloaded && overloadWords(action_by_name, chitRow.my_task_count, chitRow.my_max_tasks, 1))
  });
}

/** ASSIGN-1: the optional note of a hand-over or a return, appended to the state_log detail (the row the holder's colleagues read); '' when none */
const noteOf = (req) => (req.body && typeof req.body.note === 'string' && req.body.note.trim() ? ' — ' + req.body.note.trim().slice(0, 200) : '');

/** push, the two state_log rows: who handed the chit to whom (a first hand-over or a transfer), and the reset to pending when the copy moved */
async function logPush(work, target, movedOnPush) {
  const { req, handle, entity_id, chit_id, action_by_id, action_by_name, chitRow } = work;
  // Log assignment — differentiate initial push from actor-to-actor transfer
  const isTransfer = !!chitRow.assigned_to_actor_id;
  const assignDetail = isTransfer
    ? `Transferred from ${chitRow.actor_name} to ${target.display_name} by ${action_by_name}${noteOf(req)}`
    : `Assigned to ${target.display_name} by ${action_by_name}${noteOf(req)}`;
  await handle(
    `INSERT INTO state_log
           (chit_id, entity_id, action, action_by_identity_id,
            action_by_display_name, detail)
           SELECT $1, entity_id, $2, $3, $4, $5
           FROM chit_status WHERE chit_id = $1 AND entity_id = $6`,
    [chit_id, isTransfer ? 'transferred' : 'assigned', action_by_id, action_by_name, assignDetail, entity_id]
  );
  // Log status reset to pending so it appears in Open tab for the new assignee — only when the copy actually moved
  if (movedOnPush.moved)
    await handle(
      `INSERT INTO state_log
           (chit_id, entity_id, action, action_by_identity_id,
            action_by_display_name, previous_status, new_status, detail)
           SELECT $1, entity_id, 'status_pending', $2, $3, $4, 'pending', $5
           FROM chit_status WHERE chit_id = $1 AND entity_id = $6`,
      [chit_id, action_by_id, action_by_name, movedOnPush.from, `Reset to pending — assigned to ${target.display_name} by ${action_by_name}`, entity_id]
    );
}

/** push — hand a chit to a colleague who is on and may take work (a warning when they are full). */
async function pushChit(work) {
  const { req, res, client, handle, entity_id, chit_id, action_by_id, action_by_name, chitRow, target_actor_id } = work;
  if (!target_actor_id) {
    return problem(req, res, { status: 400, ...words.pushNeedsTarget() });
  }
  /* W1: the ONE assignable rule, for the plug of THIS chit (a job chit may be held by a read-only seat; a task needs an editor) */
  const target = await assignableActor({ query: handle }, entity_id, chitRow.job_plug || 'task', target_actor_id, { columns: 'identity_id, display_name, current_task_count, max_tasks' });
  if (!target) {
    return problem(req, res, { status: 400, ...words.targetNotActive() });
  }
  /* the ONE capacity rule (atCapacity), for a task only (d): a manager's hand-assign over the cap is ALLOWED with the warning (DECISIONS-SLICE1 (d): the cap limits auto-assign; a human may exceed it) */
  const overloaded = !chitRow.job_plug && atCapacity(target);

  const movedOnPush = await assignChit(client, entity_id, chit_id, target, 'push', { me: railActions.meOf(req) }); /* W1-RAIL: the one writer */
  if (movedOnPush.refused) return problem(req, res, { status: 409, ...words.billTakenBack(movedOnPush.from) }); /* RAIL-173: nothing was written, no count moved */
  // Reduce previous assignee count
  if (chitRow.assigned_to_actor_id) {
    await taskCount(handle, chitRow.assigned_to_actor_id, 'release', chitRow.job_plug);
  }
  await taskCount(handle, target.identity_id, 'take', chitRow.job_plug);
  await logPush(work, target, movedOnPush);
  return res.json({
    message: `Chit pushed to ${target.display_name}`,
    action: 'push',
    assigned_to: target.display_name,
    new_status: 'pending',
    ...overloadKeys(overloaded && overloadWords(target.display_name, target.current_task_count, target.max_tasks, 1))
  });
}

/** return — give a chit back to the shop pool. */
async function returnChit(work) {
  const { req, res, client, handle, entity_id, chit_id, action_by_id, action_by_name, chitRow } = work;
  if (chitRow.assigned_to_actor_id) {
    await taskCount(handle, chitRow.assigned_to_actor_id, 'release', chitRow.job_plug);
  }
  await assignChit(client, entity_id, chit_id, null); /* W1-RAIL: back to the pool through the one writer */
  // One row per participant — each owns their copy of this return event
  await handle(
    `INSERT INTO state_log
           (chit_id, entity_id, action, action_by_identity_id,
            action_by_display_name, detail)
           SELECT $1, entity_id, 'returned', $2, $3, $4
           FROM chit_status WHERE chit_id = $1 AND entity_id = $5`,
    [chit_id, action_by_id, action_by_name, `Returned to entity pool${chitRow.actor_name ? ` from ${chitRow.actor_name}` : ''} by ${action_by_name}${noteOf(req)}`, entity_id]
  );
  return res.json({
    message: 'Chit returned to entity pool',
    action: 'return'
  });
}
const ASSIGN_JOBS = { pull: pullChit, push: pushChit, return: returnChit };

/**
 * my copy of the chit with its holder's name, the plug of its job marker (null plug = a task) and the asker's own task count and cap, or null when it is not mine.
 * ONE read of identities serves both (the holder's row and the asker's row: one row when they are the same person), so the capacity check of a pull costs no statement.
 */
async function chitToAssign(client, entity_id, chit_id, askerId) {
  const found = await client.query(
    `SELECT cs.*, i.identity_id AS person_id, i.display_name AS person_name, i.current_task_count AS person_task_count, i.max_tasks AS person_max_tasks,
            (SELECT h.business_json -> 'job' ->> 'plug' FROM chit_header h WHERE h.chit_id = cs.chit_id AND h.entity_id = cs.entity_id) AS job_plug
       FROM chit_status cs
       LEFT JOIN identities i ON i.identity_id IN (cs.assigned_to_actor_id, $3::uuid)
      WHERE cs.chit_id = $1 AND cs.entity_id = $2`,
    [chit_id, entity_id, askerId]
  );
  if (!found.rows.length) return null;
  const holder = found.rows.find((row) => row.person_id && String(row.person_id) === String(row.assigned_to_actor_id));
  const asker = found.rows.find((row) => row.person_id && String(row.person_id) === String(askerId));
  return Object.assign({}, found.rows[0], { actor_name: holder ? holder.person_name : found.rows[0].actor_name || null, my_task_count: asker ? asker.person_task_count : null, my_max_tasks: asker ? asker.person_max_tasks : null });
}

/**
 * assignOne(req, res, client, entity_id) — PUT /assign/:chit_id inside the shop's transaction. PULLRACE: the holder is LOCKED (lockHolder, the same path as the bulk door) BEFORE it is read, so two simultaneous
 * requests on one chit run one after the other and the second reads the NEW holder: one wins, the loser is told (409). Then the job gate (a JOB chit's push / return needs the partner, a manager or its holder: assign-register jobRefusalOf) and the job.
 */
async function assignOne(req, res, client, entity_id) {
  const chit_id = req.params.chit_id;
  const { action, target_actor_id } = req.body;
  await lockHolder(client, entity_id, chit_id);
  const chitRow = await chitToAssign(client, entity_id, chit_id, req.identity.identity_id);
  if (!chitRow) return problem(req, res, { status: 404, ...words.chitNotFound() });
  const jobRefused = await require('./assign-register').jobRefusalOf(client, req, { entity_id, chit_id, action, holder_id: chitRow.assigned_to_actor_id });
  if (jobRefused) return problem(req, res, { status: 403, code: jobRefused.code, detail: jobRefused.words });
  const handle = (text, params) => client.query(text, params);
  return ASSIGN_JOBS[action]({ req, res, client, handle, entity_id, chit_id, action_by_id: req.identity.identity_id, action_by_name: req.identity.display_name, chitRow, target_actor_id });
}

module.exports = { ASSIGN_JOBS, assignOne };
