// routes/entities.js — the entity door: sign-up and sign-in, search, the profile, policy, preferences, routing, populations, the platform report, erasure.   CARD 28-platform-and-operations/entities-routes
// OWNS      every route under /api/entities (25): register · verify · constitutions · search · header · sides · me · policy · prefs · exposure · profile · routing · populations · usage · mis · entitlements · erase.
// CALLED BY server.js (app.use('/api/entities')) · the web's sign-in, Settings, Platform and shell header · tools/api-register.cjs · tests/api-problem-entities.test.cjs.
// FLOW      path guards (uuidParam id · textParam code) → auth → platform door (root | platform) → schemaValidate (lib/entities-contract.js) → withEntity (the caller's own entity) → the lib that owns the data (profile · policy · entity-header · sides) → { ok, data } | problem()
const { frag } = require('../lib/sql-frag'); /* a built SQL fragment is marked; a value is a $n parameter */
const versionref = require('../lib/versionref');
const express = require('express');
const router = express.Router();
const { body } = require('express-validator');
const { v4: uuidv4 } = require('uuid');
const visibilityCap = require('../lib/visibility-cap'); // a choice, bounded by a cap
const { query, withEntity } = require('../db');
const log = require('../lib/logger');
const { validate, validateAsProblem, schemaValidate, sanitise } = require('../middleware/validate');
const auth = require('../middleware/auth');
const { PREF_SETS, MERGE_PATCH_SQL, prefPatch, prefSetOf } = require('../lib/entities-prefs'); // the person's preference sets (locale, ui)
const { problem, uuidParam, textParam, softFault } = require('../lib/problem');
const { UUID } = require('../lib/namedentity'); // the one uuid shape // API-STANDARD S1: the one error writer; each answer's old body is frozen in docs/contracts/api-legacy.json
const signinLookup = require('../lib/signin-lookup'); // SEC-184: the one pre-binding reader of identities (ops.signin_candidates)
const { isTriggerRefusal } = require('../lib/knownerr'); // SEC-94: only a trigger's own sentence is said; any other CHECK violation is a fault
const shopActors = require('../lib/shop-actors'); // SEC-103: actorOwned — an assignee is looked up under the caller's shop before it is stored
const folderViews = require('../lib/folder-views'); // SEC-100: folderOwned — a folder id is looked up under the caller's shop before it is stored
const { declaresStatuses } = require('../lib/contract-kit'); // a gate that refuses nothing and says which statuses a call under it can answer
const { VERIFY_REFUSALS } = require('../lib/signin-contract');
const taxIdDoor = require('../lib/tax-id-door'); // CTR-182: only the owner changes the shop's tax number
const entitiesMeRead = require('../lib/entities-me-read'); /* GET /me, built in sections */
const entitiesProfileSave = require('../lib/entities-profile-save'); /* PATCH /profile, in steps */
const entitiesMis = require('../lib/entities-mis'); /* GET /mis, built in sections */
const contract = require('../lib/entities-contract'); // the contract (each route's operation) and the words of a refusal
const { failed } = contract;

/* K-1 (API-10): an address that names no business or population is answered as one that is unknown, before the database turns it into a 500 */
router.param('id', uuidParam(contract.words.identityUnknown));
const populationCode = (req) => String(req.params.code || '').trim().toLowerCase(); /* the code as a population is stored: trimmed, lower case */
router.param('code', textParam((req) => ({ status: 404, ...contract.words.noSuchPopulation(populationCode(req)) })));

/** the schema check of one route, to spread after its gates (lib/entities-contract.js): a body that is not an object is refused 400 in the chains' own "Validation failed" body; a route with no input has none */
const checked = (route) => {
  const operation = contract.entities.operationFor(route);
  return operation.parameters || operation.requestBody ? [schemaValidate(operation, contract.optionsFor(route))] : [];
};
/** the platform doors as gates in front of a handler (they answer a Problem themselves and say which statuses they add): the root of the deployment, and the platform role */
const rootGate = Object.assign((req, res, next) => (require('../lib/platformroot').refuseUnlessRoot(req, res) ? next() : undefined), { addsStatuses: [403, 404] });
function platformGate(req, res, next) {
  if (require('../lib/platformroot').refuseUnlessPlatform(req, res)) next();
}
const { sendOtpEmail } = require('../lib/notify'); // shared OTP email sender (F2 — extracted from here)
const { setupReady, FIRM_VERTICAL } = require('../lib/govresolve'); // resolve the entity's governance from attributes

// ⚠️ ONE generator (lib/bridgeid.js). This was SIX copies and the CSPRNG hardening reached only one of them —
//    not this one, which is where every entity's bridge id is minted. Same call site, now a strong PRNG.
const generateBridgeId = require('../lib/bridgeid').generateBridgeId;
const schema = require('../lib/schema'); // b176 — never name a column from an unrun migration
const handleLib = require('../lib/handle'); // slug + check — the same rules the network root uses

// DEV_OTP = fixed OTP for testing — on a LOCAL stack only (lib/dev-otp.js, SEC1); testers elsewhere use TESTER_CODE
// No DEV_OTP = random 6-digit OTP
// S4 (reviewer 2026-07-13) — OTP from a CSPRNG (crypto.randomInt), not Math.random() (whose V8 state is recoverable,
// letting an attacker predict a victim's OTP). DEV_OTP still overrides for team testing when explicitly set.
// ⚠️ ONE generator (lib/otp.js, next to the verification). This copy was the only one of THREE that ever received
//    the S4 CSPRNG fix; actors.js and connectors.js kept Math.random() for four weeks. Behaviour here is unchanged.
const generateOTP = require('../lib/otp').generateOTP;
/**
 * ⭐⭐⭐ [capability: sign-in] ONE lookup and ONE verify for whoever types into this box, entity or coassist —
 * see chitbridge-api/lib/identity-auth.js's header for the full story (Athi, 2026-09-23: "a single library
 * for all user id definition and login process has been instantiated, do not reinvent" — the user-id HALF
 * already existed in lib/resolveuserid.js; this is the login half that did not, until now).
 */
const identityAuth = require('../lib/identity-auth');
const { boundRead } = require('../lib/bound-read'); /* SEC-198: the identities read runs under its own id's binding */

// (F2) The OTP email sender now lives in lib/notify.js (`sendOtpEmail`), shared with the customer order flow.

/**
 * ── M06: SIGN-IN MOVED TO routes/signin.js — these two paths are ALIASES (the same handler functions) ─────────────────
 *
 *   POST /api/entities/register  = signin's ask (the login half), then — only for a NEW e-mail sent without mode:'login' —
 *                                  registerNew below. Registration is the one thing that stays here: app.html#/welcome.
 *   POST /api/entities/verify    = signin's verify, whole (OTP or PIN, the entity onboarding block, the token).
 *
 * ⚠️ Kept as aliases until PR 16 (SPEC-iam-build §4.2): every page and script that signs in calls these today, and each
 * answers exactly what it answered before the move (tests/signin-routes.test.cjs, golden recorded pre-move).
 */
const signin = require('./signin');
const { textOf } = require('../lib/input-hygiene');
const hold = require('../lib/registration-hold');
const step1 = require('../lib/signin-step1'); // W3-03 P2: the register door's one answer, floor and User ID gate

/**
 * ⭐ SEC-130 (A) · mailAlreadyOnFile(email): the held address gets ONE mail through the same mailer, awaited like a new address's code, so the two paths do the same
 * work and take the same time (a faster refusal would be the timing signal). It carries no code and no shop name: it says the address is already on file, how to sign
 * in, and where to get help. Both paths sit behind the same app-level per-IP authLimiter (signin.askChecks is field validation, not a limit; no per-address cap yet, SEC-148). Best effort: sendEmail never throws.
 */
function mailAlreadyOnFile(email) {
  const html =
    '<div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto;"><h2 style="color: #0D47A1;">Chit and Bridge</h2>' +
    '<p>Someone asked to register with this e-mail address, which is already on file with us.</p>' +
    '<p>If that was you, go to the sign-in page and sign in with this address; we send a code there. No new account was made.</p>' +
    '<p>If you need help, use Help in the app or reply to this e-mail. If this was not you, ignore it.</p></div>';
  return require('../lib/notify').sendEmail(email, 'Chit and Bridge: this e-mail is already on file', html);
}

/**
 * ⭐ SEC-130 (A) · emailHeldByNoAccount(sql, args, res) → true, the answer already sent (the words of a new address; what the notice mail did decides them, SEC-148), when the INSERT was refused because the e-mail is held by a record that is no account (a party a shop
 * minted: sign-in cannot find it, but identities.email is one global unique). The caller then answers with the words a NEW address gets, sends no code and
 * makes nothing, so a stranger cannot tell a held address from a free one (OWASP: account enumeration). Any other error is thrown as before.
 */
async function emailHeldByNoAccount(sql, args, res) {
  try {
    await query(sql, args);
    return false;
  } catch (e) {
    if (e && e.code === '23505' && /email/i.test(String(e.constraint || e.detail || ''))) {
      Promise.resolve(mailAlreadyOnFile(args[3])).catch((err) => console.error('already-on-file mail not sent:', err.message)); /* not awaited: the new address's code is not either (W3-03 P2) */
      res.json(signin.askAnswerOf()); /* the SAME words as a new address and an existing sign-in */
      return true;
    }
    throw e;
  }
}

/**
 * registerNew — a new e-mail at /register without mode:'login' becomes a new entity (ask() hands over with next()).
 *
 * ⭐⭐ THE USER ID IS CHOSEN AT REGISTRATION, AND ONLY HERE. Athi, 2026-08-19: *"through the registration page, only the
 * entity registers. Employee or network or anyone else can never register through the registration screen."* ·
 * *"the user id registered cannot be changed."* ⚠️ SET ONCE: this INSERT is the only place an entity's user_id is written
 * from a person's input; PATCH /profile refuses to overwrite a value that exists.
 */
