'use strict';
/**
 * @stage tested
 * lib/entities-profile-save.js — PATCH /api/entities/profile in steps: who may change what, the handle, the dispute handler, the currency, the tax number, the row, then the optional columns one by one
 * OWNER     cb-platform
 * RISK      plain
 * OWNS      saveProfile(req, writers) → null (saved) or the refusal to answer with · each step is one small function that returns a refusal or null
 * CALLED BY routes/entities.js (PATCH /profile)
 * FLOW      handleEntityOnly → handleStep → disputeHandlerRefusal → currencyStep → taxNumberStep → writeProfileRow → storefront → ui_prefs → catalogue visibility (cap, identities, entity_schemas)
 * CARD      19-onboarding-and-shop-setup/entity-kind-constitution-vertical-plan-type
 */
/**
 * Lifted out of routes/entities.js with NO change of behaviour: the same checks in the same order, the same statements, the same refusals. A step returns what the route used to hand to
 * problem(req, res, …) (so the route does the one answering), or null to go on (tests/api-problem-entities.test.cjs replays it against a golden of answers and SQL).
 */
const { frag } = require('./sql-frag');
const { query, queryAs } = require('../db');
const log = require('./logger');
const auth = require('../middleware/auth');
const contract = require('./entities-contract');
const visibilityCap = require('./visibility-cap');
const handleLib = require('./handle');
const signinLookup = require('./signin-lookup');
const { boundRead } = require('./bound-read');
const { currencyRefusal } = require('./govresolve');
const { MERGE_PATCH_SQL, loginKeyFault } = require('./entities-prefs');

const { failed } = contract;
const isActor = (req) => req.identity.identity_type === 'actor';
const sent = (value) => value !== undefined && String(value).trim() !== '';

/** a co-assist may not set the shop's login handle (the user id is the entity's own) */
function handleEntityOnly(req) {
  if (isActor(req) && sent(req.body.user_id)) return { status: 403, ...contract.words.userIdEntityOnly() };
  return null;
}

/** the handle once set is fixed; a new one must be well formed and free: { refusal } or { userId } (null = leave it alone) */
async function handleStep(req, id) {
  if (!sent(req.body.user_id)) return { userId: null };
  const current = await boundRead(query, id, 'SELECT user_id FROM identities WHERE identity_id = $1', [id]);
  const existing = current.rows[0] && current.rows[0].user_id;
  const verdict = handleLib.checkRoot(req.body.user_id);
  if (existing) {
    if (verdict.value !== String(existing).toLowerCase()) return { refusal: { status: 409, ...contract.words.userIdFixed(existing) } };
    return { userId: null };
  }
  if (!verdict.ok) return { refusal: { status: 400, ...contract.words.userIdInvalid(verdict.reason) } };
  const taken = (await signinLookup.candidates(query, 'handle', verdict.value)).filter((holder) => holder.identity_id !== id); // SEC-184: the one pre-binding reader
  if (taken.length) return { refusal: { status: 409, ...contract.words.userIdTaken(verdict.value) } };
  return { userId: verdict.value }; // lowercase: the uniqueness index is on lower(user_id)
}

/** the dispute handler must be one of the shop's own actors, never an arbitrary identity */
async function disputeHandlerRefusal(id, handler) {
  if (!handler) return null;
  const ok = await query(`SELECT 1 FROM identities WHERE identity_id=$1 AND identity_type='actor' AND parent_entity_id=$2`, [handler, id]);
  return ok.rows.length ? null : { status: 400, ...contract.words.badHandler() };
}

/**
 * ⭐⭐ THE REGION BOUNDS THE SET; THE ENTITY PICKS ONE FROM IT. Athi, 2026-08-20: *"under region there can
 * be MULTIPLE currencies, one of the currency will be chosen."*
 *
 * ⚠️ SO IT IS VALIDATED HERE, NOT WITH AN ENUM. An isIn([...]) in the validator would freeze the list in
 * the route, and the whole point is that the CONSTITUTION decides it. A currency outside the envelope is
 * refused with the permitted set named, so the answer is actionable rather than "invalid".
 */
