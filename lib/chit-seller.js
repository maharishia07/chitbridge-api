'use strict';
/**
 * lib/chit-seller.js — WHAT A NOTE NEEDS TO KNOW OF THE SELLER: country, own zone and own money (split out of lib/chit-proposal.js, ACC-636).
 * OWNER     cb-accounting
 * OWNS      sellerOf(entity_id) → { country, timezone } in one identities read · countryOf · sellerCurrency
 * RISK      plain: reads only; the currency it names is the seller's own, no figure is worked out here
 * CALLED BY lib/chit-proposal.js
 * FLOW      a note's seller (entity id) ──▶ one identities read ──▶ country, zone and money for the proposal
 * CARD      14-accounting/README
 */
const { query } = require('../db');
const log = require('./logger');
const { boundRead } = require('./bound-read'); /* SEC-198: the identities read runs under its own id's binding */

/** a business as a note needs it, in one identities read: { country (the one reader, lib/profile countryOf; null when none is stated — never assumed), timezone (as stored: free text) } */
async function sellerOf(entity_id) {
  try {
    const found = await boundRead(query, entity_id, 'SELECT country, gstn, timezone FROM identities WHERE identity_id = $1', [entity_id]);
    const row = found.rows[0] || {};
    return { country: require('./profile').countryOf({ country: row.country, gstin: row.gstn }) || null, timezone: row.timezone || null };
  } catch (e) {
    log.fellBack('chit-proposal: the seller country was not read — stated as none', e);
    return { country: null, timezone: null };
  }
}
const countryOf = async (entity_id) => (await sellerOf(entity_id)).country;

/** the seller's own money by the one resolver; null when it cannot be read */
async function sellerCurrency(entity_id) {
  try {
    return await require('./regional').currencyFor(entity_id);
  } catch (e) {
    log.fellBack('chit-proposal: the seller currency was not read — the chit’s own is used', e);
    return null;
  }
}

module.exports = { sellerOf, countryOf, sellerCurrency };
