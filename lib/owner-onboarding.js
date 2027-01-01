'use strict';
/**
 * lib/owner-onboarding.js — WHAT A PROVEN MAILBOX SETS UP FOR AN OWNER: the sign-up evidence and guess, the constitution stamp, the default schema, the root link.
 * OWNS      keepSignupEvidence · mintConstitution · onboardOwner. Every step is best-effort: nothing here fails a sign-in.
 * CALLED BY routes/signin.js verify (a finished shop) · routes/registration-finish.js (the first time, once the shop is no longer held)
 * FLOW      onboardOwner ──▶ keepSignupEvidence ──▶ mintConstitution ──▶ default schema ──▶ root link ──▶ the constitution stamped, or null
 * CARD      18-identity-sign-in-and-access/sign-in
 * OWNER     cb-security
 * RISK      security
 */
const { query, withEntity } = require('../db');
const { boundRead } = require('./bound-read');
const log = require('./logger');

/**
 * ⭐⭐ THE GOVERNANCE LAYER THE BROWSER WORKED OUT ([REG-2]/[REG-3]) → { countryCode, currencyCode, timeZone, languages }: what the page claimed.
 * ONE gate: a refused country guess takes its money and zone with it; the zone is an IANA name, never free text.
 */
async function claimedBasics(context) {
  const { cc: countryCode, cur: currencyCode, tz: timeZone } = await require('./country-shown').guessBasics(context);
  const languages = Array.isArray(context.languages) ? context.languages.filter((lang) => /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(String(lang))).slice(0, 3) : [];
  return { countryCode, currencyCode, timeZone, languages };
}

/* ⚠️ COALESCE, NEVER OVERWRITE — this runs on every owner sign-in; a derived value fills a BLANK, never corrects a choice */
async function fillBlanks(identity, claim) {
  if (claim.countryCode || claim.currencyCode || claim.timeZone) {
    await boundRead(query, identity.identity_id, 
      `UPDATE identities
          SET country       = COALESCE(country, $2),
              currency_code = COALESCE(currency_code, $3),
              timezone      = COALESCE(timezone, $4)
        WHERE identity_id = $1`,
      [identity.identity_id, claim.countryCode, claim.currencyCode, claim.timeZone]
    );
  }
  if (claim.languages.length) {
    await boundRead(query, identity.identity_id, 
      `UPDATE identities
          SET locale_prefs = COALESCE(locale_prefs, '{}'::jsonb) || jsonb_build_object('langs_seen', $2::jsonb)
        WHERE identity_id = $1`,
      [identity.identity_id, JSON.stringify(claim.languages)]
    );
  }
}

/**
 * ⭐ GOV-SPIN: THE COUNTRY THE REGISTRANT ACCEPTED with reg-agree (the register panel sends `country_source` only then) → the accepted answer or null.
 * The server decides the source from the facts and moves the stored country only while nothing exists (acceptAtSignup) — a later sign-in
 * that sends the same keys changes nothing on a shop that trades. Its own try: a refusal here never costs the audit row.
 */
async function acceptedCountry(identity, context, agreed) {
  if (!agreed || !context.country_source) return null;
  try {
    const countrySetup = require('./country-setup');
    const atSignup = await countrySetup.atSignup();
    return await withEntity(identity.identity_id, (handle) => countrySetup.acceptAtSignup(handle, identity.identity_id, context, atSignup));
  } catch (e) {
    /* STD2: through the logger — the shop keeps the country registration stored; Country setup shows it and lets the owner correct it */
    require('./logger').warn('signin.verify: accepted country NOT recorded — the registered country stands', {
      identity_id: identity.identity_id,
      why: String(e && e.message)
    });
    return null;
  }
}

/** one evidence row. ⚠️ NO `RETURNING`, NO later UPDATE: cb_app only APPENDS here (b265, one INSERT policy), so under forced RLS both were refused (42501) and the row was lost; country_source (b383) rides in the INSERT */
async function appendEvidence(req, identity, { context, claim, agreed, source }) {
  /* ⚠️ AN UNPARSEABLE IP IS NULL, NOT AN ERROR — a proxy chain can hand over anything */
  const rawIp = require('./client-ip').clientIp(req); /* M8: the trusted-proxy rule (req.ip), never the caller-typed left end of X-Forwarded-For */
  const signupIp = /^[0-9a-fA-F:.]{3,45}$/.test(rawIp) ? rawIp : null;
  await query(
    `INSERT INTO signup_context
       (identity_id, claimed_country, claimed_currency, claimed_timezone, claimed_locale,
        claimed_languages, device, ip, user_agent, agreed_at, country_source)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11)`,
    [
      identity.identity_id,
      claim.countryCode,
      claim.currencyCode,
      claim.timeZone,
      typeof context.locale === 'string' ? context.locale.slice(0, 40) : null,
      JSON.stringify(claim.languages),
      JSON.stringify(context.device && typeof context.device === 'object' ? context.device : {}),
      signupIp,
      String(req.headers['user-agent'] || '').slice(0, 400) || null,
      agreed,
      source
    ]
  );
}

/** what the page worked out and sent, or null */
const sentContext = (req) => (req.body.context && typeof req.body.context === 'object' ? req.body.context : null);