/**
 * ⚠⚠ AND ONLY AN ENTITY MAY SET IT — the same hole as user_id, found the same way. This route writes
 * `req.identity.identity_id`, the CALLER'S row, so a co-assist submitting a currency wrote it onto their
 * own actor record where nothing reads it: the screen said saved and the business kept its old currency.
 * Silent and wrong is worse than refused.
 *
 * ⭐ Athi's rule, 2026-08-20: *"the access the employee cannot change — it should be done by entity."*
 * A trading currency is a fact about the business that every counterparty reads off a price.
 */
/** a co-assist may not choose the currency; the owner's must pass the ONE answerer: { refusal } or { currency } (upper case, or null when none was sent) */
async function currencyStep(req, id) {
  if (isActor(req) && req.body.currency_code !== undefined) return { refusal: { status: 403, ...contract.words.currencyEntityOnly() } };
  if (!req.body.currency_code) return { currency: null };
  /* ⚠️ ONE ANSWERER — see lib/govresolve.currencyRefusal. The envelope check used to be written out here,
     and the SECOND place that sets this column (network-design/build) was added without it. */
  const refusal = await currencyRefusal(id, req.body.currency_code);
  if (refusal) return { refusal: { status: refusal.code === 'CURRENCY_MALFORMED' ? 400 : 422, ...contract.words.currencyRefused(refusal) } };
  return { currency: `${req.body.currency_code}`.toUpperCase() };
}

/* ⭐ T2-POLICY (SET4): the tax number and address through the ONE writer's fragment (profile.shopIdentitySql), in this statement —
   only what was sent (an absent or empty field leaves the column alone, as COALESCE did). The number is checked against the
   shop's pack first (the country read only when a number was sent). */
/** the tax number is checked against the shop's pack first (the country is read only when a number was sent); the address rides the one writer's fragment */
async function taxNumberStep(req, id) {
  const idFields = {};
  if (req.body.gstn && (await require('./tax-number-home').sendsOtherNumber(id, req.body.gstn))) return { refusal: { status: 422, ...contract.words.taxNumberAtCountrySetup() } }; /* ABN-HOME */
  if (req.body.address) idFields.address = req.body.address;
  return { idSql: require('./profile').shopIdentitySql(idFields, 10) };
}

/** a column saved on its own so a normal profile save works before its migration: a failed write is logged and carried past */
async function writeOptional(sql, params) {
  try {
    await query(sql, params);
  } catch (err) {
    log.fellBack('entities: the write failed — carried on without it', err);
  }
}

/** b77 (self-healing): storefront access saved separately so a normal profile save works even before b77 is applied */
async function saveStorefront(req, id) {
  if (!req.body.storefront_access) return;
  await writeOptional('UPDATE identities SET storefront_access=$1 WHERE identity_id=$2', [req.body.storefront_access, id]);
}

/* ui_prefs — the business's own UI choices (which product rows show, appearance). MERGED, never replaced, so two
   screens saving two keys do not erase each other. Guarded by the column probe: b166 may not have run. */
/** ui_prefs MERGED, never replaced: a null value removes its key (RFC 7386), an absent key is untouched; guarded by the column probe */
async function saveUiPrefs(req, id) {
  const sentPrefs = req.body.ui_prefs;
  if (!(sentPrefs && typeof sentPrefs === 'object' && !Array.isArray(sentPrefs))) return;
  const kept = {},
    dropped = [];
  for (const [key, value] of Object.entries(sentPrefs)) {
    if (value === null) dropped.push(key);
    else kept[key] = value;
  }
  try {
    if (await require('./schema').hasColumn('identities', 'ui_prefs'))
      await query(`UPDATE identities SET ui_prefs = ${frag(MERGE_PATCH_SQL('ui_prefs'))} WHERE identity_id=$2`, [JSON.stringify(kept), id, dropped]);
  } catch (err) {
    log.fellBack('entities: the write failed — carried on without it', err);
  }
}

