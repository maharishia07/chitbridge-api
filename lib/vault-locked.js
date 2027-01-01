/**
 * lib/vault-locked.js — one writer's turn on the vault: lock, read STRICTLY, change, store, and keep the history, all on ONE transaction.
 * OWNER     cb-settings
 * RISK      personal-data
 * OWNS      changeVaultLocked(entity, by, change) — change(vault, db) returns { vault, answer }; a thrown refusal writes nothing
 * CALLED BY lib/bank-accounts.js
 * FLOW      lock 'bank-accounts' ──▶ row made if absent, then FOR UPDATE ──▶ decryptVaultStrict (cannot be opened = refused, nothing written) ──▶ change ──▶ encrypt, store, bank-history
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 */
'use strict';
const { withEntity } = require('../db');
const vaultcrypto = require('./vaultcrypto');

const UNREADABLE = 'The saved bank details could not be read. Nothing was changed. Try again shortly.';
const unreadable = (failure) => {
  require('./logger').fellBack('vault-locked: the held vault could not be opened — nothing written', failure);
  return Object.assign(new Error(UNREADABLE), { code: 'BANK_DETAILS_UNREADABLE', status: 503 });
};

/** the held sections, or a refusal: never an empty set in place of one that could not be opened */
function opened(stored) {
  try {
    return require('./profile').sanitizeVault(vaultcrypto.decryptVaultStrict(stored || null));
  } catch (failure) {
    throw unreadable(failure);
  }
}

/** one locked change of the shop's vault → the change's own answer */
async function changeVaultLocked(entity, by, change) {
  return withEntity(entity, async (db) => {
    await require('./xact-lock').lockKeys(db, entity, ['bank-accounts']);
    await db.query('INSERT INTO entity_profile (entity_id) VALUES ($1) ON CONFLICT (entity_id) DO NOTHING', [entity]);
    const held = await db.query('SELECT vault FROM entity_profile WHERE entity_id = $1 FOR UPDATE', [entity]);
    const before = opened(held.rows[0] && held.rows[0].vault);
    const made = await change(JSON.parse(JSON.stringify(before)), db);
    if (!made.vault) return made.answer;
    const next = require('./profile').sanitizeVault(made.vault);
    await db.query('UPDATE entity_profile SET vault = $2, updated_at = now() WHERE entity_id = $1', [entity, JSON.stringify(vaultcrypto.encryptVault(next))]);
    const history = require('./bank-history');
    await history.write(db, entity, by, history.changes(before, next));
    return made.answer;
  });
}

module.exports = { changeVaultLocked, opened };