/** the context the browser worked out: fills blanks on the shop and appends the sign-up evidence row. ⚠️ BEST-EFFORT: nothing here may fail a verification. b264 keeps the claim as an audit row. */
async function keepSignupEvidence(req, identity) {
  try {
    const context = sentContext(req);
    if (!context) return;
    const claim = await claimedBasics(context);
    await fillBlanks(identity, claim);
    const agreed = typeof req.body.agreed_at === 'string' && !isNaN(Date.parse(req.body.agreed_at)) ? req.body.agreed_at : null;
    const accepted = await acceptedCountry(identity, context, agreed);
    await appendEvidence(req, identity, { context, claim, agreed, source: accepted ? accepted.source : null });
  } catch (e) {
    /* ⚠️ STILL LOUD ON FAILURE: the sign-in continues, but a capture that drops what it captured says so */
    require('./logger').error('signup-context NOT STORED — the sign-up evidence row was lost', { identity_id: identity && identity.identity_id, code: e && e.code, why: String(e && e.message) });
  }
}

/** the constitution asked for when it is active, else the default one */
async function constitutionFor(chosen) {
  const asked = (
    await query(
      `SELECT constitution_key, version FROM constitution WHERE constitution_key = $1 AND active = true ORDER BY (is_default IS TRUE) DESC, minted_at DESC LIMIT 1`,
      [chosen]
    )
  ).rows[0];
  return asked || (await query(`SELECT constitution_key, version FROM constitution WHERE is_default = true AND active = true LIMIT 1`)).rows[0];
}

/**
 * the INSTALLATION that serves the shop's vertical (service-desk → the Mexico platform), else THIS one.
 * GOV-SPIN: else THIS installation (INSTALLATION_KEY) — a spin's shops were stamped India's platform-0;
 * and THIS installation first when it serves the vertical — platform-0 also serves 'base', and created_at alone picked it on every spin.
 */
async function installationFor(constitutionKey) {
  const ownKey = require('./country-setup').installationKey();
  try {
    const serving = await query(
      `SELECT installation_key FROM installation WHERE vertical_key = $1 AND active = true ORDER BY (installation_key = $2) DESC, created_at LIMIT 1`,
      [constitutionKey, ownKey]
    );
    if (serving.rows[0]) return serving.rows[0].installation_key;
  } catch (e) {
    require('./logger').warn('signin.verify: installation lookup failed — the shop is stamped on this installation', {
      installKey: ownKey,
      why: String(e && e.message)
    });
  }
  return ownKey;
}

/**
 * ⚠️⚠️ A SIGN-IN NEVER RE-STAMPS A SHOP'S CONSTITUTION (T3-FIXES, SIGNIN-CONST). This runs on EVERY owner verify, and a
 * plain sign-in names no constitution — so it fell to 'base' and a pharma shop was re-stamped base each morning.
 * The stamp moves only when THIS request named the constitution it got ($5); otherwise an existing row is refreshed
 * (version, installation) only while it is already on the same constitution — a different key is kept as chosen.
 */
async function stampGovernance(identity, chosenRow, installKey, named) {
  return withEntity(identity.identity_id, (handle) =>
    handle.query(
      `INSERT INTO entity_governance (entity_id, constitution_key, constitution_version, installation_key) VALUES ($1,$2,$3,$4)
     ON CONFLICT (entity_id) DO UPDATE SET constitution_key = EXCLUDED.constitution_key, constitution_version = EXCLUDED.constitution_version, installation_key = EXCLUDED.installation_key, minted_at = now()
     WHERE $5::boolean OR entity_governance.constitution_key = EXCLUDED.constitution_key`,
      [identity.identity_id, chosenRow.constitution_key, chosenRow.version, installKey, named]
    )
  );
}

/** the governance stamp on the chosen vertical (else the default) → the constitution stamped, or null. BEST-EFFORT — can never fail verification. */
async function mintConstitution(req, identity) {
  try {
    const asked = typeof req.body.constitution === 'string' ? req.body.constitution.trim() : ''; /* anything that is not a text names no constitution: the default stands */
    const chosenRow = await constitutionFor(asked || 'base');
    if (!chosenRow) return null;
    const installKey = await installationFor(chosenRow.constitution_key);
    const named = asked === chosenRow.constitution_key; /* "named" is the constitution actually found, not the default it fell back to */
    const stamped = await stampGovernance(identity, chosenRow, installKey, named);
    if (stamped && stamped.rowCount === 0) {
      require('./logger').info('signin.verify: the shop keeps its own constitution — a sign-in does not re-stamp it', {
        entity: identity.identity_id,
        offered: chosenRow.constitution_key
      });
      return null;
    }
    const minted = require('./versionref').format(chosenRow.constitution_key, chosenRow.version);
    log.info('Entity minted', { entity: identity.identity_id, constitution: minted, installation: installKey });
    return minted;
  } catch (e) {
    log.warn('entity auto-mint skipped', { why: String((e && e.message) || e) });
    return null;
  }
}

/** the owner's onboarding that rides a proof → the constitution stamped, or null */
async function onboardOwner(req, identity) {
  await keepSignupEvidence(req, identity);
  const mintedConstitution = await mintConstitution(req, identity);

  // BOOTSTRAP the default schema so catalogue/compose works at once. Non-fatal.
  try {
    await require('./schema-bootstrap').ensureDefaultSchema(identity.identity_id);
  } catch (e) {
    log.fellBack('signin verify: the helper failed — carried on without it', e);
  }

  /* CONNECT to this deployment's root (lib/rootlink.js) — inert without PLATFORM_ROOT_ENTITY, and never fails verification */
  try {
    await require('./rootlink').connect(identity.identity_id, req.id);
  } catch (e) {
    log.warn('root link skipped', { why: String((e && e.message) || e) });
  }
  return mintedConstitution;
}

module.exports = { keepSignupEvidence, mintConstitution, onboardOwner };
