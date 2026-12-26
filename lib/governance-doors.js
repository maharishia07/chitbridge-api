'use strict';
/*
 * lib/governance-doors.js - two doors of routes/governance.js.
 * OWNS      mayReadPassport(req, entity_id) · writeMintExceptions(client, newId, exceptions)
 * CALLED BY routes/governance.js
 * FLOW      routes/governance.js asks here ──▶ a party test on the caller's own lists, or the exceptions written with the new record
 * OWNER     cb-compliance
 * RISK      privacy: another shop's readiness is read only by a party on the caller's list
 * CARD      20-settings-governance-and-plan/governance-7-layers-govcontext
 */
const { withEntity } = require('../db');
const auth = require('../middleware/auth');

/** may this caller read that entity's readiness passport — its own, or a party on the caller's customer or supplier list (lib/books-store partyOn, the one party test) */
async function mayReadPassport(req, entity_id) {
  const callerId = auth.entityOf(req);
  if (String(callerId) === String(entity_id)) return true;
  const on = await withEntity(callerId, (db) => require('./books-store').partyOn(db, callerId, entity_id));
  return Boolean(on.customer || on.supplier);
}

async function writeMintExceptions(client, newId, exceptions) {
  await client.query(`SELECT set_config('app.current_entity', $1, true)`, [String(newId)]);
  for (const ex of exceptions) {
    await client.query(`INSERT INTO governance_exceptions (entity_id, klass, key, detail) VALUES ($1,$2,$3,$4)`, [newId, ex.klass, ex.key, ex.detail]);
  }
}

module.exports = { mayReadPassport, writeMintExceptions };
