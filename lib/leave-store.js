'use strict';
/**
 * lib/leave-store.js — the database side of leave: types, requests and their decisions, the ledger rows (people; b968, PAY-SUITE S13a). Every statement runs in the shop's own binding (RLS).
 * OWNER     cb-people
 * RISK      privacy
 * OWNS      ready() · types(entity, identity) · saveType(entity, identity, key, change) · leaveOf(entity, identity, personId) · waiting(entity, identity) · askLeave(entity, identity, value) · withdraw(entity, identity, requestId) · decide(entity, identity, requestId, verdict) · cancel(entity, identity, requestId) · adjust(entity, identity, value)
 * CALLED BY routes/people-leave.js
 * FLOW      route ──▶ ready (before b968 a sentence, never a 500) ──▶ one transaction: the person's lock, the request re-read FOR UPDATE, lib/leave.js judges, one row written
 * CARD      17-people-employees-hr-and-payroll/leave
 * ⭐ ONE LOCK PER PERSON (lib/xact-lock.js), taken by every write BEFORE the rows are judged: two overlapping requests, two approvers, or two approvals against one balance cannot both pass. Always the person first, then the request row.
 * ⭐ leave_entry is insert only: a cancelled approval is a reversal row, exactly the opposite of the taken row. No balance is ever stored.
 */
const { query, withEntity, readBatch } = require('../db');
const { boundRead } = require('./bound-read');
const schema = require('./schema');
const clock = require('./shop-clock');
const { lockKeys } = require('./xact-lock');
const payStore = require('./pay-details-store');
const leave = require('./leave');

const REQUEST = 'id, person_id, type_key, from_day::text AS from_day, to_day::text AS to_day, minutes, state, requested_by, requested_at, decided_by, decided_at, decision_note, closed_by, closed_at';
const ENTRY = 'id, type_key, kind, minutes, effective_on::text AS effective_on, request_id, reverses_entry_id, note, recorded_by, recorded_at';
const TYPES_SQL = 'SELECT type_key, label, enabled, tracks_balance FROM leave_type WHERE entity_id = $1 ORDER BY type_key';
const REQUESTS_SQL = 'SELECT ' + REQUEST + ' FROM leave_request WHERE entity_id = $1 AND person_id = $2 ORDER BY from_day DESC, requested_at DESC';
const ENTRIES_SQL = 'SELECT ' + ENTRY + ' FROM leave_entry WHERE entity_id = $1 AND person_id = $2 ORDER BY effective_on, recorded_at';

const fault = (code, status) => ({ refused: { status: status || 409, code, detail: leave.WORDS[code] } });
const NOT_KNOWN = { known: false };

/** are the tables there? (b968) */
const ready = async () => !!(await schema.hasTables(['leave_type', 'leave_request', 'leave_entry'])).leave_entry;

/** the shop's own calendar day, from its zone (or its country's) */
const todayOf = (found) => clock.today(found.rows[0] || null);

/** the shop's leave types */
async function types(entity, identity) {
  const [rows] = await readBatch(entity, identity, [{ text: TYPES_SQL, params: [entity] }]);
  return leave.typesOf(rows.rows);
}

/** change one type, or add the shop's own (a new one needs a label) → { refused } or { type } */
async function saveType(entity, identity, key, change) {
  return withEntity(entity, async (client) => {
    const held = leave.typesOf((await client.query(TYPES_SQL, [entity])).rows).find((type) => type.type_key === key);
    if (!held && !change.label) return { refused: leave.refuse('Give the new leave type a name.').refuse };
    const next = { type_key: key, label: '', enabled: true, tracks_balance: true, ...held, ...change };
    await client.query(
      'INSERT INTO leave_type (entity_id, type_key, label, enabled, tracks_balance, updated_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (entity_id, type_key) DO UPDATE SET label = EXCLUDED.label, enabled = EXCLUDED.enabled, tracks_balance = EXCLUDED.tracks_balance, updated_by = EXCLUDED.updated_by, updated_at = now()',
      [entity, key, next.label, next.enabled, next.tracks_balance, identity]
    );
    return { type: next };
  });
}

/** one person's leave: a balance for every type in use, and their requests as a screen shows them */
function viewOf(types, requests, entries, today) {
  const used = types.filter((type) => type.enabled || entries.some((row) => row.type_key === type.type_key) || requests.some((item) => item.type_key === type.type_key));
  const ofType = (rows, type) => rows.filter((row) => row.type_key === type.type_key);
  return {
    as_of: today,
    balances: used.map((type) => ({ ...type, ...(type.tracks_balance ? leave.balanceOf(ofType(entries, type), ofType(requests, type), today) : {}) })),
    requests: requests.map((item) => ({ ...item, state: leave.stateOn(item, today) }))
  };
}