/** what the registrant typed: the e-mail (lower-cased), the display name and the handle they asked for */
function registrantOf(body) {
  const input = String(body.email || body.user_id || body.id || '').trim();
  const displayName = sanitise(body.display_name || input);
  return { email: input.toLowerCase(), displayName, wanted: textOf(body.user_id) || handleLib.slug(displayName) };
}

/* ⚠️ UNIQUE PLATFORM-WIDE, refused HERE — the unique index on lower(user_id) would raise a 500 that says nothing usable */
/** the handle must be well formed and free: { refusal } or { handle } */
async function registrationHandle(registrant) {
  const { verdict, suggestion } = step1.userIdVerdict(registrant.wanted, registrant.displayName);
  if (!verdict.ok) return { refusal: { status: 400, ...contract.words.userIdInvalid(verdict.reason, { suggestion }) } };
  const taken = await signinLookup.candidates(query, 'handle', verdict.value); // SEC-184: the one pre-binding reader
  if (taken.length) return { refusal: { status: 409, ...contract.words.userIdTaken(verdict.value) } };
  return { handle: verdict.value };
}

/* [column, value] beyond the fixed seven (country among them, NULL when no guess), each named only when known */
async function extraColumns(mark, guess) {
  const more = [];
  if (mark.population !== null) more.push(['population', mark.population]);
  if (guess && guess.currency) more.push(['currency_code', guess.currency]);
  if (guess && guess.timezone && (await schema.hasColumn('identities', 'timezone'))) more.push(['timezone', guess.timezone]);
  return more;
}

/** the INSERT of the new shop and its arguments: the fixed seven, then each extra column named */
function registrationInsert(fixed, more) {
  const sql =
    `INSERT INTO identities (identity_id, bridge_id, display_name, email, identity_type, status, user_id, entity_kind, country` +
    more.map(([column]) => ', ' + column).join('') +
    `) VALUES ($1, $2, $3, $4, 'entity', 'pending', $5, $6, $7` +
    more.map((_, index) => ', $' + (index + 8)).join('') +
    ')';
  return { sql, args: fixed.concat(more.map(([, value]) => value)) };
}

/** where each guessed value came from (b299 setup_source) — best-effort: a label lost never costs a sign-up, but it is said */
async function noteGuessSource(countrySetup, identityId, guess) {
  if (!guess) return;
  try {
    await withEntity(identityId, (handle) => countrySetup.noteGuess(handle, identityId, guess));
  } catch (err) {
    console.log('[register] guess source NOT STORED for ' + identityId + ': ' + (err && err.message));
  }
}

/**
 * ⚠️⚠️ A fixture registration is a CUSTOMER that is a TEST (b246 emptied entity_kind = 'test'). ⚠⚠ population, NOT
 * is_test: b249 made is_test GENERATED ALWAYS, and naming it here failed every sign-up with 428C9.
 */
/**
 * ⭐⭐ FX-AU1: THE GUESS THE OWNER WAS SHOWN IS STORED IN THE WRITE THAT CREATES THE SHOP. The governance panel showed a Sydney browser
 * Australia · AUD · Australia/Sydney; until this the INSERT named no country, the column default ('IN') landed, and verify's
 * COALESCE could never correct it — an owner who left before Continue had an Indian shop. Each guessed value is NAMED here, so the
 * default never decides it. No guess (an API fixture, an old page) → country is named NULL and no source is stored: the setup step
 * then ASKS, never "your registration" (GOV-AU1, Athi 14 Oct: "drop the DEFAULT 'IN' too" — b376; unknown is NULL, never India).
 */
async function registerNew(req, res) {
  try {
    const registrant = registrantOf(req.body);
    const bridgeId = generateBridgeId();
    const identityId = uuidv4();
    const handle = await registrationHandle(registrant);
    if (handle.refusal) return problem(req, res, handle.refusal);
    const mark = require('../lib/istest').atRegistration(registrant.email, await require('../lib/istest').ready());
    const countrySetup = require('../lib/country-setup');
    const guess = require('../lib/country-shown').offerAtRegister(req.body.context, req.body.country, await countrySetup.atSignup());
    const more = await extraColumns(mark, guess);
    /* claim:'at_proof' (the register page): the User ID is only noted; it is claimed when the registration is finished, so a try that was never confirmed holds no name */
    const atProof = req.body.claim === 'at_proof';
    if (atProof) more.push(['policy_flags', hold.insertFlags(handle.handle)]);
    const insert = registrationInsert([identityId, bridgeId, registrant.displayName, registrant.email, atProof ? null : handle.handle, mark.entity_kind, guess?.country || null], more);
    if (await emailHeldByNoAccount(insert.sql, insert.args, res)) return; /* answered: the words of a new address, a failed send included (SEC-148) */
    await noteGuessSource(countrySetup, identityId, guess);
    console.log(`New entity registered: ${registrant.displayName} / ${bridgeId}`);
    return await step1.registered(res, { identity_id: identityId, email: registrant.email, display_name: registrant.displayName }, signin.askAnswerOf());
  } catch (err) {
    console.error('Register error:', err.message);
    problem(req, res, failed(err, req, 'Registration failed'));
  }
}

/** the kind a preference door writes: PATCH /me/prefs/:kind takes it from the path (the old PATCH /me/locale door was retired 2026-11-12) */
const prefKindOf = (fixedKind, req) => fixedKind || String(req.params.kind || '');
/**
 * prefSetRoute(fixedKind) — the handler of the two preference doors, ONE function under two names.
 * (The two refusals it makes carry their status in their words: only one of the two doors can answer a 404.)
 */
/** the sent preferences checked against the set's rules: { refusal } (the words to answer with) or { patched } */
function checkPrefs(set, sent) {
  const patched = prefPatch(set, sent);
  if (patched.error) return { refusal: contract.words.badPreference(patched.error) };
  const problemFound = set.check(patched.set);
  if (problemFound) return { refusal: contract.words.badPreference(problemFound) };
  return { patched };
}

/* ⚠️ A MERGE-PATCH, NEVER THE WHOLE COLUMN (CU2). This UPDATE used to write `= $1`, so a theme push erased every
   other key in ui_prefs — the shop's product-rows choice with it. Only the keys sent change; the rest stay. */
async function mergePrefs(req, set, patched) {
  const written = await query(`UPDATE identities SET ${frag(set.column)} = ${frag(MERGE_PATCH_SQL(set.column))} WHERE identity_id = $2 RETURNING ${frag(set.column)} AS v`, [
    JSON.stringify(patched.set),
    req.identity.identity_id,
    patched.drop
  ]);
  return (written && written.rows && written.rows[0] && written.rows[0].v) || patched.set;
}

/** saves one preference set of the caller (locale, ui, …): merged, never replaced; pending (not an error) before its migration has run */
const prefSetRoute = (fixedKind) =>
  /** the handler: check, merge, answer (or pending before the migration) */
  async function savePrefSet(req, res) {
    const kind = prefKindOf(fixedKind, req);
    const set = prefSetOf(kind);
    if (!set || !set.column) return problem(req, res, contract.words.unknownPrefSet());
    try {
      const checkedPrefs = checkPrefs(set, req.body || {});
      if (checkedPrefs.refusal) return problem(req, res, checkedPrefs.refusal);
      const merged = await mergePrefs(req, set, checkedPrefs.patched);
      res.json({ ok: true, kind, prefs: merged, [set.column]: merged });
    } catch (err) {
      /* ⚠️ Before the migration runs, the column does not exist. The person's preference still works from
         localStorage and visibly applied, so this must degrade to "not synced yet" rather than surfacing an error
         over a setting they can see took effect. Code ships before the migration, always. */
      if (new RegExp(set.column).test(String(err && err.message))) return res.json({ ok: false, pending: true });
      console.error('Prefs error (' + kind + '):', err.message);
      problem(req, res, failed(err, req, 'Failed to save'));
    }
  };

// @does A new business's details (public, rate limited) -> we start its registration and send a code to confirm -> an asked answer, or a refusal saying what to fix.
router.post('/register', signin.door('register'), step1.floor(), signin.askAddressCap, ...checked('POST /register'), signin.askChecks, validate, require('../lib/country-shown').countryGate, step1.userIdGate, signin.handlers.ask, registerNew);
// @does The code from the registration e-mail (public, rate limited) -> we verify it and finish creating the business -> the new account's sign-in, or a refusal.
router.post('/verify', signin.door('entity-verify'), declaresStatuses(VERIFY_REFUSALS), ...checked('POST /verify'), signin.verifyChecks, validate, signin.handlers.verify);

// @does The proof of a confirmed e-mail plus the shop's setup and terms (public, rate limited) -> we finish the business and sign it in -> the sign-in answer, or a refusal saying what to fix.
router.post('/register/finish', signin.door('entity-verify'), signin.finishCap, declaresStatuses([401, 409, 429, 503]), ...checked('POST /register/finish'), signin.finishRegistration);

