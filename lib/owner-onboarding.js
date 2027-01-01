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

/** the context the browser worked out: fills blanks on the shop and appends the sign-up evidence row */
async function keepSignupEvidence(req, identity) {
  /**
   * ⭐⭐ THE GOVERNANCE LAYER THE BROWSER WORKED OUT ([REG-2]/[REG-3]). ⚠️ COALESCE, NEVER OVERWRITE — this runs on every
   * owner sign-in; a derived value fills a BLANK, never corrects a choice. ⚠️ BEST-EFFORT: nothing here may fail a
   * verification. The IP is read here because here is the only place it exists. b264 keeps the claim as an audit row.
   */
  try {
    const ctx = req.body.context && typeof req.body.context === 'object' ? req.body.context : null;
    if (ctx) {
      const { cc, cur, tz } = await require('./country-shown').guessBasics(ctx); /* ONE gate: a refused country guess takes its money and zone with it; the zone is an IANA name, never free text */
      const langs = Array.isArray(ctx.languages) ? ctx.languages.filter((lang) => /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(String(lang))).slice(0, 3) : [];
      if (cc || cur || tz) {
        await boundRead(query, identity.identity_id, 
          `UPDATE identities
              SET country       = COALESCE(country, $2),
                  currency_code = COALESCE(currency_code, $3),
                  timezone      = COALESCE(timezone, $4)
            WHERE identity_id = $1`,
          [identity.identity_id, cc, cur, tz]
        );
      }
      if (langs.length) {
        await boundRead(query, identity.identity_id, 
          `UPDATE identities
              SET locale_prefs = COALESCE(locale_prefs, '{}'::jsonb) || jsonb_build_object('langs_seen', $2::jsonb)
            WHERE identity_id = $1`,
          [identity.identity_id, JSON.stringify(langs)]
        );
      }
      /* ⚠️ AN UNPARSEABLE IP IS NULL, NOT AN ERROR — a proxy chain can hand over anything */
      const rawIp = require('./client-ip').clientIp(req); /* M8: the trusted-proxy rule (req.ip), never the caller-typed left end of X-Forwarded-For */
      const signupIp = /^[0-9a-fA-F:.]{3,45}$/.test(rawIp) ? rawIp : null;
      const agreed = typeof req.body.agreed_at === 'string' && !isNaN(Date.parse(req.body.agreed_at)) ? req.body.agreed_at : null;
      /**
       * ⭐ GOV-SPIN: THE COUNTRY THE REGISTRANT ACCEPTED with reg-agree (the register panel sends `country_source` only then). The server
       * decides the source from the facts and moves the stored country only while nothing exists (CS.acceptAtSignup) — a later sign-in
       * that sends the same keys changes nothing on a shop that trades. Its own try: a refusal here never costs the audit row below.
       */
      let accepted = null;
      if (agreed && ctx.country_source) {
        try {
          const CS = require('./country-setup');
          const at = await CS.atSignup();
          accepted = await withEntity(identity.identity_id, (h) => CS.acceptAtSignup(h, identity.identity_id, ctx, at));
        } catch (e) {
          /* STD2: through the logger — the shop keeps the country registration stored; Country setup shows it and lets the owner correct it */
          require('./logger').warn('signin.verify: accepted country NOT recorded — the registered country stands', {
            identity_id: identity.identity_id,
            why: String(e && e.message)
          });
        }
      }
      /* ⚠️ NO `RETURNING`, NO later UPDATE: cb_app only APPENDS here (b265, one INSERT policy), so under forced RLS both were refused (42501) and the row was lost; country_source (b383) rides in the INSERT */
      await query(
        `INSERT INTO signup_context
           (identity_id, claimed_country, claimed_currency, claimed_timezone, claimed_locale,
            claimed_languages, device, ip, user_agent, agreed_at, country_source)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11)`,
        [
          identity.identity_id,
          cc,
          cur,
          tz,
          typeof ctx.locale === 'string' ? ctx.locale.slice(0, 40) : null,
          JSON.stringify(langs),
          JSON.stringify(ctx.device && typeof ctx.device === 'object' ? ctx.device : {}),
          signupIp,
          String(req.headers['user-agent'] || '').slice(0, 400) || null,
          agreed,
          accepted ? accepted.source : null
        ]
      );
    }
  } catch (e) {
    /* ⚠️ STILL LOUD ON FAILURE: the sign-in continues, but a capture that drops what it captured says so */
    require('./logger').error('signup-context NOT STORED — the sign-up evidence row was lost', { identity_id: identity && identity.identity_id, code: e && e.code, why: String(e && e.message) });
  }
}

