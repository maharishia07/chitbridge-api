// @stage tested
// @stage-note the ONE transaction-scoped lock statement (PAY-FIX C3): pg_advisory_xact_lock(hashtext(key)) — tests/pay-fix.test.cjs
'use strict';
/**
 * lib/xact-lock.js — ONE HOLDER AT A TIME, UNTIL THE TRANSACTION ENDS.
 *
 * OWNS       the advisory-lock statement: SELECT pg_advisory_xact_lock(hashtext($1 || '|' || $2)) — the shop, then the key. Postgres releases it when the caller's
 *            transaction commits or rolls back — nothing here has to remember to unlock.
 * CALLED BY  lib/reward-store.lockOn (a customer's points balance) · lib/books-store.lockParty (a party's open items, C3:
 *            two payments recorded at once could both settle the same bill — the second read must wait for the first write).
 * FLOW       keys → sorted (two holders taking the same two keys never deadlock) → one statement each, on the caller's handle
 * CARD 16-finance/xact-lock
 */
/* the shop is $1 on every statement the books send (tests/books-store-sql: a second fence behind RLS) — the key is scoped to it */
const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext($1 || '|' || $2))";

/** take every key of this shop, in one order, on the caller's transaction handle — a second holder of any key waits here until the first commits */
async function lockKeys(db, entity_id, keys) {
  for (const key of keys.slice().sort()) await db.query(LOCK_SQL, [entity_id, key]);
}

/* the same key, taken only if it is free right now (BAS-X3-NONDET-1): a second holder is told at once instead of waiting inside the 15 s statement cap */
const TRY_LOCK_SQL = "SELECT pg_try_advisory_xact_lock(hashtext($1 || '|' || $2)) AS got";
/** try one key of this shop on the caller's transaction → false only when the database says another transaction holds it */
async function tryLockKey(db, entity_id, key) {
  const answer = await db.query(TRY_LOCK_SQL, [entity_id, key]);
  return !(answer.rows && answer.rows[0] && answer.rows[0].got === false); /* only an explicit false is a holder: Postgres always answers, and a stand-in database with no shape for this statement answers no row, which is not another importer */
}

module.exports = { lockKeys, tryLockKey, LOCK_SQL, TRY_LOCK_SQL };