// GET /entities/constitutions — PUBLIC (pre-auth): the verticals a registrant can choose from at sign-up. Reads the
// shared constitution catalogue. Empty (chooser hidden) if the catalogue isn't there yet.
// GOV-SPIN (additive): `installation { key, country, name }` (the country this ChitBridge states, b382, else null), `allowed_countries`
// (the constitution's tighten-only list, null = every pack) and `countries` (the packs a registrant may choose, with what each applies:
// currency · year · tax · format · languages) — the register panel paints these; it computes nothing. Same public door, no new route.
// STD2: `?tz=<the device's IANA zone>` (optional) → each country row carries `offer { timezone, from, source }` — the zone the server WILL store
// and the source it WILL record if that country is accepted (country-setup.offered: offerOf + sourceOf, the rules registerNew/verify use).
// Who may call: anyone (pre-auth, read-only, nothing per-person stored). Round trips: 1 (constitution) + the cached installation read.
// @does Nothing in (public, before sign-in) -> we read the business types and countries a new registrant may choose -> the choices with what each applies.
router.get('/constitutions', ...checked('GET /constitutions'), async (req, res) => {
  try {
    const countrySetup = require('../lib/country-setup');
    const at = await countrySetup.atSignup();
    const spin = {
      installation: { key: at.installation.key, country: at.installation.country, name: at.installation.name || null, timezone: at.timezone },
      allowed_countries: at.allowed,
      countries: countrySetup.offered(at, req.query && req.query.tz)
    };
    try {
      const setupRows = await query(`SELECT constitution_key AS key, version, label, vertical, capabilities, is_default
        FROM constitution WHERE active = true ORDER BY is_default DESC, label`);
      /* GREY-VERT: each setup says whether it is ready (govresolve.setupReady); a not-ready one is shown grey at sign-up, never chosen */
      const rows = setupRows.rows.map((row) => Object.assign({}, row, { ready: setupReady(row.key), declares_firm: row.vertical === FIRM_VERTICAL }));
      res.json(Object.assign({ constitutions: rows }, spin));
    } catch (e) {
      /* STD2: never silent — the catalogue is unread, so the person sees no vertical chooser (the default setup applies); the countries still paint. Logged with the request id, nothing of the cause is answered */
      softFault(req, e);
      res.json(Object.assign({ constitutions: [] }, spin));
    }
  } catch (err) {
    problem(req, res, failed(err, req, 'Sign-up choices failed')); /* the installation or the country packs could not be read: before, no answer at all */
  }
});

/**
 * GET /entities/search?q=&kind=business|product&limit=&where=here|<installation_key>|all   (NET-39)
 * ONE search, Here and There (lib/network-search → lib/business-search.find): a NAME finds LISTED shops only (public storefront + the operator's cap + not closed);
 * an exact handle or bridge id still resolves (finding is not reaching: "private" shops stay reachable by a person who knows the whole handle), and a minted
 * "~" party or an internal entity (Athi, 2026-09-14: "you should not search and find cbincroot") is never shown. where=<key>|all asks the other installations
 * we deal with, one after another, 5 s each; a silent one is said in words in answers[] and the rest still answer.
 * Reply { results:[{bridge_id, display_name, user_id, kind, hits, address, installation_key, domain, where}], count, answers:[{installation_key, ok, why}] }.
 * Who may call: any signed-in business. Round trips: Here 2 (+ up to 26 for kind=product); each installation asked is one signed call.
 */
// @does A search text of two letters or more and a kind (signed-in) -> we search businesses or products across the network and asked places -> the matches, or a refusal if too short.
router.get('/search', auth, ...checked('GET /search'), async (req, res) => {
  try {
    const text = sanitise(req.query.q || '');
    if (text.length < 2) return problem(req, res, { status: 400, ...contract.words.searchTooShort() });
    const kind = req.query.kind === 'product' ? 'product' : 'business';
    const found = await require('../lib/network-search').search({ q: text, kind, limit: req.query.limit }, req.identity, req.query.where);
    /* both statuses written in full: a place we do not deal with is a 404, a question too short is the 400 (tools/api-register.cjs reads the literals) */
    if (!found.ok && found.code === 'SEARCH_PLACE_UNKNOWN') return problem(req, res, { status: 404, code: found.code, detail: found.why });
    if (!found.ok) return problem(req, res, { status: 400, code: found.code, detail: found.why });
    res.json({ results: found.results, count: found.count, answers: found.answers });
  } catch (err) {
    console.error('Search error:', err.message);
    problem(req, res, failed(err, req, 'Search failed'));
  }
});

// GET /entities/search/places — the installations the Where picker offers: remote and ACTIVE only (a suspended one drops out), each by name and domain
// @does Nothing in (signed-in) -> we list the other installations that can be searched, active ones only -> the places for the Where picker.
router.get('/search/places', auth, async (req, res) => {
  try {
    res.json({ places: await require('../lib/network-search').places() });
  } catch (err) {
    console.error('Search places error:', err.message);
    problem(req, res, failed(err, req, 'Search failed'));
  }
});

// GET /entities/me
/**
 * ── POLICY FLAGS (b130) — Settings → Policy flags, persisted where it can be ENFORCED ──────────────────────────
 * They lived in localStorage: the card said "set ✓", nothing left the browser, and the server that enforces them
 * never heard. An actor acts FOR its entity, so the flags are always the ENTITY's, never the actor's.
 */
const policy = require('../lib/policy');
const policyEntity = (req) => auth.entityOf(req);

/* T2-POLICY (POL1): `schema[key].ui` is the Business rules card (label · help · level · gov · order) and `bound_schema` its locked rows —
   the web paints from these, it holds no copy. 1 trip.
   T3-SETTINGS: WHO MAY CHANGE EACH FLAG, said by the server (CB Settings › Policy greys a row with it) — `may[flag]`, from the SAME place the
   PATCH refuses from (lib/policy FLAGS[k].may · may_why; BOUND keys are the platform's), so the sentence a screen shows is the sentence the
   server refuses with. */
const POLICY_BOUND_WHY = 'Set by the platform for every shop.';
function policyMay(req) {
  const owner = require('../lib/owner'),
    out = {};
  for (const k of Object.keys(policy.FLAGS))
    out[k] = policy.FLAGS[k].may === 'owner' ? owner.may(req, policy.FLAGS[k].may_why) : { ok: true, code: null, why: null };
  for (const k of Object.keys(policy.BOUND)) out[k] = { ok: false, code: 'PLATFORM_BOUND', why: POLICY_BOUND_WHY };
  return out;
}

// @does Signed-in business -> we read its policy switches with the wording for its country and who may change each -> the flags, the schema and what the caller may do.
router.get('/policy', auth, async (req, res) => {
  /* AU-WORDS: the schema is worded by the shop's COUNTRY PACK (policy.schemaFor — the registration kinds it offers, the tax's name, the records
     floor); the country comes in the same read as the flags (policy.read), still 1 trip. No country → neutral words, never India's. */
  try {
    const { flags, country, asked } = await policy.read(policyEntity(req));
    res.json(await require('../lib/pay-settings').addTo(req, { flags, country, asked: asked || {}, schema: policy.schemaFor(country), bound: policy.BOUND, bound_schema: policy.BOUND_SCHEMA, may: policyMay(req) })); /* PPL-59: the owner's read-only pay facts ride along (additive `pay`) */
  } catch (err) {
    problem(req, res, failed(err, req, 'Policy read failed'));
  }
});

// @does Policy switches to change (signed-in, owner only for the owner-held ones) -> we merge them into the business policy -> the flags now in force, or a refusal.
router.patch('/policy', auth, ...checked('PATCH /policy'), async (req, res) => {
  /* ⚠️ who may change a flag is on the flag (policy.FLAGS[k].may — system_folders, books): the owner's, not a back door for a co-assist or a key.
     The code is the one owner code (OWNER_ONLY) — the same the GET's may[flag] carries, so a screen branches on one word. */
  const refused = policy.refusalFor(req.body, require('../lib/owner').isOwner(req));
  if (refused) return problem(req, res, { status: 403, ...contract.words.policyOwnerOnly(refused) });
  try {
    res.json({ flags: await policy.set(policyEntity(req), req.body || {}) });
  } catch (err) {
    /* a refused value carries its code (REG_KIND_NOT_OFFERED: a kind this country's pack does not offer) and the sentence; a fault never leaks e.message */
    problem(req, res, contract.policyFault(err, req));
  }
});

/**
 * GET /entities/header — N19: the shell's header sheet in ONE read: { business, licences[], trade_ready }. Built by lib/entity-header.js
 * from the shop's row, profile, gathered licences and identity-document verdicts, sent as one readBatch (one trip). Bands, penalty words
 * and which licences are core come from lib/licence-rules.js (data), never from the page. The entity's own header: an actor reads its employer's.
 */
// @does Signed-in business -> we read the facts and licences for its header, using its employer when an assistant calls -> the business, licences and trade-ready state.
router.get('/header', auth, async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const header = await require('../lib/entity-header').read(entity_id, req.identity.identity_id);
    /* S34: the three keys lib/entity-header.js build() answers, named (its one return) */
    res.json({ business: header.business, licences: header.licences, trade_ready: header.trade_ready });
  } catch (err) {
    problem(req, res, failed(err, req, 'Header read failed'));
  }
});

/**
 * GET /entities/sides — the CB Sides panels in ONE answer: { lean:[{g,rows}], use:[{g,rows}], impact }. What this business leans on, and
 * what leans on it. Built by lib/sides.js (reads) from the stamp, the adoptions, the connectors, the lists, the header's trade proof and the
 * register's edges. A source with no data yet comes back as a row in state 'later' ("not yet") — never a made-up number.
 */
// @does Signed-in business -> we read the three sides of its usage and impact, showing not yet where a source has no data -> the lean, use and impact sides.
router.get('/sides', auth, async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const sides = await require('../lib/sides').read(entity_id, req.identity.identity_id, { req });
    /* S34: the three keys lib/sides.js build() answers, named (its one return) */
    res.json({ lean: sides.lean, use: sides.use, impact: sides.impact });
  } catch (err) {
    problem(req, res, failed(err, req, 'Sides read failed'));
  }
});

// @does Signed-in caller -> we read its own profile, settings and identity details -> the caller's own business record.
router.get('/me', auth, ...checked('GET /me'), async (req, res) => {
  try {
    const answer = await entitiesMeRead.readMe(req);
    if (answer.refusal) return problem(req, res, { status: 404, ...answer.refusal }); /* the caller is unknown */
    res.json(answer.body);
  } catch (err) {
    console.error('Profile error:', err.message);
    problem(req, res, failed(err, req, 'Failed to get profile'));
  }
});