/** the person's leave, in one trip → { known: false } or { known: true, as_of, balances, requests } */
async function leaveOf(entity, identity, personId) {
  const [person, typeRows, requests, entries] = await readBatch(entity, identity, [
    { text: payStore.PERSON, params: [entity, [personId]] },
    { text: TYPES_SQL, params: [entity] },
    { text: REQUESTS_SQL, params: [entity, personId] },
    { text: ENTRIES_SQL, params: [entity, personId] }
  ]);
  if (!person.rows[0]) return NOT_KNOWN;
  return { known: true, ...viewOf(leave.typesOf(typeRows.rows), requests.rows, entries.rows, todayOf(person)) };
}

/** every request still waiting for a yes or a no, the oldest first, with the person's name */
async function waiting(entity) {
  const found = await boundRead(query, entity, `SELECT r.${REQUEST.replace(/, /g, ', r.')}, i.display_name AS person_name FROM leave_request r JOIN identities i ON i.identity_id = r.person_id AND i.parent_entity_id = r.entity_id WHERE r.entity_id = $1 AND r.state = 'pending' ORDER BY r.requested_at, r.id`, [entity]);
  return found.rows;
}

/** the person's lock, held until the transaction ends */
const lockPerson = (client, entity, personId) => lockKeys(client, entity, ['leave|' + personId]);
const typeNamed = async (client, entity, key) => leave.typesOf((await client.query(TYPES_SQL, [entity])).rows).find((type) => type.type_key === key);

/** ask for leave → { known: false }, { refused } or { request }: the person is the shop's, the type is in use, no day is asked for twice */
async function askLeave(entity, identity, value) {
  return withEntity(entity, async (client) => {
    if (!(await client.query(payStore.PERSON, [entity, [value.person_id]])).rows[0]) return NOT_KNOWN;
    await lockPerson(client, entity, value.person_id);
    const type = await typeNamed(client, entity, value.type_key);
    if (!type || !type.enabled) return fault('LEAVE_TYPE_UNKNOWN', 404);
    if (leave.clashOf((await client.query(REQUESTS_SQL, [entity, value.person_id])).rows, value)) return fault('LEAVE_OVERLAP');
    const saved = await client.query(
      'INSERT INTO leave_request (entity_id, person_id, type_key, from_day, to_day, minutes, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ' + REQUEST,
      [entity, value.person_id, value.type_key, value.from_day, value.to_day, value.minutes, identity]
    );
    return { request: saved.rows[0] };
  });
}

/** the request under its person's lock, re-read FOR UPDATE → the row, or null when it is not this shop's (or, with onlyFor, not that person's) */
async function heldRequest(client, entity, requestId, onlyFor) {
  const found = (await client.query('SELECT person_id FROM leave_request WHERE entity_id = $1 AND id = $2 AND ($3::uuid IS NULL OR person_id = $3::uuid)', [entity, requestId, onlyFor || null])).rows[0];
  if (!found) return null;
  await lockPerson(client, entity, found.person_id);
  return (await client.query('SELECT ' + REQUEST + ' FROM leave_request WHERE entity_id = $1 AND id = $2 FOR UPDATE', [entity, requestId])).rows[0];
}

/** move a request on; `columns` is written here only, never sent by a caller */
async function moveOn(client, entity, requestId, state, columns, params) {
  const moved = await client.query('UPDATE leave_request SET state = $3, ' + columns + ' WHERE entity_id = $1 AND id = $2 RETURNING ' + REQUEST, [entity, requestId, state, ...params]);
  return moved.rows[0];
}

/** a person takes back their own waiting request → { known: false }, { refused } or { request } */
async function withdraw(entity, identity, requestId) {
  return withEntity(entity, async (client) => {
    const held = await heldRequest(client, entity, requestId, identity);
    if (!held) return NOT_KNOWN;
    if (held.state !== 'pending') return fault('LEAVE_ALREADY_DECIDED');
    return { request: await moveOn(client, entity, requestId, 'withdrawn', 'closed_by = $4, closed_at = now()', [identity]) };
  });
}

/** the shop's own day, inside the caller's transaction: the shop alone, not the person statement, which leaves out a removed person, whose waiting request can still be decided */
const todayIn = async (client, entity) => todayOf(await boundRead((text, params) => client.query(text, params), entity, 'SELECT timezone, country FROM identities WHERE identity_id = $1', [entity]));

/** the person's balance of one type today, inside the caller's transaction → { balance, today } */
async function balanceNow(client, entity, personId, typeKey) {
  const today = await todayIn(client, entity);
  const entries = (await client.query(ENTRIES_SQL, [entity, personId])).rows.filter((row) => row.type_key === typeKey);
  return { today, balance: { ...leave.balanceOf(entries, [], today), coming_off: leave.comingOff(entries, today) } };
}