// b114 (self-healing): CATALOGUE VISIBILITY — publishing is an explicit act. Whitelisted, never free text, and
// saved separately so a normal profile save still works before b114 is applied.
// ── PUBLISHING IS A CHOICE, BOUNDED BY A CAP (2026-08-06) ────────────────────────────────────────────────
// Athi: "even a private catalogue can be made public — how do we protect one, say it is done from the
// networking side? The entity should be private, not public."
//
// Until now this was a whitelist and a write: no plan check, no operator check. `assertPublicAllowed()` had
// sat in routes/governance.js since it was written, exported, with zero callers and a comment saying "not
// wired yet". The cap is now resolved from the OPERATOR's provisioning (params_override.caps) and then the
// plan, and a refusal names who refused — an unattributable refusal reads as a bug.
/**
 * ⚠️ THIS `catch` USED TO SWALLOW EVERYTHING, and it cost twenty minutes and hid my own mistake.
 *
 * b114 added `CHECK (catalogue_visibility IN ('public','private'))`. When `network` was introduced, the
 * UPDATE started failing on that constraint — and the bare catch ate it, so the API answered
 * `200 {"message":"Profile updated"}` while nothing was written. The write path looked correct, the read
 * path looked correct, and the value never moved. Exactly the shape this codebase keeps producing:
 * something reports success and the outcome is absent.
 *
 * The catch exists for ONE legitimate reason — self-healing when b114 has not been applied and the column
 * does not exist (42703). That case, and only that case, stays silent.
 */
/** the identities write of the catalogue visibility: nothing to do before b114 (42703), a CHECK failure is a 409, anything else is the fault */
async function writeVisibility(req, id) {
  try {
    await query('UPDATE identities SET catalogue_visibility=$1 WHERE identity_id=$2', [req.body.catalogue_visibility, id]);
  } catch (err) {
    if (err && err.code === '42703') return null; /* pre-b114: no column yet — genuinely nothing to do */
    if (err && err.code === '23514') return { status: 409, ...contract.words.visibilityNotMigrated(req.body.catalogue_visibility) };
    return failed(err, req, 'Not stored');
  }
  return null;
}

/**
 * ⭐⭐ AND THE SAME ANSWER ON THE SCHEMA — without this, TURNING YOUR SHOP PUBLIC DID NOT MAKE IT PUBLIC.
 *
 * There are two visibility fields and the storefront reads the OTHER one:
 *   · `identities.catalogue_visibility` — what the owner chooses here, and the b114 gate
 *   · `entity_schemas.visibility`       — what `buildPublicView()` actually requires, and what the b49
 *                                          RLS policy on catalogue_items keys off
 *
 * ⚠️ THE SECOND ONE WAS A SNAPSHOT TAKEN AT REGISTRATION AND NEVER UPDATED AGAIN.
 * `schema-bootstrap.ensureDefaultSchema()` derives it from whatever the entity had declared at the moment
 * the schema was created — and it is called from inside REGISTRATION (this file, ~line 249), before the
 * owner has had any chance to choose. So `declared` is still the default and every entity onboarded
 * through the current flow got a PRIVATE schema, permanently.
 *
 * ⚠️ NOTHING IN THE FRONT END EVER CALLED `PATCH /api/schemas/visibility` — the route that would have
 * fixed it exists and had no caller anywhere in the app. Measured 2026-08-18: a fresh entity with
 * catalogue_visibility='public', a catalogue face and a product answered 404 on /api/catalogue/:bridge to
 * an anonymous visitor, to a buyer, AND to its own owner. `alpha` and `gamma` work only because their
 * schemas happened to be created public by an earlier path.
 *
 * ⚠️ THIS RELAXES VISIBILITY, WHICH IS WHY IT WAITED FOR ATHI'S EXPLICIT YES (2026-08-18) rather than
 * being slipped in with the diagnosis. It runs only AFTER `visibilityCap.check` has approved the value,
 * so a plan or operator cap still refuses first and this cannot widen anything the cap denied.
 *
 * ⚠️ THE MAPPING IS SHARED WITH schema-bootstrap, not re-invented: `network` counts as open here because
 * b114 decides WHO may read it, and a network-only warehouse its own siblings cannot see is not
 * protected, it is broken. Two places deciding this differently is the bug one layer down.
 *
 * ⭐⭐ AND IT USED TO BE A COPY — the line below was the same expression written out a second time, with
 * a comment saying it had been copied deliberately. A copy that KNOWS it is a copy is still a copy: the
 * comment travels with the code that was right on the day, and nothing makes the other one follow. This
 * bug already exists one layer down (two columns for one fact); duplicating its rule was the same
 * mistake in miniature. `schemaVisibilityFor` is now the only place that decides.
 */