// @does A preference kind in the address and its value (signed-in) -> we save that preference for the caller -> the saved preference.
router.patch('/me/prefs/:kind', auth, ...checked('PATCH /me/prefs/:kind'), prefSetRoute(null));

/**
 * PATCH /entities/me/exposure — the business's DEFAULT "Shown to customers" switches (lib/exposure.js KEYS), merged into
 * policy_flags.storefront_exposure; an item's own switches override them. Only known keys, only booleans.
 */
// @does Switches for what is shown to customers (signed-in) -> we merge the known yes or no keys into the business defaults -> the saved switches.
router.patch('/me/exposure', auth, ...checked('PATCH /me/exposure'), async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const exposureLib = require('../lib/exposure');
    const payload = req.body || {};
    const out = {};
    for (const k of exposureLib.KEYS) if (k in payload) out[k] = !!payload[k];
    if (!Object.keys(out).length) return problem(req, res, { status: 400, ...contract.words.exposureNoSwitch() });
    await policy.patchKey(null, entity_id, ['storefront_exposure'], out, { op: 'merge' }); /* T2-POLICY: the one writer */
    const stored = await query(`SELECT policy_flags->'storefront_exposure' AS x FROM identities WHERE identity_id = $1`, [entity_id]);
    res.json({ message: 'Defaults saved', exposure: Object.assign({}, exposureLib.DEFAULTS, (stored.rows[0] && stored.rows[0].x) || {}) });
  } catch (err) {
    problem(req, res, failed(err, req, 'Exposure save failed'));
  }
});

/**
 * GET /entities/me/can-see-costs — [OFFR-04] "may I, the caller, see cost and margin in Offer Lab?"
 *
 * ⚠️⚠️⚠️ NO PATCH HERE — GRANTING ALREADY HAS A DOOR. A first version of this invented its own
 * entity-wide policy_flags switch and a matching PATCH before finding lib/cost.js (b145) already answers
 * this exact question with a per-actor identities.can_see_costs column, granted one co-assist at a time
 * through the EXISTING PATCH /api/actors/:id (owner-only, guarded there, with its own audit trail and its
 * own "Sees costs" chip already live in app/cap-admin.js's co-assist screen). Reusing that is the fix, not
 * a second door to the same permission. This route only READS what the caller's own identity already has,
 * for Offer Lab's client-side UI to agree with the server without re-deriving the rule.
 */
// @does Signed-in caller -> we check whether it may see cost prices and set rates -> yes or no for costs, whether it is the owner, and whether it may set a rate.
router.get('/me/can-see-costs', auth, async (req, res) => {
  try {
    const entity_id = auth.entityOf(req);
    const cost = require('../lib/cost');
    res.json({ can_see_costs: await cost.canRead(req, entity_id), is_owner: req.identity.identity_type === 'entity', may_set_rate: require('../lib/rate-door').setsRate(req), may_set_tax_id: taxIdDoor.mayChangeTaxId(req) });
  } catch (err) {
    problem(req, res, failed(err, req, 'Read failed'));
  }
});

/**
 * POST /entities/me/preview-token — CUSTOMER-DELINK 2 (Athi 21 Nov 2026): the owner's "preview my shop" needs a key the CUSTOMER page may hold. The staff session never leaves the staff side;
 * this hands over a 15-minute token for THIS shop (lib/preview-token.js: aud cb-shop-preview) that opens one read — GET /api/catalogue/:shop?preview=1, a cost-blind view — and is refused by auth
 * and every other door. The shop is the caller's own (auth.entityOf, the shop the auth decision already proved), never a body or path value; an owner and a co-assist of the shop may ask (the preview was theirs before), a
 * key is refused by auth's scope list. Read-shaped: hat-gate SELF_SCOPED_EXACT lets a view-only hat ask (it writes nothing).
 */
// @does Signed-in staff -> we mint a 15-minute token bound to their own shop -> the preview-only token the customer page holds, and how long it lives.
router.post('/me/preview-token', auth, ...checked('POST /me/preview-token'), (req, res) => {
  try {
    /* no database read: auth has already refused a closed business, and the shop is the caller's own entity (the reader checks the claim against the shop it serves) */
    const minted = require('../lib/preview-token').mint(auth.entityOf(req));
    res.set('Cache-Control', 'no-store');
    res.json({ token: minted.token, expires_in: minted.expires_in });
  } catch (err) {
    problem(req, res, failed(err, req, 'Preview key failed'));
  }
});

// PATCH /entities/profile — set shop GSTN / logo / address (B3.9) + external user_id (ATH-114)
/**
 * writeProfileRow({ shop, body, userId, handler, currency, idSql }) → null once written, or the lock's refusal (SET-80). The ONE UPDATE of the shop's
 * profile columns. A currency sent is asked of THE ONE LOCK (country-setup.currencyLockRefusal) inside the write's own transaction, so a product added
 * between the read and the UPDATE cannot slip through; the same currency re-sent is no change. No currency sent: no lock, no extra trip.
 */
async function writeProfileRow({ shop, body, userId, handler, currency, idSql }) {
  /* the one statement, run by whoever holds the connection: the pool, or the lock's own transaction */
  const write = (runner) =>
    runner(
      `UPDATE identities SET display_name=COALESCE($7,display_name), logo_url=COALESCE($1,logo_url)${idSql.sql ? ', ' + idSql.sql : ''},
                business_status=COALESCE($2,business_status),
                user_id=COALESCE(user_id,$3),
                self_copy_pref=COALESCE($4,self_copy_pref),
                dispute_handler_actor_id=COALESCE($5,dispute_handler_actor_id),
                currency_code=COALESCE($8,currency_code),
                supplies=COALESCE($9,supplies)
         WHERE identity_id=$6`,
      [
        body.logo_url || null,
        body.business_status || null,
        userId,
        body.self_copy_pref || null,
        handler,
        shop,
        /* $7 — sanitised like every other free-text field. COALESCE means an absent name leaves it alone. */
        body.display_name ? sanitise(body.display_name) : null,
        /* $8 — validated against the constitution above; null leaves it alone. */
        currency,
        body.supplies || null
      ].concat(idSql.params)
    );
  if (!currency) {
    await write(query);
    return null;
  }
  return withEntity(shop, async (handle) => {
    const refused = await require('../lib/country-setup').currencyLockRefusal(handle, shop, currency);
    if (!refused) await write((sql, params) => handle.query(sql, params));
    return refused;
  });
}

/**
 * The cap on THIS entity's catalogue visibility — the operator who provisioned it, then the plan.
 *
 * One query, whatever the caller. The plan_menu comes from the active constitution; if there is no constitution or
 * the plan is not declared in it, capOf() allows and reports  rather than denying — see
 * lib/visibility-cap.js for why an absent declaration must not close every shop on the platform.
 */
async function visibilityCapFor(entityId) {
  let plan = null,
    paramsOverride = {};
  try {
    const planRow = await boundRead(query, entityId, 'SELECT plan, params_override FROM identities WHERE identity_id = $1', [entityId]);
    if (planRow.rows[0]) {
      plan = planRow.rows[0].plan;
      paramsOverride = planRow.rows[0].params_override || {};
    }
  } catch (e) {
    log.fellBack('entities visibilityCapFor: the read failed — carried on without it', e); /* pre-governance schema — capOf() then reports unenforced */
  }
  let planMenu = null;
  try {
    const constitution = await require('./governance').loadActiveConstitution();
    planMenu = constitution && constitution.plan_menu;
  } catch (e) {
    log.fellBack('entities visibilityCapFor: the helper failed — carried on without it', e);
  }
  return visibilityCap.capOf({ plan, planMenu, paramsOverride });
}

/** CTR-182: does this PATCH send a tax number that differs from the shop's stored one? (one read, only on the path of a person who is not the owner) */
async function sendsOtherTaxId(req) {
  if (!req.body || !req.body.gstn) return false;
  const stored = await query('SELECT gstn FROM identities WHERE identity_id = $1', [auth.entityOf(req)]);
  return taxIdDoor.taxIdDiffers(stored.rows[0] && stored.rows[0].gstn, req.body.gstn);
}

