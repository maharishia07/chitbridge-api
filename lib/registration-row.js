'use strict';
/**
 * @stage tested
 * lib/registration-row.js — the ONE INSERT of a new business's identity row, built for whoever runs it (the register door on the pool, or a writer inside its own transaction).
 * OWNER     cb-security
 * RISK      security
 * OWNS      registrationRow(fixed, { mark, guess, status }) → { sql, args }
 * CALLED BY routes/entities.js registerNew (status 'pending', the default).
 * CARD      18-identity-sign-in-and-access/sign-in
 * ⚠️ The column list is the fixed seven plus only what is known (population, currency, time zone); country is named even when NULL, never a default.
 */
const schema = require('./schema'); // b176 — never name a column from an unrun migration

/* [column, value] beyond the fixed seven (country among them, NULL when no guess), each named only when known */
async function extraColumns(mark, guess) {
  const more = [];
  if (mark.population !== null) more.push(['population', mark.population]);
  if (guess && guess.currency) more.push(['currency_code', guess.currency]);
  if (guess && guess.timezone && (await schema.hasColumn('identities', 'timezone'))) more.push(['timezone', guess.timezone]);
  return more;
}

/**
 * registrationRow(fixed, { mark, guess, status }) → the INSERT and its arguments. fixed = [identity_id, bridge_id, display_name, email, user_id, entity_kind, country].
 * status is 'pending' (a new sign-up, unproven mailbox) or 'active' (the mailbox was proven by a code before the row is made); nothing else is accepted.
 */
async function registrationRow(fixed, { mark, guess, status }) {
  const more = await extraColumns(mark, guess);
  const state = status === 'active' ? "'active'" : "'pending'";
  const sql =
    `INSERT INTO identities (identity_id, bridge_id, display_name, email, identity_type, status, user_id, entity_kind, country` +
    more.map(([column]) => ', ' + column).join('') +
    `) VALUES ($1, $2, $3, $4, 'entity', ` + state + `, $5, $6, $7` +
    more.map((_, index) => ', $' + (index + 8)).join('') +
    ')';
  return { sql, args: fixed.concat(more.map(([, value]) => value)) };
}

module.exports = { registrationRow };