/** say yes: the balance is judged under the lock, the taken row is written with the decision → { refused } or { request, balance, open_jobs } */
async function approveHeld(client, entity, identity, held, acceptShort) {
  const type = (await typeNamed(client, entity, held.type_key)) || { tracks_balance: true };
  const { today, balance } = await balanceNow(client, entity, held.person_id, held.type_key);
  if (leave.shortOf(type, balance, held) && acceptShort !== true) return fault('LEAVE_BALANCE_SHORT');
  /* written for every type, so switching a type's balance on later cannot forget leave already taken; a screen hides the minutes of an untracked type */
  await client.query("INSERT INTO leave_entry (entity_id, person_id, type_key, kind, minutes, effective_on, request_id, recorded_by) VALUES ($1, $2, $3, 'taken', $4, $5, $6, $7)", [entity, held.person_id, held.type_key, -held.minutes, today, held.id, identity]);
  const request = await moveOn(client, entity, held.id, 'approved', 'decided_by = $4, decided_at = now()', [identity]);
  const after = type.tracks_balance ? (await balanceNow(client, entity, held.person_id, held.type_key)).balance.minutes : null;
  const holds = (await require('./assign-holds').holdsOf(client, entity, [held.person_id])).get(String(held.person_id));
  return { request, balance_minutes: after, open_jobs: holds ? holds.total : 0 };
}

/** the owner's yes or no: verdict = { approve: true, acceptShort } or { approve: false, note } → { known: false }, { refused } or the decided request */
async function decide(entity, identity, requestId, verdict) {
  return withEntity(entity, async (client) => {
    const held = await heldRequest(client, entity, requestId);
    if (!held) return NOT_KNOWN;
    if (leave.isSelf(held.person_id, identity)) return fault('LEAVE_SELF_APPROVE', 403);
    if (held.state !== 'pending') return fault('LEAVE_ALREADY_DECIDED');
    if (verdict.approve) return approveHeld(client, entity, identity, held, verdict.acceptShort);
    return { request: await moveOn(client, entity, requestId, 'declined', 'decided_by = $4, decided_at = now(), decision_note = $5', [identity, verdict.note]) };
  });
}

/** take back an approval, before or after the days have passed: the taken row is reversed, never removed → { known: false }, { refused } or { request, balance_minutes } */
async function cancel(entity, identity, requestId) {
  return withEntity(entity, async (client) => {
    const held = await heldRequest(client, entity, requestId);
    if (!held) return NOT_KNOWN;
    if (leave.isSelf(held.person_id, identity)) return fault('LEAVE_SELF_APPROVE', 403);
    if (held.state === 'pending') return fault('LEAVE_STILL_WAITING');
    if (held.state !== 'approved') return fault('LEAVE_ALREADY_DECIDED');
    const today = await todayIn(client, entity);
    await client.query(
      "INSERT INTO leave_entry (entity_id, person_id, type_key, kind, minutes, effective_on, request_id, reverses_entry_id, recorded_by) SELECT entity_id, person_id, type_key, 'reversal', -minutes, GREATEST($3::date, effective_on), request_id, id, $4 FROM leave_entry WHERE entity_id = $1 AND request_id = $2 AND kind = 'taken'",
      [entity, requestId, today, identity]
    );
    const request = await moveOn(client, entity, requestId, 'cancelled', 'closed_by = $4, closed_at = now()', [identity]);
    const type = (await typeNamed(client, entity, held.type_key)) || { tracks_balance: true };
    const after = type.tracks_balance ? (await balanceNow(client, entity, held.person_id, held.type_key)).balance.minutes : null;
    return { request, balance_minutes: after };
  });
}

/** an opening balance or a correction, saved once per reference → { known: false }, { refused } or { entry } */
async function adjust(entity, identity, value) {
  return withEntity(entity, async (client) => {
    if (!(await client.query(payStore.PERSON, [entity, [value.person_id]])).rows[0]) return NOT_KNOWN;
    if (leave.isSelf(value.person_id, identity)) return fault('LEAVE_SELF_APPROVE', 403);
    await lockPerson(client, entity, value.person_id);
    if (!(await typeNamed(client, entity, value.type_key))) return fault('LEAVE_TYPE_UNKNOWN', 404);
    const saved = await client.query(
      "INSERT INTO leave_entry (entity_id, person_id, type_key, kind, minutes, effective_on, note, client_ref, recorded_by) VALUES ($1, $2, $3, 'adjustment', $4, $5, $6, $7, $8) ON CONFLICT (entity_id, client_ref) WHERE client_ref IS NOT NULL DO NOTHING RETURNING " + ENTRY,
      [entity, value.person_id, value.type_key, value.minutes, value.effective_on, value.note, value.client_ref, identity]
    );
    if (saved.rows[0]) return { entry: saved.rows[0] };
    const before = (await client.query('SELECT person_id, type_key, minutes, effective_on::text AS effective_on, note FROM leave_entry WHERE entity_id = $1 AND client_ref = $2', [entity, value.client_ref])).rows[0];
    return fault(Object.keys(before).every((name) => before[name] === value[name]) ? 'LEAVE_ADJUST_REPEAT' : 'LEAVE_REF_USED');
  });
}

module.exports = { ready, types, saveType, leaveOf, waiting, askLeave, withdraw, decide, cancel, adjust };