// @does Shop details to change (owner or an editor, and only the owner may change the tax number) -> we validate and save them, saying which rule failed -> the saved profile.
router.patch(
  '/profile',
  auth,
  require('../lib/access').writeGate /* SEC-71: the shop's own details are the owner's or an editor's to change */,
  taxIdDoor.gate(sendsOtherTaxId) /* CTR-182: the shop's tax number is the owner's — a person who sends a DIFFERENT one is refused 403, nothing written */,
  /**
   * ⚠️ EVERY RULE SAYS WHAT IT WANTS. Athi, 2026-08-18: *"it says validation failed, not sure what it is. Need
   * to have explanation so people understand and update accordingly."*
   *
   * These had no messages, so express-validator answered "Invalid value" — which names neither the field nor
   * the rule and leaves someone re-typing at random. A validator that refuses without saying why has moved the
   * work from the code to the person, which is the wrong direction.
   */
  [
    /**
     * ⚠️⚠️ THE NAME COULD NOT BE CHANGED AT ALL, and the screen had it exactly backwards. Athi, 2026-08-19:
     * *"if they are different, we should be providing an option to change the name here. Not the user id."*
     * *"and it looks reverse. That is the problem."*
     *
     * He is right twice. This app's own naming table says display_name is *"Change it any time — nothing cites
     * it, everything cites your ID"* — and yet PATCH /profile had no display_name validator and never wrote it,
     * while user_id, the handle every other name derives from, was a freely editable input.
     *
     * The MUTABLE fact was fixed and the LOAD-BEARING one was loose. Now the name is editable, as documented.
     */
    body('display_name').optional().trim().isLength({ min: 2, max: 255 }).withMessage('A business name is 2 characters or more.'),
    /* T2-POLICY (SET4): no "15 characters" here — the tax number is checked in the handler by profile.taxIdRefusal, from the shop's pack */
    body('gstn').optional({ nullable: true }).isString().withMessage('The tax number is text.').trim() /* CTR-182: text only, for everyone — an array or number is refused 400 */,
    body('logo_url').optional().trim().custom(async (value) => { const why = await require('../lib/safe-url').logoRefusal(value); if (why) throw new Error(why); return true; }), /* GOR-08: an https address on a public host, at most 2048 characters ('' clears it): lib/safe-url.logoRefusal */
    body('address').optional().trim(),
    /* NET-96: custom, not isIn - isIn reads an array one element at a time, so [] passed, reached the update as a truthy value and crashed it (500); the whole value must be one of the three words */
    body('business_status').optional().custom((value) => ['open', 'closed', 'away'].includes(value)),
    /* ⭐ b177-era: the entity may CHOOSE a currency. Bounded below against what the constitution permits —
       an enum here would freeze the set, and the whole point is that the layer decides it. */
    body('currency_code').optional().trim().isLength({ min: 3, max: 3 }),
    /* 'none' and 'unknown' added with b238. 'none' is a real answer — a business buying only for its own use
       supplies nothing — and must stay distinguishable from 'unknown', which means nobody asked. A form that
       cannot tell those apart produces counts nobody can trust. 'unknown' is never offered on screen. */
    body('supplies').optional().isIn(['goods', 'services', 'both', 'none', 'unknown']).withMessage('Shop status can be open, closed or away.'),
    body('storefront_access')
      .optional()
      .isIn(['browse', 'login'])
      .withMessage('Storefront access can be "browse" (open catalogue) or "login" (sign in first).'),
    body('self_copy_pref').optional().isIn(['both', 'sent', 'received']).withMessage('Keep-a-copy can be both, sent or received.'),
    body('dispute_handler_actor_id').optional().isUUID().withMessage('Pick a co-assist from the list — that is not a valid id.'),
    /**
     * user_id — the handle a person TYPES. Athi, 2026-08-07: *"we should not allow space in the user id."*
     *
     * Right, and the rule had never looked at the CONTENT: it checked length or email shape and nothing else, so
     * `alpha timers` saved happily and then could never be a network root — `lib/handle.js` refuses a space, and
     * a co-assist signs in as `ravi@alpha timers.west`, which nobody can type or read out. A value that is
     * accepted here and refused everywhere it is used is worse than a value refused up front.
     *
     * Letters, digits, dots and dashes. Dots because a network handle IS dotted (`alpha-timers.west`); dashes
     * because that is what a space becomes. Case is allowed — uniqueness is already case-insensitive
     * (idx_identities_user_id is on lower(user_id)) and handle.js lowercases before it checks.
     *
     * ⚠️ A TIGHTENING, and it only governs WRITES. Any user_id already stored with a space keeps working for
     * login; it simply cannot be re-saved unchanged, and cannot be a network root. Rejecting stored values
     * retroactively would lock those owners out of their own accounts.
     */
    /**
     * ⚠️⚠️ THIS HAD ITS OWN PRIVATE REGEX, AND IT WAS THE LOOSE ONE. It allowed dots (`athi.clothing` — a name in
     * the NETWORK space), capitals (the uniqueness index is on lower(user_id)), emails, and CB-lookalikes that
     * impersonate a Bridge ID. Two rule sets for one identifier, disagreeing on five of nine cases, and the path a
     * PERSON types on was the permissive one. Now there is one: handleLib.checkRoot, applied in the handler so the
     * set-once check and the format check give the same answer.
     */
    body('user_id').optional().trim()
  ],
  validateAsProblem /* the same chains, the same old "Validation failed" body, answered as a Problem */,
  ...checked('PATCH /profile'),
  async (req, res) => {
    try {
      const refusal = await entitiesProfileSave.saveProfile(req, { writeProfileRow, visibilityCapFor });
      if (refusal) return problem(req, res, refusal);
      res.json({ message: 'Profile updated' });
    } catch (err) {
      if (err.code === '23505') return problem(req, res, { status: 409, ...contract.words.userIdRace() });
      problem(req, res, failed(err, req, 'Profile update failed'));
    }
  }
);

// PATCH /entities/:id/erase — mark an identity erased (tombstone). The platform role only (lib/platformroot.refuseUnlessPlatform, W1-SET).
// Full PII-redaction sweep is a separate ops routine; this just flips the markers.
// @does A business id in the address (platform operators only) -> we mark it erased and refuse sealed system accounts -> a done answer, or not found when nothing matched.
router.patch('/:id/erase', auth, platformGate, ...checked('PATCH /:id/erase'), async (req, res) => {
  try {
    // sealed = protected (governance/root/Help) — delete flows MUST refuse it (b43). Enforce it here.
    const sealedRow = await boundRead(query, req.params.id, `SELECT sealed FROM identities WHERE identity_id = $1`, [req.params.id]);
    if (sealedRow.rows[0] && sealedRow.rows[0].sealed) return problem(req, res, { status: 403, ...contract.words.sealed() });
    const done = await query(`UPDATE identities SET is_erased=true, erased_at=NOW(), status='erased' WHERE identity_id=$1 RETURNING identity_id`, [req.params.id]);
    /* an erasure that matched nothing erased nothing: never answer 'done' for it (GDPR Art. 17 · DPDP s.12). A non-uuid id is answered 404 by router.param above (K-1), before the database is asked. */
    if (!done.rows.length) return problem(req, res, { status: 404, code: 'NOT_FOUND', ...contract.words.identityUnknown() });
    res.json({ message: 'Identity tombstoned', id: req.params.id });
  } catch (err) {
    problem(req, res, failed(err, req, 'Erase failed'));
  }
});

/**
 * ── GET /api/entities/usage — WHAT THIS ENTITY HAS BEEN BILLED FOR ─────────────────────────────────────────
 *
 * Athi, 2026-08-23: *"ledger only design confirmed"* and *"give me a screen to look at the details in the
 * profile."*
 *
 * ⭐ ALWAYS THE CALLER'S OWN LEDGER. There is no entity parameter, so there is no way to ask this question
 * about somebody else — the safest shape for a billing read, and one fewer thing for RLS to be the last line of
 * defence on.
 *
 * ⚠️⚠️ IT REPORTS **BILLED**, NEVER **SENT**, AND THE RESPONSE SAYS SO IN ITS OWN FIELD NAMES. A meter is
 * best-effort by design — it must never fail a send — so this total can legitimately sit below the number of
 * chits in the mailbox. That gap is a FINDING (events that were not billed), not a defect to be reconciled
 * away by making the numbers agree. `counts: { billed: n }` is named that way so no screen can accidentally
 * print it as "chits sent".
 */
/** ?days= is a whole number 1..365 or absent (30); { refusal } or { days } (BB-F-09: abc, -1 and 999999 were answered 200 with a silently changed window) */
function usageDays(asked) {
  if (asked !== undefined && !(/^[0-9]+$/.test(String(asked)) && Number(asked) >= 1 && Number(asked) <= 365)) {
    const refusalWords = 'Days must be a whole number from 1 to 365.';
    return { refusal: { status: 400, code: 'INVALID_INPUT', detail: refusalWords, legacy: { error: refusalWords, message: refusalWords } } };
  }
  return { days: asked === undefined ? 30 : Number(asked) };
}

/** per day — the accumulation Athi asked about: "it is nothing but accumulation per day" */
const usageDaily = (client, shopId, days) =>
  client.query(
    `SELECT (created_at AT TIME ZONE 'UTC')::date AS day,
                count(*)::int                          AS events,
                COALESCE(sum(cost_usd), 0)::numeric(12,4) AS cost
           FROM usage_ledger
          WHERE entity_id = $1 AND created_at > now() - ($2 || ' days')::interval
          GROUP BY 1 ORDER BY 1 DESC`,
    [shopId, String(days)]
  );

/** per meter — what KIND of thing is costing */
const usageByMeter = (client, shopId, days) =>
  client.query(
    `SELECT meter,
                count(*)::int                          AS events,
                COALESCE(sum(quantity), 0)::bigint     AS quantity,
                COALESCE(sum(cost_usd), 0)::numeric(12,4) AS cost
           FROM usage_ledger
          WHERE entity_id = $1 AND created_at > now() - ($2 || ' days')::interval
          GROUP BY 1 ORDER BY cost DESC, events DESC`,
    [shopId, String(days)]
  );

/** the rows themselves: `detail` is the reference (for `chit.send` the chit id), `meta` carries the stamped rate and basis, so "why was this charged that?" stays answerable */
const usageRecent = (client, shopId) =>
  client.query(
    `SELECT meter, detail, quantity, cost_usd, meta, created_at
           FROM usage_ledger
          WHERE entity_id = $1
          ORDER BY created_at DESC
          LIMIT 100`,
    [shopId]
  );

/** the caller's own ledger, read under the shop's binding: per day, per meter, and the latest rows */
function readUsage(shopId, days) {
  return withEntity(shopId, async (client) => {
    const daily = await usageDaily(client, shopId, days);
    const byMeter = await usageByMeter(client, shopId, days);
    const recent = await usageRecent(client, shopId);
    return { daily: daily.rows, by_meter: byMeter.rows, recent: recent.rows };
  });
}

/** the answer: what was BILLED (never "sent"), the cost in the window, and the rows */
function usageAnswer(days, out) {
  const total = out.by_meter.reduce((sum, item) => sum + Number(item.cost || 0), 0);
  return {
    ok: true,
    window_days: days,
    /* Named for what it is. See the note above: this is the BILLED count. */
    counts: { billed: out.by_meter.reduce((sum, item) => sum + Number(item.events || 0), 0) },
    total_cost_usd: Math.round(total * 10000) / 10000,
    rate_card: require('../lib/rates').CARD.id,
    daily: out.daily,
    by_meter: out.by_meter,
    recent: out.recent
  };
}

