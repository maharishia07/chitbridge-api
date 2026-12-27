'use strict';
/**
 * @stage tested
 * lib/signup-context.js — the ONE write of the sign-up evidence row (what the browser claimed, when the terms were agreed): append only.
 * OWNER     cb-security
 * RISK      security
 * OWNS      insertSignupContext(query, row)
 * CALLED BY routes/signin.js (verify, the first sign-in; inside its own try, a failed row never refuses a sign-in).
 * CARD      18-identity-sign-in-and-access/sign-in
 */

/** insertSignupContext(query, row) → the one row. row = { identity_id, country, currency, timezone, locale, languages, device, ip, user_agent, agreed_at, country_source } */
async function insertSignupContext(query, row) {
  /* ⚠️ NO `RETURNING`, NO later UPDATE: cb_app only APPENDS here (b265, one INSERT policy), so under forced RLS both were refused (42501) and the row was lost; country_source (b383) rides in the INSERT */
  await query(
    `INSERT INTO signup_context
       (identity_id, claimed_country, claimed_currency, claimed_timezone, claimed_locale,
        claimed_languages, device, ip, user_agent, agreed_at, country_source)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11)`,
    [
      row.identity_id,
      row.country,
      row.currency,
      row.timezone,
      row.locale,
      JSON.stringify(row.languages || []),
      JSON.stringify(row.device || {}),
      row.ip,
      row.user_agent,
      row.agreed_at,
      row.country_source
    ]
  );
}

module.exports = { insertSignupContext };
