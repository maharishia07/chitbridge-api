/**
 * lib/tax-number-home.js — ABN-HOME (the owner, 16 Dec 2026): the business/tax number has ONE home, Country setup. Every other door may only FILL an empty number, never overwrite one.
 * OWNER     cb-settings (the setup answers) with cb-accounting (the tax answer the books read)
 * RISK      money (a wrong registration or tax number reaches every invoice)
 * OWNS      sendsOtherNumber(entity_id, sent, { fillEmpty }) · vaultOverwritesNumber(entity_id, body): is a number sent a DIFFERENT one from the stored (as the pack writes both)
 * CALLED BY lib/tax-id-door.js homeGate through routes/entities.js (PATCH /profile) · routes/governance.js (PUT /profile/vault) · routes/integrations.js (POST /profile) · routes/till.js (POST /shop)
 * FLOW      number sent ──▶ identities.country + gstn (bound read) ──▶ profile.taxIdNormal on both ──▶ differs? ──▶ the door answers 422 TAX_NUMBER_AT_COUNTRY_SETUP
 * CARD      20-settings-governance-and-plan/country-setup
 */
'use strict';
const { boundRead } = require('./bound-read');
const profile = require('./profile');

/**
 * sendsOtherNumber(entity_id, sent, opts) → true when the number sent is a different one from the stored. With `fillEmpty` a shop that holds no number yet is not refused
 * (the move-in rule: the first number may be filled); without it any number sent that is not the stored one is refused. Text only: anything else sent is another rule's refusal.
 */
async function sendsOtherNumber(entity_id, sent, opts) {
  if (typeof sent !== 'string' || !sent.trim()) return false;
  const found = await boundRead(require('../db').query, entity_id, 'SELECT country, gstn FROM identities WHERE identity_id = $1', [entity_id]);
  const row = found.rows[0] || {};
  const held = String(row.gstn || '').trim();
  if (!held && opts && opts.fillEmpty) return false;
  return profile.taxIdNormal(row.country, sent) !== profile.taxIdNormal(row.country, held);
}
/** would this PUT /profile/vault body CHANGE the Business identity number to one that is not the stored one? (a first number into an empty column is a fill, not a change) */
async function vaultOverwritesNumber(entity_id, body) {
  if (!(await profile.vaultChangesTaxId(entity_id, body))) return false;
  const patcher = require('./vault-patch');
  const held = await profile.readVault(entity_id);
  const next = patcher.isPatchBody(body) ? patcher.applyVaultPatch(held.vault, body.patch) : profile.sanitizeVault(body.vault || body);
  return sendsOtherNumber(entity_id, profile.identityTags(next).gstin || '', { fillEmpty: true });
}

module.exports = { sendsOtherNumber, vaultOverwritesNumber };