/** what the screen is given when b99 (the usage ledger) is not applied in this environment */
const USAGE_NOT_ENABLED = {
  ok: true,
  window_days: 0,
  counts: { billed: 0 },
  total_cost_usd: 0,
  rate_card: null,
  daily: [],
  by_meter: [],
  recent: [],
  not_enabled: true
};

// @does Signed-in business with an optional number of days -> we read its usage per day from the ledger -> the usage totals and the daily rows.
router.get('/usage', auth, ...checked('GET /usage'), async (req, res) => {
  try {
    const asked = usageDays(req.query.days);
    if (asked.refusal) return problem(req, res, asked.refusal);
    res.json(usageAnswer(asked.days, await readUsage(req.identity.identity_id, asked.days)));
  } catch (err) {
    /* ⚠️ A missing table is not an error worth a 500 to the reader: b99 may not be applied in every environment. */
    if (/relation .*usage_ledger.* does not exist/i.test(String(err.message))) return res.json(USAGE_NOT_ENABLED);
    log.error('usage read failed', { id: req.id, err: err.message });
    problem(req, res, failed(err, req, 'Usage read failed'));
  }
});

/**
 * GET /api/entities/entitlements — WHAT DOES MY PLAN GRANT? Reports. Gates nothing.
 *
 * Athi, 2026-09-14: *"we can change some of the entities plan to free, and other things to confirm that the
 * tier works."*
 *
 * ── ⚠️⚠️ CHANGING A PLAN TODAY PROVES NOTHING, AND THAT IS WHY THIS EXISTS ─────────────────────────────────────
 *
 * `identities.plan` has exactly one reader that acts on it — lib/visibility-cap.js — and it is DELIBERATELY
 * SWITCHED OFF. Its own header records why:
 *
 *   *"I enforced this and it took the platform down for a minute. The live constitution's plan_menu declares
 *   free: { public_facing: false }, EVERY entity is on free, and nothing had ever read that field — so the
 *   moment the check went live, Beta Fresh and every other shop was refused."*
 *
 * ⭐ SO: MAKE THE TIER VISIBLE BEFORE MAKING IT BINDING. Set a shop to `free`, call this, and see exactly what
 * would change — with nothing refused and nobody locked out. The outage above happened because a declaration
 * nobody had audited became policy the instant something believed it. This is how you audit it first.
 *
 * ⚠️ `enforced` IS FALSE AND MUST STAY FALSE until Athi turns tiering on deliberately. A caller that finds this
 * endpoint and assumes it describes live behaviour would be wrong, so the payload says so in its own field
 * rather than in a comment nobody reads. [[feedback-silence-is-the-bug]]
 */
/**
 * GET /api/entities/mis — THE PLATFORM AS ONE PAGE. Root only.
 *
 * Athi, 2026-09-14: *"how do i see it as a MIS?"* · *"what we need here is entity type, vertical and possible
 * information."*
 *
 * ── ⭐ WHY THIS AND NOT THE `metrics` SCHEMA ────────────────────────────────────────────────────────────────
 *
 * b223/b224 built 15 views, and `cb_app` is refused every one of them — deliberately: they are granted to
 * `cb_metrics` and `cb_ops`, which is the wall that lets a BI tool be pointed at the first without ever
 * reaching a tenant list. Granting the API those rights would knock a hole in it for the sake of one screen.
 *
 * ⭐ SO THIS COMPUTES FROM THE TABLES THAT CARRY NO RLS AT ALL — identities and cb_entity. Everything below is
 * an account fact or a structural one; not a single number here comes from a tenant's trade.
 *
 * ── ⚠️⚠️ AND IT SAYS WHAT IT CANNOT SEE ─────────────────────────────────────────────────────────────────────
 *
 * Catalogue size, chit volume and governance stamps live in RLS-forced tables. From this connection they return
 * ZERO ROWS, not an error — which is how I reported three false findings on 2026-09-14 before `sql.cjs` was
 * taught to name them. A report that silently omits what it could not read is the same failure with a nicer
 * font, so `blind` lists them by name. [[feedback-silence-is-the-bug]]
 */
/**
 * ── ⭐⭐ POPULATIONS — a sealed world each, and the operator may add one ────────────────────────────────────────
 *
 * Athi, 2026-09-14: *"yes we need classification, especially the sandbox, so having an option to create
 * multiple would be really good. And we should be able to create through cbincroot?"*
 *
 * Two entities may only transact inside one population (b247/b249), so every row in this registry is a world
 * that cannot leak into another. That makes adding one a governance act rather than a convenience — which is
 * why it is root-only, why the code is a slug the database validates, and why there is no edit and no delete.
 *
 * ⚠️ NO PUT, NO DELETE, AND THAT IS NOT AN OVERSIGHT. A population is stamped on every identity that joins it:
 * renaming its code would orphan them, and deleting it is already refused by the foreign key. The one thing
 * worse than not being able to remove a population is removing one that entities still point at.
 */
/* SEC3: the one platform-staff door lives in lib/platformroot (GET /api/events/stats asks it too); here it is rootGate, above */

/**
 * ── ⭐⭐⭐ WHERE WORK GOES — CONFIGURABLE, NOT A MIGRATION ───────────────────────────────────────────────────────
 *
 * Athi, 2026-09-14: *"it has to be very simple, we should not raise a SQL, it should be configurable"* — and
 * the reason, which decides the placement: *"because we should be able to give this model to anyone who wants
 * to run a simple helpdesk service."*
 *
 * ⭐ SO IT IS NOT AN OPERATOR TOOL. Every entity routes its OWN work: a shop running a helpdesk points its
 * faults at one person and its requests at another, exactly as CBINC does. entity_work_routing was always
 * per-entity and RLS-forced; it just had no door.
 *
 * ⚠️ AND IT ANSWERS THE CHOICES, NOT JUST THE SETTINGS. A dropdown the client has to populate from three other
 * calls is three chances to show a stale list — so the folders, the people and the teams come back with the
 * rows they belong to.
 */

/** ⭐ the kinds a person can route, named for what they ARE rather than for the column they are stored in. */
const ROUTABLE = [
  { kind: 'incident', label: 'Faults', hint: 'Something is broken or not working' },
  { kind: 'spec', label: 'Requests', hint: 'Somebody wants something built or changed' },
  { kind: 'change', label: 'Changes', hint: 'Work done to the product, and how to undo it' },
  { kind: 'release', label: 'Releases', hint: 'What shipped, and what it carried' },
  { kind: 'testcase', label: 'Test cases', hint: 'The suite the product is checked against' }
];

/**
 * GET /api/entities/routing/preview?audience=&to_bridge_id=&kind= — where WOULD this one go?
 *
 * Athi, 2026-09-14: *"can we bring a note, you are raising incident to so and so in the incident box, for some
 * reason if it is not going to work, we know it right away, before raising, still i am not confident."*
 *
 * ⭐ IT IS THE SEND’S OWN RESOLVER, ASKED NOT TO WRITE. lib/raiseticket.preview() and .raise() share
 * resolveDesk(), so the note cannot say one thing and the ticket do another — which is the only version of
 * this feature worth having. A reassuring note that is sometimes wrong is worse than no note.
 *
 * ⚠️ ALWAYS 200. ‘This will not work, and here is why’ is the answer, not an error: a 500 on a preview puts
 * a red box on a form somebody has not filled in yet, and tells them nothing about the thing they asked.
 */
// @does Signed-in business with a work kind and details -> we show where such work would be routed, changing nothing -> the preview of who would get it.
router.get('/routing/preview', auth, ...checked('GET /routing/preview'), async (req, res) => {
  try {
    const shopId = auth.entityOf(req);
    const asked = req.query || {};
    const shopRow = await boundRead(query, shopId, 'SELECT bridge_id, display_name, population FROM identities WHERE identity_id = $1', [shopId]);
    const row = shopRow.rows[0] || {};
    const out = await require('../lib/raiseticket').preview(
      { entity_id: shopId, bridge_id: row.bridge_id, display_name: row.display_name, population: row.population },
      { kind: String(asked.kind || 'incident'), audience: asked.audience, to_bridge_id: asked.to_bridge_id }
    );
    res.json(out);
  } catch (err) {
    res.json({ ok: false, why: softFault(req, err) }); /* L2: still 200 ok:false (a preview never red-boxes), but never the raw error text */
  }
});

/** the routing rows of the shop; a missing table (42P01) reads as no rows */
const routingRowsOf = (db, shopId) =>
  db
    .query(`SELECT kind, folder_id, assignee_actor_id, notify_email FROM entity_work_routing WHERE entity_id = $1`, [shopId])
    .catch((err) => (err.code === '42P01' ? { rows: [] } : Promise.reject(err)));

/* route_to_entity_id arrives with b251 — asked for separately so its absence is "no teams yet" and not
   a failed screen. */
async function routingTeamsBy(db, shopId) {
  const teamsBy = {};
  try {
    const found = await db.query(`SELECT kind, route_to_entity_id FROM entity_work_routing WHERE entity_id = $1`, [shopId]);
    for (const row of found.rows) teamsBy[row.kind] = row.route_to_entity_id;
    return teamsBy;
  } catch (err) {
    log.fellBack('entities GET /routing: the read failed — answered with an empty set', err);
    return {};
  }
}

/* ⚠️ every read here is inside withEntity: folder, entity_work_routing and identities-by-parent are all
   tenant-scoped, and a context-free read would answer an empty list that looks exactly like "you have
   nothing set up". [[feedback-silence-is-the-bug]] */