/** the same answer on the schema the storefront reads: an entity with no default schema yet is not an error */
async function writeSchemaVisibility(req, id) {
  const { schemaVisibilityFor } = require('./schema-bootstrap');
  const schemaVisibility = schemaVisibilityFor(req.body.catalogue_visibility);
  try {
    await queryAs(id, /* SEC-75: this shop's own default schema, bound to the shop */
      `UPDATE entity_schemas SET visibility = $1
              WHERE entity_id = $2 AND status = 'active' AND is_default = true`,
      [schemaVisibility, id]
    );
  } catch (err) {
    /* An entity with no default schema yet is not an error — it gets one at first use, and
       ensureDefaultSchema will then read the value we just wrote above. Anything else is worth surfacing:
       silently swallowing it is exactly how the identities write hid its own failure for twenty minutes. */
    if (err && (err.code === '42703' || err.code === '42P01')) return null; /* pre-migration column/table — nothing to do */
    return failed(err, req, 'Not stored');
  }
  return null;
}

/** publishing is a choice bounded by a cap: the cap refuses first, then the identities write, then the schema */
async function visibilityStep(req, id, writers) {
  if (!['public', 'private', 'network'].includes(req.body.catalogue_visibility)) return null;
  const capInfo = await writers.visibilityCapFor(id);
  const verdict = visibilityCap.check(req.body.catalogue_visibility, capInfo);
  if (!verdict.ok) return { status: verdict.status, ...contract.words.visibilityCapped(verdict, capInfo.by) };
  const refused = await writeVisibility(req, id);
  return refused || (await writeSchemaVisibility(req, id));
}

/** the steps up to the profile row: handle, dispute handler, currency, tax number; { refusal } or what the row write needs */
async function readyToWrite(req, id) {
  const handle = await handleStep(req, id);
  if (handle.refusal) return handle;
  const handler = req.body.dispute_handler_actor_id || null;
  const handlerRefused = await disputeHandlerRefusal(id, handler);
  if (handlerRefused) return { refusal: handlerRefused };
  const currency = await currencyStep(req, id);
  if (currency.refusal) return currency;
  const taxStep = await taxNumberStep(req, id);
  if (taxStep.refusal) return taxStep;
  return { userId: handle.userId, handler, currency: currency.currency, idSql: taxStep.idSql };
}

/* ⚠️ THE SHOP'S ROW, never the caller's (T3-FIXES, CAT-FIX1): a co-assist's name/address/GSTIN save landed on its own actor
   row, where nothing reads it, and the screen said saved. entityOf = parent for a co-assist, itself for the owner. */
/** a login's own choices (start page, Network view) are refused here, before anything is written: this door writes the shop's row */
function loginKeyStep(req) {
  const sent = req.body.ui_prefs;
  const fault = sent && typeof sent === 'object' ? loginKeyFault(sent, true) : null;
  return fault ? { status: 400, ...contract.words.badPreference(fault) } : null;
}

/** PATCH /profile: null when saved, else the refusal to answer with */
async function saveProfile(req, writers) {
  const id = auth.entityOf(req);
  const early = handleEntityOnly(req) || loginKeyStep(req);
  if (early) return early;
  const ready = await readyToWrite(req, id);
  if (ready.refusal) return ready.refusal;
  const locked = await writers.writeProfileRow({ shop: id, body: req.body, userId: ready.userId, handler: ready.handler, currency: ready.currency, idSql: ready.idSql });
  if (locked) return { status: locked.status, ...contract.words.currencyLocked(locked) };
  await saveStorefront(req, id);
  await saveUiPrefs(req, id);
  return visibilityStep(req, id, writers);
}

module.exports = { saveProfile, handleEntityOnly };