/** the governance stamp on the chosen vertical (else the default) → the constitution stamped, or null */
async function mintConstitution(req, identity) {
  let mintedConstitution = null;
  // AUTO-MINT the governance stamp onto the CHOSEN vertical (else the default). BEST-EFFORT — can never fail verification.
  try {
    const chosen = (req.body.constitution && String(req.body.constitution).trim()) || 'base';
    let c = (
      await query(
        `SELECT constitution_key, version FROM constitution WHERE constitution_key = $1 AND active = true ORDER BY (is_default IS TRUE) DESC, minted_at DESC LIMIT 1`,
        [chosen]
      )
    ).rows[0];
    if (!c) c = (await query(`SELECT constitution_key, version FROM constitution WHERE is_default = true AND active = true LIMIT 1`)).rows[0];
    if (c) {
      // place the entity on the INSTALLATION that serves its vertical (service-desk → the Mexico platform), else default
      /* GOV-SPIN: else THIS installation (INSTALLATION_KEY) — a spin's shops were stamped India's platform-0 */
      let installKey = require('./country-setup').installationKey();
      /* …and THIS installation first when it serves the vertical — platform-0 also serves 'base', and created_at alone picked it on every spin */
      try {
        const installationRow = await query(
          `SELECT installation_key FROM installation WHERE vertical_key = $1 AND active = true ORDER BY (installation_key = $2) DESC, created_at LIMIT 1`,
          [c.constitution_key, installKey]
        );
        if (installationRow.rows[0]) installKey = installationRow.rows[0].installation_key;
      } catch (e) {
        require('./logger').warn('signin.verify: installation lookup failed — the shop is stamped on this installation', {
          installKey,
          why: String(e && e.message)
        });
      }
      /**
       * ⚠️⚠️ A SIGN-IN NEVER RE-STAMPS A SHOP'S CONSTITUTION (T3-FIXES, SIGNIN-CONST). This runs on EVERY owner verify, and a
       * plain sign-in names no constitution — so `chosen` fell to 'base' and a pharma shop was re-stamped base each morning.
       * The stamp moves only when THIS request named the constitution it got ($5); otherwise an existing row is refreshed
       * (version, installation) only while it is already on the same constitution — a different key is kept as chosen.
       */
      const named = !!(req.body.constitution && String(req.body.constitution).trim() === c.constitution_key);
      const st = await withEntity(identity.identity_id, (cl) =>
        cl.query(
          `INSERT INTO entity_governance (entity_id, constitution_key, constitution_version, installation_key) VALUES ($1,$2,$3,$4)
         ON CONFLICT (entity_id) DO UPDATE SET constitution_key = EXCLUDED.constitution_key, constitution_version = EXCLUDED.constitution_version, installation_key = EXCLUDED.installation_key, minted_at = now()
         WHERE $5::boolean OR entity_governance.constitution_key = EXCLUDED.constitution_key`,
          [identity.identity_id, c.constitution_key, c.version, installKey, named]
        )
      );
      if (st && st.rowCount === 0) {
        require('./logger').info('signin.verify: the shop keeps its own constitution — a sign-in does not re-stamp it', {
          entity: identity.identity_id,
          offered: c.constitution_key
        });
      } else {
        mintedConstitution = require('./versionref').format(c.constitution_key, c.version);
        log.info('Entity minted', { entity: identity.identity_id, constitution: mintedConstitution, installation: installKey });
      }
    }
  } catch (e) {
    log.warn('entity auto-mint skipped', { why: String((e && e.message) || e) });
  }
  return mintedConstitution;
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