function readRouting(shopId) {
  /** the rows, teams, folders and people of the shop, read under its own binding */
  return withEntity(shopId, async (db) => {
    const rows = await routingRowsOf(db, shopId);
    const teamsBy = await routingTeamsBy(db, shopId);
    const folders = await db
      .query(`SELECT folder_id, name FROM folder WHERE entity_id = $1 ORDER BY sort, lower(name)`, [shopId])
      .catch(log.orElse('entities GET /routing: the read failed — answered with none', { rows: [] }));
    const people = await db
      .query(
        `SELECT identity_id, display_name FROM identities
          WHERE parent_entity_id = $1 AND entity_kind = 'actor' AND coalesce(status,'active') = 'active'
          ORDER BY lower(display_name)`,
        [shopId]
      )
      .catch(log.orElse('entities GET /routing: the read failed — answered with none', { rows: [] }));
    return { rows: rows.rows, teamsBy, folders: folders.rows, people: people.rows };
  });
}

/**
 * ⭐ THE TEAMS — branches of this entity's own network, which is the only place work may be routed to
 * (b251). Read outside the tenant context because cb_entity is not RLS-scoped the same way, and because
 * the question is about the TREE rather than about rows this entity owns.
 */
async function readNetworkTeams(shopId) {
  try {
    const found = await query(
      `SELECT i.identity_id, i.display_name, c.path::text AS path
           FROM identities i
           JOIN cb_entity c ON c.bridge_id = i.bridge_id
          WHERE c.root_path = (SELECT c2.root_path FROM identities i2
                                 JOIN cb_entity c2 ON c2.bridge_id = i2.bridge_id
                                WHERE i2.identity_id = $1)
            AND i.identity_id <> $1
            AND coalesce(i.status,'active') <> 'erased'
          ORDER BY c.path`,
      [shopId]
    );
    return found.rows;
  } catch (err) {
    log.fellBack('entities GET /routing: the read failed — answered with none', err);
    return []; /* no b243/root_path, or not in a network — then there are no teams */
  }
}

/** each routable kind with where it goes now: its folder, its person and its team */
function routingKinds(out) {
  const by = {};
  for (const row of out.rows) by[row.kind] = row;
  return ROUTABLE.map((item) =>
    Object.assign({ kind: item.kind, label: item.label, hint: item.hint }, {
      folder_id: (by[item.kind] || {}).folder_id || null,
      assignee_actor_id: (by[item.kind] || {}).assignee_actor_id || null,
      route_to_entity_id: out.teamsBy[item.kind] || null
    })
  );
}

// @does Signed-in business -> we read where each kind of work is routed, plus its folders, people and teams to choose from -> the routing rows and the choices.
router.get('/routing', auth, async (req, res) => {
  const shopId = auth.entityOf(req);
  try {
    const out = await readRouting(shopId);
    const teams = await readNetworkTeams(shopId);
    res.json({ kinds: routingKinds(out), folders: out.folders, people: out.people, teams });
  } catch (err) {
    console.error('routing read:', err.code || '', err.message);
    problem(req, res, failed(err, req, 'Could not read where work goes'));
  }
});

/**
 * saveRouting(shop, kind, { folder, assignee, team }) → null when the row is written, else the name of the contract word that refuses it, because the folder or person named is not this shop's and nothing is written (SEC-100, SEC-103).
 * The foreign key on folder_id is checked WITHOUT row security and assignee_actor_id has none, so both are looked up under THIS shop in the same transaction; a null still clears it.
 */
async function saveRouting(shop, kind, fields) {
  /** the folder and the person must be the shop's own; then the one row is written */
  return withEntity(shop, async (db) => {
    if (fields.folder && !(await folderViews.folderOwned(db, shop, fields.folder))) return 'routingFolderNone';
    if (fields.assignee && !(await shopActors.actorOwned(db, shop, fields.assignee))) return 'routingPersonNone';
    await db.query(
      `INSERT INTO entity_work_routing (entity_id, kind, folder_id, assignee_actor_id, route_to_entity_id, updated_at)
       VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (entity_id, kind) DO UPDATE
         SET folder_id = EXCLUDED.folder_id, assignee_actor_id = EXCLUDED.assignee_actor_id,
             route_to_entity_id = EXCLUDED.route_to_entity_id, updated_at = now()`,
      [shop, kind, fields.folder, fields.assignee, fields.team]
    );
    return null;
  });
}

/* ⚠️ the resolver memoises for 60s; without this a change looks like it did not save for a minute, which
   is exactly long enough for somebody to set it twice. */
function forgetRouting(shop) {
  try {
    require('../lib/workroute').invalidate(shop);
  } catch (e) {
    log.fellBack('entities nul: the helper failed — carried on without it', e);
  }
}

// @does A work kind with a folder, person and team, or empty to clear (signed-in) -> we save where that kind of work goes -> an ok with the kind, or a refusal.
router.put('/routing', auth, ...checked('PUT /routing'), async (req, res) => {
  const shopId = auth.entityOf(req);
  const sent = req.body || {};
  const kind = String(sent.kind || '').trim();
  if (!ROUTABLE.some((item) => item.kind === kind)) {
    return problem(req, res, { status: 400, ...contract.words.routingBadKind() });
  }
  /* ⚠️ '' means "clear it", and it must be distinguishable from "leave it alone" — so the client always sends
     all three and null is an answer rather than an omission. */
  const nullable = (value) => (value === '' || value === undefined || value === null ? null : String(value));
  try {
    const refused = await saveRouting(shopId, kind, { folder: nullable(sent.folder_id), assignee: nullable(sent.assignee_actor_id), team: nullable(sent.route_to_entity_id) });
    /* an unknown folder and another shop's folder are one answer; an unknown person and another shop's person are one answer */
    if (refused) return problem(req, res, { status: 404, ...contract.words[refused]() });
    forgetRouting(shopId);
    res.json({ ok: true, kind });
  } catch (e) {
    if (e.code === '42P01') return problem(req, res, { status: 409, ...contract.words.routingNotThere() });
    /* ⚠️ b251 refuses a team outside your own network, and that refusal is a sentence, not a stack trace. */
    if (isTriggerRefusal(e)) return problem(req, res, { status: 409, ...contract.words.teamOutsideNetwork(e) });
    if (e.code === '23503') return problem(req, res, { status: 409, ...contract.words.folderGone() });
    console.error('routing write:', e.code || '', e.message);
    problem(req, res, failed(e, req, 'Could not save it'));
  }
});

/* ⭐ the DESK comes back with the row (b252). A screen that has to fetch it separately is a screen where
   the two can disagree, and this one is the only place it can be set. */
const POPULATIONS_SQL = `SELECT p.code, p.label, p.is_live, p.note, p.desk_entity_id,
              d.display_name AS desk_name, d.bridge_id AS desk_bridge_id,
              count(i.identity_id) FILTER (WHERE i.identity_type = 'entity') ::int AS entities
         FROM ops.population p
         LEFT JOIN identities d ON d.identity_id = p.desk_entity_id
         LEFT JOIN identities i ON i.population = p.code AND coalesce(i.status,'active') <> 'erased'
        GROUP BY 1,2,3,4,5,6,7 ORDER BY p.is_live DESC, p.code`;
/* ⚠️ b252 not run is an ANSWER too — the screen shows the populations and simply cannot set a desk. */
const POPULATIONS_NO_DESK_SQL = `SELECT p.code, p.label, p.is_live, p.note,
                        NULL::uuid AS desk_entity_id, NULL::text AS desk_name, NULL::text AS desk_bridge_id,
                        count(i.identity_id) FILTER (WHERE i.identity_type = 'entity') ::int AS entities
                   FROM ops.population p
                   LEFT JOIN identities i ON i.population = p.code AND coalesce(i.status,'active') <> 'erased'
                  GROUP BY 1,2,3,4 ORDER BY p.is_live DESC, p.code`;

/** the registry with each population's desk and size; before b252 (42703) the same list without the desk */
const readPopulations = () => query(POPULATIONS_SQL).catch((err) => (err.code === '42703' ? query(POPULATIONS_NO_DESK_SQL) : Promise.reject(err)));

/* the entities that COULD answer a population's support: a business, active, already in that population.
   ⚠️ the b252 trigger refuses anything else, so offering it would be a control that only ever fails. */
const readDeskCandidates = () =>
  query(
    `SELECT identity_id, display_name, bridge_id, coalesce(population, 'live') AS population
         FROM identities
        WHERE identity_type = 'entity' AND coalesce(status,'active') = 'active'
          AND coalesce(population, 'live') IN (SELECT code FROM ops.population)
        ORDER BY lower(display_name)`
  ).catch(log.orElse('entities GET /populations: the read failed — answered with none', { rows: [] }));

// @does Platform operators only -> we read the registered populations with their desk and counts -> the list of populations.
router.get('/populations', auth, rootGate, async (req, res) => {
  try {
    const populations = await readPopulations();
    const candidates = await readDeskCandidates();
    res.json({ populations: populations.rows, desk_candidates: candidates.rows });
  } catch (err) {
    /* ⚠️ b249 not run yet is an ANSWER, not a fault: the screen falls back to the two it knows. */
    if (['42P01', '3F000', '42501'].includes(err.code)) return res.json({ populations: [], why: err.code });
    console.error('populations list:', err.code || '', err.message);
    problem(req, res, contract.failedBare(err, req, 'Failed to list populations'));
  }
});

/**
 * PUT /populations/:code/desk — who answers support raised by this population.
 *
 * Athi, 2026-09-14: *"we should not write sql for all those."* b252 added the column and the review found that
 * NOTHING could write it — no route, no screen — so the migration's own instructions (*"Platform › Populations
 * → Test → Answers support → CBINCTST"*) pointed at a control that did not exist, and every test finding kept
 * landing on the live desk. A column only hand-written SQL can set is the thing that migration removes.
 *
 * ⚠️ ROOT ONLY. Which desk answers a whole population is the operator's decision, not a tenant's.
 * ⚠️ AND '' CLEARS IT, deliberately: an operator must be able to take a desk back out without a deploy.
 */
/** the desk asked for: '' (or nothing) clears it */
function deskOf(body) {
  const asked = (body || {}).desk_entity_id;
  return asked === '' || asked === undefined || asked === null ? null : String(asked);
}

/* ⚠️ b252's trigger refuses a desk outside the population it serves, or one that is not a business. That
   refusal is a sentence somebody can act on, not a stack trace. */
function deskWriteRefusal(err) {
  if (err.code === '42703' || err.code === '42P01') return { status: 409, ...contract.words.deskColumnMissing() };
  if (isTriggerRefusal(err)) return { status: 409, ...contract.words.notADesk(err) };
  return null;
}

/* K-1: a desk id that is no uuid names no business — answered as the database's trigger answers an unknown one (409 on a population that exists, 404 on one that does not), never the cast error's 500 */
async function deskIdRefusal(code, desk) {
  if (desk === null || UUID.test(desk)) return null;
  const known = await query('SELECT 1 FROM ops.population WHERE code = $1', [code]);
  if (!known.rowCount) return { status: 404, ...contract.words.noSuchPopulation(code) };
  return { status: 409, ...contract.words.notADesk({ message: 'no such entity for the ' + code + ' desk', hint: 'Create the operator entity first, then name it here.' }) };
}

/* ⚠️ the resolver memoises for 60s; without this the change looks like it did not save for a minute,
   which is long enough for somebody to set it twice. */
function forgetDesks() {
  try {
    require('../lib/platformroot').invalidateDesks();
  } catch (err) {
    log.fellBack('entities PUT /populations/:code/desk: the helper failed — carried on without it', err);
  }
}

// @does A population code and a desk business id, or empty to clear (platform operators only) -> we set which desk serves that population -> the updated population.
router.put('/populations/:code/desk', auth, rootGate, ...checked('PUT /populations/:code/desk'), async (req, res) => {
  const code = populationCode(req);
  const desk = deskOf(req.body);
  try {
    const refusal = await deskIdRefusal(code, desk);
    if (refusal) return problem(req, res, refusal);
    const updated = await query('UPDATE ops.population SET desk_entity_id = $2 WHERE code = $1', [code, desk]);
    /* ⚠️ an UPDATE matching nothing is not an error. Without this, setting a desk on a population that does
       not exist answers ok and changes nothing. [[feedback-silence-is-the-bug]] */
    if (!updated.rowCount) return problem(req, res, { status: 404, ...contract.words.noSuchPopulation(code) });
    forgetDesks();
    res.json({ ok: true, code, desk_entity_id: desk });
  } catch (err) {
    const refused = deskWriteRefusal(err);
    if (refused) return problem(req, res, refused);
    console.error('population desk:', err.code || '', err.message);
    problem(req, res, failed(err, req, 'Could not set the desk'));
  }
});

/* ⚠️ the same shape the database enforces, checked here too so the answer is a sentence rather than a
   constraint name. The database remains the authority — this is the courtesy, not the rule. */
function newPopulationRefusal(code, label, note) {
  if (!/^[a-z][a-z0-9_]{1,23}$/.test(code)) return { status: 400, ...contract.words.populationCodeUnusable() };
  if (!label) return { status: 400, ...contract.words.populationNeedsName() };
  if (!note) return { status: 400, ...contract.words.populationNeedsNote() };
  return null;
}

// @does A code, label and note (platform operators only) -> we add a new population to the registry -> the new population, or a sentence saying why not.
router.post('/populations', auth, rootGate, ...checked('POST /populations'), async (req, res) => {
  const asked = req.body || {};
  const code = String(asked.code || '')
    .trim()
    .toLowerCase();
  const label = String(asked.label || '').trim();
  const note = String(asked.note || '').trim();
  const refusal = newPopulationRefusal(code, label, note);
  if (refusal) return problem(req, res, refusal);
  try {
    /* ⚠️ is_live is never accepted from the request. The unique index permits one live world and would refuse
       it anyway, but a route that forwards the field is a route somebody will one day trust. */
    await query('INSERT INTO ops.population (code, label, note) VALUES ($1, $2, $3)', [code, label, note]);
    res.status(201).json({ ok: true, code, label });
  } catch (err) {
    if (err.code === '23505') return problem(req, res, { status: 409, ...contract.words.populationExists(code) });
    if (['42P01', '3F000', '42501'].includes(err.code)) return problem(req, res, { status: 409, ...contract.words.populationRegistryMissing() });
    console.error('population create:', err.code || '', err.message);
    problem(req, res, failed(err, req, 'Failed to add the population'));
  }
});

// @does Platform operators only -> we total businesses across the platform by class and population, refusing everyone else outright -> the cross-business MIS report.
router.get('/mis', auth, ...checked('GET /mis'), async (req, res) => {
  try {
    const gate = entitiesMis.gateOf(auth.entityOf(req));
    if (gate === 'no-root') return problem(req, res, { status: 404, ...contract.words.misNoRoot() });
    if (gate === 'not-root') return problem(req, res, { status: 403, ...contract.words.misNotRoot() });
    res.json(await entitiesMis.buildReport({ ...req.query, limit: require('../lib/page-limit').limitOf(Number(req.query.limit) || 100, 100, 500) }, req.id)); /* clamped here, where the register reads the cap; the report clamps the same value again (no change) */
  } catch (err) {
    problem(req, res, failed(err, req, 'Could not build the report'));
  }
});

/* every quota as a STATE, never a bare number — 'unset' must not read as 'unlimited'. See lib/plans.js. */
function quotasOf(plans, code) {
  const quotas = {};
  for (const key of ['entities', 'actors', 'chits_per_month', 'network_depth', 'suppliers']) {
    quotas[key] = plans.quotaOf(code, key);
  }
  return quotas;
}

/** the plan, vertical, kind and visibility of the caller's shop; empty when the read fails */
async function readEntitlementRow(shopId) {
  try {
    const found = await boundRead(query, shopId, 'SELECT plan, vertical, entity_kind, catalogue_visibility FROM identities WHERE identity_id = $1', [shopId]);
    return found.rows[0] || {};
  } catch (err) {
    log.fellBack(
      'entities GET /entitlements: the read failed — carried on without it',
      err
    ); /* pre-b229/b230 schema — the defaults below still describe the tier honestly */
    return {};
  }
}

/**
 * ⭐⭐ THE ENVELOPE, NOT JUST THE POINT INSIDE IT — govresolve's own distinction, and the reason this
 * endpoint is worth having. `basics` is the RESOLVED answer (one currency, one timezone); `allowed` is what
 * the constitution PERMITS. A screen that shows only the resolved value can display the currency and has no
 * way to offer the choice the layer actually allows.
 *
 * ⚠️ The keys are basics / allowed / jurisdiction — NOT `defaults`. I wrote `defaults` first, which would
 * have quietly reported `{}` for every entity: present, empty, and indistinguishable from "no envelope".
 */
/** what the shop's constitution permits (null when governance cannot be resolved, never guessed) */
async function readEnvelope(shopId) {
  try {
    const governance = await require('../lib/govresolve').resolveEntityGovernance(shopId);
    return (
      governance && {
        constitution: governance.constitution,
        installation: governance.installation || null,
        allowed: governance.allowed || {},
        basics: governance.basics || {},
        jurisdiction: governance.jurisdiction || null,
        capabilities: governance.capabilities || []
      }
    );
  } catch (err) {
    log.fellBack(
      'entities GET /entitlements: the helper failed — carried on without it',
      err
    ); /* governance unresolvable — reported as null rather than guessed */
    return null;
  }
}

/** the answer: the plan, its quotas as states, the envelope and the standing note that nothing gates on it */
function entitlementsAnswer(code, plan, row, quotas, envelope) {
  return {
    plan: code,
    name: plan.name,
    sellable: plan.sellable !== false,
    limited: plan.limited !== false,
    features: plan.features,
    quotas,
    vertical: row.vertical || 'general',
    entity_kind: row.entity_kind || null,
    envelope,
    /* ⚠️ THE MOST IMPORTANT FIELD HERE. Nothing in the product gates on any of the above. */
    enforced: false,
    note:
      'Reporting only — no route gates on plan today. lib/visibility-cap.js is the one reader and it is ' +
      'switched off after the outage its header records.'
  };
}

// @does Signed-in business -> we read its plan and work out each quota and what its rules allow -> the plan, the quota states and the allowed envelope.
router.get('/entitlements', auth, async (req, res) => {
  try {
    const shopId = auth.entityOf(req);
    const plans = require('../lib/plans');
    const row = await readEntitlementRow(shopId);
    const code = row.plan || plans.DEFAULT_PLAN;
    const plan = plans.plan(code); /* before the governance read, as it always was: a plan that throws sends no second statement */
    const quotas = quotasOf(plans, code);
    const envelope = await readEnvelope(shopId);
    res.json(entitlementsAnswer(code, plan, row, quotas, envelope));
  } catch (err) {
    problem(req, res, failed(err, req, 'Could not read entitlements'));
  }
});

router.openapi = { paths: contract.entities.pathsOf(), schemas: {} };

module.exports = router;
/* for tests/prefs-merge.test.cjs — the merge-patch split and its SQL */
module.exports.prefPatch = prefPatch;
module.exports.MERGE_PATCH_SQL = MERGE_PATCH_SQL;
module.exports.PREF_SETS = PREF_SETS;
module.exports.registerNew = registerNew; /* FX-AU1: tests/register-country-guess.test.cjs drives it with a stand-in db */
