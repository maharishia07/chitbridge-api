'use strict';
// OWNS      the one place that signs somebody in: verifyCredential (OTP or PIN, attempt lock), issueToken, openSession and signToken for every kind of login
// CALLED BY routes/actors.js, routes/catalogue.js, routes/entities.js, routes/signin.js
/**
 * ── ⭐⭐⭐ identity-auth.js — THE ONE PLACE THAT SIGNS SOMEBODY IN ─────────────────────────────────────────────
 * FLOW  a door (routes/signin.js · routes/catalogue.js) → verifyCredential → issueToken → openSession → signToken (a listed session, or a counted legacy token)
 * CARD 18-identity-sign-in-and-access/sign-in
 *
 * Athi, 2026-09-23, after "entity OTP is not accepting": *"we have to sign-in using <the test code> for entity id, if
 * it is co-assist, the pin number set by them in coassist page should work... always implemented in one go
 * everywhere — we already have that module I guess... a single library for all user id definition and login
 * process has been instantiated, do not reinvent."*
 *
 * He is right that the user-id HALF already exists: `lib/resolveuserid.js` classifies anything typed at a
 * login box (`docs/NAMESPACE.md` §4/§5) and `routes/actors.js`'s `splitLogin()` already asks it rather than
 * splitting `@` by hand. **This file adopts that, it does not replace it.**
 *
 * What did NOT exist is the LOGIN half once a kind is known:
 *
 *   routes/entities.js  looked up identity_type='entity' ONLY, OTP only, via lib/otp.js's raw DEV_OTP passthrough,
 *                        with its own naive `input.includes('@')` split that predates resolveuserid.js and
 *                        cannot tell a coassist's `bala@mayurbhavan` from a real email address
 *   routes/actors.js     already asks resolveuserid for the SPLIT, but OTP-vs-PIN, the attempt-lock and the
 *                        OTP generation are its own inline copy — not lib/dev-otp.js, the module written
 *                        specifically to stop a fixed test code surviving into a sealed environment
 *
 * ⭐ SO THIS FILE HOLDS: the ONE lookup that finds an entity OR a coassist from one typed string (built on
 * resolveuserid.classify(), never re-parsing '@' by hand), and the ONE verify (OTP or PIN, whichever this
 * identity needs) that both routes call. [[feedback-no-duplicate-functions]] [[feedback-adopt-dont-reinvent]]
 *
 * ⚠️ ZERO OPINIONS ABOUT TRANSPORT. Callers pass a `query` function and get back plain objects; nothing here
 * touches req/res, so the same rules run from /api/entities, /api/actors, or a future channel with no rewrite.
 */
const bcrypt = require('bcryptjs');
const log = require('./logger'), jwt = require('jsonwebtoken');
const { generateOTP, verifyOtp, SECRET_COLS, WITH_SECRET, SIGNIN_REFUSED_SENTENCE, MAX_OTP_ATTEMPTS } = require('./otp');
const { boundRead, boundEach, idArrayParams } = require('./bound-read'); // SEC-185: identities rows are read/written under their own binding
const signinLookup = require('./signin-lookup'); // SEC-184: the ONE pre-binding reader of identities (ops.signin_candidates, b857)
const { endedStatus } = require('./business-status'); // R2-03: an erased or closed business signs nobody in
const empCode = require('./employee-code');
const resolveuserid = require('./resolveuserid');
const handle = require('./handle');
const access = require('./access'); // FX-L2C: the level rides in the token and the person shape, so a screen can grey what the server will refuse

const MAX_PIN_ATTEMPTS = 5;
/** ⚠️ WIDENED 2026-09-23 to carry every field a JWT needs, for either identity_type — see issueToken(). A
 *  row missing actor_key/actor_role/actor_type is exactly how a coassist signing in through THIS door would
 *  have gotten a token actors.js's own /login never would have issued them. */
const IDENTITY_COLS = `identity_id, bridge_id, display_name, email, user_id, identity_type, parent_entity_id,
                       actor_key, actor_role, actor_type,
                       ${SECRET_COLS}, pin_attempts, pin_locked_at,
                       otp_expires_at, otp_attempts, owner_scope, status, break_status`;

/**
 * findEntityByNameOrHandle — the SAME resolution routes/entities.js already does for a typed entity name: try
 * the unique handle first, then display_name, refusing on ambiguity. Extracted so a coassist's `@entity` half
 * resolves through the identical rule, rather than a second copy that could drift from it.
 */
async function findEntityByNameOrHandle(query, name) {
  const byHandle = (await signinLookup.candidates(query, 'handle', name)).filter(isActiveEntity);
  if (byHandle.length) return { ok: true, entity: byHandle[0] };
  const byName = await signinLookup.candidates(query, 'name', name); // the function already keeps active entities only
  if (byName.length > 1) return { ok: false, ambiguous: true };
  if (byName.length === 0) return { ok: false, ambiguous: false };
  return { ok: true, entity: byName[0] };
}

/**
 * ⭐⭐ SEC-130 (P0) — isAccount(row): may this row be SIGNED IN TO? A party a shop minted (`~` handle, lib/local-identity.js mint():
 * "no account to sign in to") is not, even when the shop wrote a contact e-mail on it. The one question handle.isMinted() asks — the
 * same onRail/mayTrade ask — put to every sign-in lookup below and in routes/signin.js, so a mailbox never becomes a shop's record.
 */
const isAccount = (row) => !!row && !handle.isMinted(row.user_id);
/** a shop (entity) that is open: the rows a typed handle or name may name as the shop half of key@shop */
const isActiveEntity = (row) => !!row && row.identity_type === 'entity' && row.status === 'active';

/**
 * rowsOfCandidates — the credential columns of the people the lookup named, read BY ID in ONE statement (always run, even for an empty list, so a hit and a miss cost the same trip).
 * The lookup (lib/signin-lookup.js) answers who; this answers what the sign-in needs of them. `ids` keeps its order. `cols` defaults to IDENTITY_COLS.
 */
async function rowsOfCandidates(query, ids, cols) {
  const wanted = Array.from(new Set((ids || []).filter(Boolean)));
  const read = await boundEach(query, wanted, `SELECT ${cols || IDENTITY_COLS} FROM identities ${WITH_SECRET} WHERE identity_id = ANY($1::uuid[])`, idArrayParams, [wanted]);
  const byId = new Map(((read && read.rows) || []).map((person) => [person.identity_id, person]));
  return wanted.map((id) => byId.get(id)).filter(Boolean);
}

/* ── M14: the contact lookups findLoginIdentity() asks for a mobile number or an e-mail ─────────────────────────── */
/** the same shape lib/signin.js (the engine) calls a mobile: 8–15 digits once spaces, dashes and brackets are dropped, a + kept */
const MOBILE = /^\+?[0-9]{8,15}$/;
const mobileOf = (v) => {
  const d = String(v == null ? '' : v).replace(/[\s\-().]/g, '');
  return MOBILE.test(d) ? d : null;
};
/** is the documents table there to ask (lib/iddoc-verify.js available) — the migration may not have run; older tests' stub DBs have no schema reader */
async function docsAvailable() {
  try {
    return !!(await require('./iddoc-verify').available());
  } catch (e) {
    log.fellBack('identity-auth docsAvailable: the helper failed — answered no', e);
    return false;
  }
}
/**
 * byContact — every identity this contact proves, as IDENTITY_COLS rows, one per identity_id. `mobile` is the normalised number
 * (or null); `v` the typed string (an e-mail when not a mobile). The hashes are routes/identity-docs.js docHash() — the ONE hash
 * the PUT wrote (keys.js claimSeries reads it the same way) — of each spelling the PUT could have stored. A removed or deactivated employee is left out: the door would only refuse them.
 */
async function byContact(query, mobile, text) {
  const gone = (person) => person.identity_type === 'actor' && person.break_status && person.break_status !== 'active';
  const ids = new Set();
  const take = (rows) => rows.forEach((person) => person && person.identity_id && ids.add(person.identity_id));
  const docs = (await docsAvailable()) ? require('../routes/identity-docs') : null;
  const iddoc = require('./iddoc-verify');
  if (mobile) {
    const bare = mobile.replace(/^\+/, '');
    if (docs) (await iddoc.identitiesByVerifiedContact(query, 'PHONE', [docs.docHash('PHONE', bare), docs.docHash('PHONE', '+' + bare)])).forEach((id) => ids.add(id));
    take(await signinLookup.candidates(query, 'phone', bare)); // a customer by the mobile they gave (the function keeps customers only)
  } else {
    const email = text.toLowerCase();
    /* P1b row 6: an employee the owner added WITH an e-mail (POST /api/actors stores it in identities.email so the first code has somewhere to go) is found by that e-mail too: the code goes to the stored address, so possession is the proof, exactly as for an owner. */
    take((await signinLookup.candidates(query, 'email', email)).filter((person) => person.identity_type === 'entity' || person.identity_type === 'actor'));
    if (docs) (await iddoc.identitiesByVerifiedContact(query, 'EMAIL', [docs.docHash('EMAIL', email)])).forEach((id) => ids.add(id));
    take(await signinLookup.candidates(query, 'contact', email)); // a customer by the contact the storefront proved
  }
  return (await rowsOfCandidates(query, Array.from(ids))).filter((person) => isAccount(person) && !gone(person));
}
/** the parent shop of every offered row in ONE read (was one per row) → Map of identity_id → { display_name, user_id } */
async function parentsOf(query, rows) {
  const parentIds = Array.from(new Set(rows.filter((row) => row.parent_entity_id).map((row) => row.parent_entity_id)));
  const parentOf = new Map();
  if (parentIds.length)
    for (const row of (await boundEach(query, parentIds, 'SELECT identity_id, display_name, user_id FROM identities WHERE identity_id = ANY($1::uuid[])', idArrayParams, [parentIds])).rows) parentOf.set(String(row.identity_id), row);
  return parentOf;
}
/**
 * choicesOf — what the door shows when one contact is several people: `id` is the STORED id the page sends back (the grammar
 * travels here, never typed), `kind` a plain word, `name` the person, `shop` where. A removed or deactivated employee is not offered.
 */
async function choicesOf(query, rows) {
  const out = [], parentOf = await parentsOf(query, rows);
  for (const r of rows) {
    if (r.identity_type === 'actor' && r.break_status && r.break_status !== 'active') continue;
    let shop = r.display_name,
      parentHandle = null;
    if (r.parent_entity_id) {
      const p = parentOf.get(String(r.parent_entity_id));
      if (p) {
        shop = p.display_name;
        parentHandle = p.user_id;
      }
    }
    /* an employee row from before b260 has no user_id: the handle is MINTED by the one grammar module, never composed here */
    const minted = r.identity_type === 'actor' && !r.user_id && parentHandle ? require('./mintuserid').employee(r.actor_key, { user_id: parentHandle }) : null;
    const id = r.identity_type === 'actor' ? r.user_id || (minted && minted.handle) || null : r.identity_type === 'customer' ? r.email : r.user_id || r.email;
    if (!id) continue;
    out.push({
      id,
      kind: r.identity_type === 'actor' ? 'employee' : r.identity_type === 'customer' ? 'customer' : 'owner',
      name: r.display_name || '',
      shop: shop || ''
    });
  }
  return out;
}

/** a query that reads and never writes: a TEST of a secret on one of several accounts must count nothing on that account */
const readOnly = (query) => (sql, params) => (/^\s*(UPDATE|INSERT|DELETE)/i.test(sql) ? Promise.resolve({ rows: [] }) : query(sql, params));
/**
 * proveOnContact (SEC-143, Athi 2026-11-07: the chooser comes AFTER the secret) — the secret is tried on every account of a contact that is on
 * several, counting nothing on any account. → { opens: the accounts it opens, refusal: what to say when none does }.
 * A wrong secret costs the CONTACT one miss (dev-otp contactGuess*), never each account, so no other account is locked by it; a contact whose
 * budget is spent is refused without a try. A secret that was not sent counts none.
 */
/** the secret as typed: the code and the PIN, trimmed, '' when not sent */
const typedSecret = (secret) => ({ code: String(secret.otp == null ? '' : secret.otp).trim(), pin: String(secret.pin == null ? '' : secret.pin).trim() });
/**
 * CONTACT_HASHES — SEC-143 timing: every refusal at a door that takes a contact (an e-mail or a mobile) costs this many hash times, however many
 * accounts the contact holds (none, one, two, three PINs or a code). A contact on MORE accounts than this costs more (LIMITS: the pad is a floor).
 */
const CONTACT_HASHES = 3;
/** spends n hash times (the padding that makes every refusal at a contact door cost CONTACT_HASHES) */
async function padHashes(count) {
  for (let i = 0; i < count; i++) await spendCheckTime();
}
/** how many hashes a try of this secret on these accounts runs: one per PIN holder that is not locked, when a PIN was sent (verifyCredential's own rule) */
const hashesRun = (candidates, typed) => (typed.pin ? candidates.filter((account) => needsPin(account) && !pinLockActive(account)).length : 0);
/** proveOnContact: the secret tried on each account of a contact (nothing counted per account) → { opens, hashes, refusal } — see the block above */
async function proveOnContact(query, candidates, contact, secret) {
  const devOtp = require('./dev-otp');
  const typed = typedSecret(secret);
  if (await devOtp.contactGuessShut(contact)) return { opens: [], hashes: 0, refusal: { method: 'pin', left: 0, reason: 'CONTACT_LOCKED' } };
  const opens = [];
  for (const account of candidates) if ((await verifyCredential(readOnly(query), account, secret)).ok) opens.push(account);
  const hashes = hashesRun(candidates, typed);
  if (opens.length) {
    await devOtp.contactGuessRefund(contact); /* the secret was proven: it pays back ONE miss, not the count */
    return { opens, hashes };
  }
  if (typed.code || typed.pin) await devOtp.contactGuessMiss(contact);
  return { opens, hashes, refusal: { method: 'pin', left: 0, reason: typed.code || typed.pin ? 'CONTACT_WRONG' : 'OTP_REQUIRED' } }; /* method pin + left: the door adds no hash of its own; the pad below does */
}
/** what a contact finds: one person, or several (SEC-143: the candidates, for the door to try the secret on), or nothing (null) */
async function contactResult(query, mobile, text) {
  const found = await byContact(query, mobile, text);
  if (found.length === 1) return { identity: found[0], ambiguous: false, via: 'contact' };
  if (found.length > 1) return { identity: null, ambiguous: true, via: 'contact', contact: mobile || text.toLowerCase(), candidates: found };
  return null;
}
/**
 * findLoginIdentity — the ONE lookup, for anything resolveuserid.classify() can tell apart.
 *
 *   a real email           → identities.email, identity_type='entity' (unchanged from today)
 *   a stored handle        → identities.user_id, exact match, ANY identity_type — this alone already finds a
 *                             coassist typed in the b260 form (`bala@mayurbhavan.br`), no classify() needed
 *   `key@entity`, unsuffixed → resolveuserid says `employee_typed`; resolve the entity half exactly as
 *                             routes/actors.js's splitLogin() already does, then the actor scoped under it
 *
 * Returns { identity, ambiguous } — `ambiguous: true` means stop and ask for the fuller form, never guess.
 *
 * ⭐ ctx.shop (P1b · M202, DECISIONS 2026-10-08 "the ID grammar is added behind the scenes"): when the door NAMES the shop (the till's own
 * counter, or a name picked from the shop's own list) a bare short id (`asha01`) is asked as `asha01@<shop>` FIRST — the shop's own staff
 * by the id they type. A bare id with no shop context, a mobile and an e-mail are untouched; nothing here ever looks in another shop.
 */
async function findLoginIdentity(query, input, ctx) {
  const text = String(input == null ? '' : input).trim();
  if (!text) return { identity: null, ambiguous: false };
  const shop = String((ctx && ctx.shop) || '')
    .trim()
    .toLowerCase();
  /* ⚠️ was /[@s]/ — which refused every shop with the letter s in its handle (mayur-restaurant), so the
     bare-id path never fired for most shops. \s (whitespace) was meant. And the handle is COMPOSED by the one
     builder (lib/mintuserid.employee — the namespace guard's rule), never by hand with '@'. */
  if (shop && shop.length <= 120 && !/[@\s]/.test(shop) && !text.includes('@') && !mobileOf(text)) {
    const made = require('./mintuserid').employee(text, { user_id: shop });
    if (made && made.handle) {
      const own = await findLoginIdentity(query, made.handle);
      if (own.identity || own.ambiguous) return own;
    }
  }

  /**
   * ── ⭐⭐⭐ M14 — A MOBILE NUMBER OR AN E-MAIL FINDS THE PERSON BEHIND IT (DECISIONS 2026-10-08, Athi: *"only the mobile
   * number or email should be used for sign-in … .br / .cr can be combined behind the scene"*). A person types the contact;
   * the stored id, grammar and all, is found here and never typed. What counts as "their" contact:
   *   · the account's own sign-in e-mail (identities.email, an entity — exactly today's lookup)
   *   · a VERIFIED identity document, PHONE or EMAIL (lib/iddoc-verify.js identitiesByVerifiedContact — M18's one reader;
   *     a contact typed into a form but never proved by a code opens nothing)
   *   · a customer's own contact (identities.phone / otp_contact — proved by the code the storefront sent to it)
   * ⚠️ SEVERAL IDENTITIES ON ONE CONTACT → { ambiguous: true, choices } — the door asks WHICH, never guesses (an owner here
   * who is an employee there is the ordinary case). `via: 'contact'` tells the door the row came from here.
   * ⚠️ A string that is neither (a user id, key@Shop, a name) goes through the lookups below exactly as before.
   */
  const mobile = mobileOf(text);
  if (mobile || text.includes('@')) {
    const byTheContact = await contactResult(query, mobile, text);
    if (byTheContact) return byTheContact;
  }

  const byHandle = (await rowsOfCandidates(query, (await signinLookup.candidates(query, 'handle', text)).map((person) => person.identity_id))).filter(isAccount);
  if (byHandle.length) return { identity: byHandle[0], ambiguous: false };

  // ⚠️ ONLY NOW does the grammar get asked — exact matches above cover every already-known handle without it.
  const c = resolveuserid.classify(text);
  if (c.kind === 'customer') {
    /* the stored .cr handle (identities.email, mintuserid.customer) — what the chooser hands back for a customer */
    const custIds = (await signinLookup.candidates(query, 'email', text.toLowerCase())).filter((person) => person.identity_type === 'customer').map((person) => person.identity_id);
    return { identity: (await rowsOfCandidates(query, custIds))[0] || null, ambiguous: false };
  }
  if (c.kind === 'employee' || c.kind === 'employee_typed') {
    const e = await findEntityByNameOrHandle(query, c.at);
    if (!e.ok) return { identity: null, ambiguous: !!e.ambiguous };
    const actor = await boundRead(query, e.entity.identity_id, 
      `SELECT ${IDENTITY_COLS} FROM identities ${WITH_SECRET}
       WHERE actor_key = $1 AND parent_entity_id = $2 AND identity_type = 'actor'`,
      [c.actor_key, e.entity.identity_id]
    );
    return { identity: actor.rows[0] || null, ambiguous: false };
  }

  return { identity: null, ambiguous: false };
}

/** ⭐ the one question that decides what happens next. A coassist who has never signed in has no PIN yet — OTP,
 *  same as an entity, exactly once — and sets a PIN afterwards on their own Co-assists page, not here. */
function needsPin(identity) {
  return !!(identity && identity.identity_type === 'actor' && identity.pin_hash);
}

/**
 * issueOtp — writes a fresh code and returns it. The ONE call site for "make a code exist", so the fixed test
 * code (lib/dev-otp.js) reaches every flow that can request one, not just the ones somebody remembered.
 * ⚠️ 'entity' kind for both an entity AND a first-time coassist — dev-otp.js has no separate coassist default,
 * and inventing one changes what a shopkeeper types for no reason anyone asked for.
 */
async function issueOtp(query, identity, ttlMs, kind) {
  /* M14: a CUSTOMER's fixed test code is its own (DEV_OTP_CUSTOMER, lib/dev-otp.js) — the storefront's door has always used it */
  const otp = generateOTP(kind || 'entity');
  const expires = new Date(Date.now() + (ttlMs || 60 * 60 * 1000));
  const kept = await empCode.codeSet(identity.identity_id, otp, 1); /* A11: kept as the keyed hash, like the staff code */
  await boundRead(query, identity.identity_id, `UPDATE identities SET ${kept.sql}, otp_expires_at = $2, otp_attempts = CASE WHEN otp_expires_at IS NULL OR otp_expires_at < NOW() THEN 0 ELSE COALESCE(otp_attempts, 0) END WHERE identity_id = $3`, [kept.value, expires, identity.identity_id]);
  return otp;
}
/**
 * ⭐ heldOtp — the LIVE first-time code this identity already holds, or null. PURE: reads the row, writes nothing.
 * TOP-CORRECT (2026-10-14): an employee's first sign-in used to call issueOtp and OVERWRITE the code the admin had just shared
 * (POST /api/actors mints it; reset-otp and reset-pin re-mint it) — the admin reads one code off the screen, the employee types
 * it, and a different one is in the row. Now the door keeps a held code and issues only when there is none. Live = the rule
 * routes/actors.js already shows as 'pending': a code, and no expiry or one still ahead. A SEALED environment never keeps a fixed
 * test code (lib/dev-otp isFixedCode) — it re-issues, as before.
 * SEC-106: a code kept as a hash cannot be read back, so this answers null for it; holdsLiveCode says it is there.
 */
function heldOtp(identity) {
  const code = identity && identity.otp_code ? String(identity.otp_code).trim() : '';
  if (!code) return null;
  const exp = identity.otp_expires_at ? new Date(identity.otp_expires_at).getTime() : null;
  if (exp != null && !(exp > Date.now())) return null;
  const devOtp = require('./dev-otp');
  if (devOtp.isSealed() && devOtp.isFixedCode(code)) return null;
  return code;
}

/** SEC-106: does this person hold a live first code (plain or hashed)? A hashed one cannot be read back or e-mailed again, only replaced. */
function holdsLiveCode(identity) {
  if (heldOtp(identity)) return true;
  const expiresMs = identity && identity.otp_expires_at ? new Date(identity.otp_expires_at).getTime() : null;
  /* a hash that cannot be checked (the key has gone) is not a live code: the ask then makes a fresh plain one, so nobody is locked out */
  return Boolean(identity && identity.otp_code_hash) && require('./vaultcrypto').isConfigured() && (expiresMs == null || expiresMs > Date.now());
}

/**
 * verifyCredential — OTP or PIN, whichever this identity needs, ONE attempt-lock shape either way.
 * Returns { ok:true } or { ok:false, status, message, use_pin? }.
 */
/*
 * ⭐ M06: THE ONE PIN ENGINE. routes/actors.js /login had its own bcrypt + attempt-lock copy (L824-852); it is gone, and
 * /api/actors/login now answers through this function like every other door. Each refusal carries `reason`
 * (PIN_REQUIRED · PIN_LOCKED · PIN_WRONG · OTP_WRONG · OTP_LOCKED · OTP_EXPIRED), `method` and, for a wrong PIN, `left` —
 * so a door can keep its own words (routes/signin.js WORDS) while the rule, the count and the lock stay here, once.
 */
let decoyHash = null;
/** SEC-81: spend the time a real PIN check spends, so an unknown account takes about as long to refuse as a wrong PIN does */
async function spendCheckTime() {
  decoyHash = decoyHash || (await hashPin('decoy-pin'));
  await bcrypt.compare('0000', decoyHash);
}

/**
 * parentNames — ACC-234: an actor (an auditor's trial seat, a co-assist) is typed as key@business, a name the TESTER_NAMES list never carries;
 * the allow-list names the BUSINESS. So for an actor the tester door also asks the parent business's own e-mail / user id / bridge id. Same gate
 * (TESTER_CODE set, name listed, guess limit, account lock): nothing opens that the business's own tester sign-in did not already open, and an
 * entity, a customer or an actor with no parent gets nothing extra. NOT a production lock: the door opens wherever TESTER_CODE is set,
 * production included (DECISIONS 2026-10-14: a testing-phase door, TESTER_CODE and TESTER_NAMES are removed before real users).
 */
async function parentNames(query, identity) {
  if (!identity || identity.identity_type !== 'actor' || !identity.parent_entity_id) return [];
  const found = await boundRead(query, identity.parent_entity_id, 'SELECT email, user_id, bridge_id FROM identities WHERE identity_id = $1', [identity.parent_entity_id]);
  const parent = found.rows[0] || {};
  return [parent.email, parent.user_id, parent.bridge_id].filter(Boolean);
}

/**
 * actorOtpCheck — verifyOtp for an actor with the parent business's names, under ONE guess budget per business as well as the actor's own (ASVS V2.2.1):
 * a business whose budget is spent is asked WITHOUT its names (the tester door is shut, the stored code still works); a refusal on an open door counts one miss against the business.
 */
async function actorOtpCheck(query, identity, typedCode, name) {
  const devOtp = require('./dev-otp');
  const parent = identity.identity_type === 'actor' ? identity.parent_entity_id : null;
  const parents = await parentNames(query, identity);
  const shut = parent && parents.length ? await devOtp.parentGuessShut(parent) : false;
  const names = [name].concat(shut ? [] : parents);
  const check = await verifyOtp(query, identity, typedCode, { names });
  if (parent && parents.length && devOtp.testerDoorOpenFor(names)) await countAtTesterDoor(devOtp, parent, parents, typedCode, check, shut);
  return check;
}

/** countAtTesterDoor — the business budget is the TESTER door's: only a tester-code success resets it (a seat's own stored code must not
 *  wipe a guesser's count), a refusal on an open door counts one miss, and an already-locked actor is not a fresh guess at the door. */
async function countAtTesterDoor(devOtp, parent, parents, typedCode, check, shut) {
  if (check.reason === 'OTP_LOCKED') return;
  if (check.ok) {
    if (devOtp.testerCodeOk(typedCode, parents)) await devOtp.parentGuessReset(parent);
  } else if (!shut) await devOtp.parentGuessMiss(parent);
}

/**
 * countWrongPin — PPL-30: ONE statement counts a wrong PIN and locks at MAX_PIN_ATTEMPTS, so parallel wrong tries cannot all be tested before the lock (ASVS V2.2.1).
 * Returns the row { pin_attempts, pin_locked_at } after the count, or null when the person was already locked (nothing counted).
 */
/**
 * M3 (VERIFY-GF-MONEY-SECURITY): the PIN lock is TIMED, not permanent (NIST 800-63B 5.2.2 throttling; a stranger who types 5 wrong PINs for key@shop
 * no longer shuts that person out for good). The lock lasts PIN_LOCK_MS x 2^(pin_attempts - MAX_PIN_ATTEMPTS), capped at PIN_LOCK_MAX_MS, and attempts are
 * kept until a right PIN, so each relock doubles. The owner's reset (routes/actors.js reset-pin) is the unlock.
 */
const PIN_LOCK_MS = 15 * 60 * 1000;
const PIN_LOCK_MAX_MS = 24 * 60 * 60 * 1000;
function pinLockMs(attempts) {
  const over = Math.max(0, Number(attempts || 0) - MAX_PIN_ATTEMPTS);
  return Math.min(PIN_LOCK_MAX_MS, PIN_LOCK_MS * 2 ** Math.min(over, 12));
}
/** pinLockActive(row) — locked now: a lock time inside its window */
function pinLockActive(row) {
  if (!row || !row.pin_locked_at) return false;
  const at = new Date(row.pin_locked_at).getTime();
  return Number.isNaN(at) ? true : Date.now() < at + pinLockMs(row.pin_attempts); /* a lock time that cannot be read stays locked: fail closed */
}
/**
 * liftExpiredPinLock — GF-SECURITY#L73 (retest 25 Nov): the lift used to read `pin_locked_at = $2` with the row's JS Date. node-postgres hands a
 * timestamp back at MILLISECOND precision, the column holds MICROSECONDS, so the equality never matched, the lock never lifted and a right PIN
 * was refused at 33 min against a 15 min window (every refusal after the window was the conditional spend below finding the marker still set).
 * Now the stored time is compared to NOW() inside the database: it lifts only a lock whose own window (pinLockMs) is over, so a relock made
 * by another request meanwhile (locked at NOW()) is untouched (M2) and no JS time is ever compared to a stored one.
 */
async function liftExpiredPinLock(query, identity) {
  return boundRead(
    query,
    identity.identity_id,
    "UPDATE identities SET pin_locked_at = NULL WHERE identity_id = $1 AND pin_locked_at IS NOT NULL AND pin_locked_at <= NOW() - ($2::float8 * interval '1 millisecond')",
    [identity.identity_id, pinLockMs(identity.pin_attempts)]
  );
}
async function countWrongPin(query, identityId) {
  const done = await boundRead(query, identityId, 
    `UPDATE identities SET pin_attempts = pin_attempts + 1,
       pin_locked_at = CASE WHEN pin_attempts + 1 >= $2 THEN NOW() ELSE pin_locked_at END
     WHERE identity_id = $1 AND pin_locked_at IS NULL RETURNING pin_attempts, pin_locked_at`,
    [identityId, MAX_PIN_ATTEMPTS]
  );
  return done.rows && done.rows[0] ? done.rows[0] : null;
}

/** wrongPinRefusal — the refusal for a wrong PIN, from the row countWrongPin returned (null: already locked by an earlier try, nothing counted) */
function wrongPinRefusal(row) {
  const locked = !row || !!row.pin_locked_at;
  return {
    ok: false,
    status: 400,
    use_pin: true,
    method: 'pin',
    reason: locked ? 'PIN_LOCKED' : 'PIN_WRONG',
    left: Math.max(0, MAX_PIN_ATTEMPTS - (row ? row.pin_attempts : MAX_PIN_ATTEMPTS)),
    locked_now: !!(row && row.pin_locked_at),
    message: SIGNIN_REFUSED_SENTENCE // SEC-81: the count (left) stays for the log; the door says one thing
  };
}

function endedRefusal(identity) {
  return { ok: false, status: 400, message: SIGNIN_REFUSED_SENTENCE, method: needsPin(identity) ? 'pin' : 'otp', reason: 'BUSINESS_ENDED' };
}

/** the PIN door of verifyCredential: a PIN typed, not locked, matching; a wrong one counts a miss (SEC-81) */
async function verifyPin(query, identity, typedPin) {
  const p = String(typedPin == null ? '' : typedPin).trim();
  if (!p) return { ok: false, status: 400, message: 'Enter your PIN.', use_pin: true, method: 'pin', reason: 'PIN_REQUIRED' };
  if (pinLockActive(identity)) return { ok: false, status: 400, message: SIGNIN_REFUSED_SENTENCE, method: 'pin', reason: 'PIN_LOCKED' };
  /* the window is over: lift the marker (attempts stay, so the next wrong try relocks for twice as long) */
  if (identity.pin_locked_at) await liftExpiredPinLock(query, identity); /* the window is checked IN SQL (see liftExpiredPinLock): a JS Date never goes back into a comparison with the stored microsecond time */
  const match = await bcrypt.compare(p, identity.pin_hash);
  if (!match) {
    return wrongPinRefusal(await countWrongPin(query, identity.identity_id));
  }
  /* M2: the compare ran on the row read BEFORE this request; the lock is re-checked IN the write, so a try that matched after parallel wrong ones locked the seat is refused (a conditional update, not a stale read) */
  const done = await boundRead(query, identity.identity_id, `UPDATE identities SET pin_attempts = 0, last_active_at = NOW() WHERE identity_id = $1 AND pin_locked_at IS NULL RETURNING identity_id`, [identity.identity_id]);
  if (done && done.rowCount === 0) return { ok: false, status: 400, message: SIGNIN_REFUSED_SENTENCE, method: 'pin', reason: 'PIN_LOCKED' };
  return { ok: true };
}

/**
 * OWNER-LOCK L12/L17: unlockPin — the lock PIN of a signed-in OWNER, checked by the SAME verifyPin (lock window, doubling relock, shared pin_attempts) but never by verifyCredential,
 * so a typo at the lock is not counted against the sign-in budget (D5). → { ok } | { ok:false, reason: NO_PIN | PIN_REQUIRED | PIN_WRONG | PIN_LOCKED, left?, limit } where limit says the session must end.
 */
async function unlockPin(query, identity, typedPin) {
  if (!identity || !identity.pin_hash) return { ok: false, status: 409, reason: 'NO_PIN', limit: false };
  const r = await verifyPin(query, identity, typedPin);
  if (r.ok) return r;
  return Object.assign({}, r, { limit: r.reason === 'PIN_LOCKED' || r.locked_now === true });
}

/**
 * verifyCredential — the one sign-in check. M1 follow-up: ONE attempt counter, never reset by an ask — an ACCOUNT budget (lib/account-budget.js) sits over the per-code and per-PIN ones:
 * spent -> refused untried (counts nothing more); a wrong code or PIN counts one; a right secret of the person's own clears it. Absent column: as before.
 */
async function verifyCredential(query, identity, creds = {}) {
  if (endedStatus(identity.status)) return endedRefusal(identity);
  const budget = require('./account-budget');
  if (await budget.spent(query, identity.identity_id)) return { ok: false, status: 400, message: SIGNIN_REFUSED_SENTENCE, method: needsPin(identity) ? 'pin' : 'otp', reason: 'ACCOUNT_BUDGET' };
  const r = await credentialCheck(query, identity, creds);
  if (r.ok) { if (!r.via) await budget.clear(query, identity.identity_id); }
  else if (r.reason === 'OTP_WRONG' || r.reason === 'PIN_WRONG' || r.counted === true) await budget.miss(query, identity.identity_id);
  return r;
}
/** credentialCheck — checks the typed code or PIN (or name) against what this identity may use; answers { ok, ... } and never records a miss itself */
async function credentialCheck(query, identity, { otp, pin: pinTyped, name } = {}) {
  /* R2-03: an erased or closed business signs nobody in, and a good code never wakes it (the sign-in below sets status 'active'). The same sentence
     as a wrong code and no miss counted: the door says nothing of why (SEC-81, SEC-139). A co-assist of such a business is stopped by auth on its first request. */
  if (endedStatus(identity.status)) return endedRefusal(identity);
  if (needsPin(identity)) return verifyPin(query, identity, pinTyped);
  // ⭐ OTP path — lib/otp.js's own attempt cap and constant-time compare, unchanged and still tested there.
  // SEC1: `name` is what the person typed at the door — TESTER_NAMES matches it (lib/dev-otp.js testerCodeOk, inside verifyOtp)
  /* SEC-139: a code that was not sent counts no miss (not on the account, not at the tester door): it is refused, never tried */
  if (!String(otp == null ? '' : otp).trim()) return { ok: false, status: 400, message: SIGNIN_REFUSED_SENTENCE, method: 'otp', reason: 'OTP_REQUIRED' };
  const check = await actorOtpCheck(query, identity, otp, name);
  if (!check.ok) return Object.assign({ method: 'otp' }, check);
  /* M2: the budget is re-checked IN the spend, not on the row read before the request: a right code that arrives after parallel wrong ones used the guesses is refused */
  const spentRow = await boundRead(query, identity.identity_id, 
    `UPDATE identities SET otp_code = NULL${await empCode.clearSql()}, otp_expires_at = NULL, otp_attempts = 0,
     status = 'active', last_active_at = NOW() WHERE identity_id = $1 AND (COALESCE(otp_attempts, 0) < $2 OR $3::boolean) RETURNING identity_id`,
    [identity.identity_id, MAX_OTP_ATTEMPTS, !!check.via]
  );
  if (spentRow && spentRow.rowCount === 0) return { ok: false, status: 400, message: SIGNIN_REFUSED_SENTENCE, method: 'otp', reason: 'OTP_LOCKED' };
  return check.via ? { ok: true, via: check.via } : { ok: true };
}

/** SEC-136 · the code a signin_events 'in' row carries when the secret was not the person's own: VIA_TESTER_CODE / VIA_INSTALLER_TOKEN (null for a normal code or PIN) */
const viaCode = (openedBy) => (openedBy ? 'VIA_' + (openedBy === 'installer' ? 'INSTALLER_TOKEN' : 'TESTER_CODE') : null);

/** the one PIN hash (bcrypt, cost 10 — as set-pin and change-pin always wrote it) and the one compare */
const PIN_COST = 10;
const hashPin = (typed) => bcrypt.hash(String(typed), PIN_COST);
const pinMatches = (typed, hash) => (hash ? bcrypt.compare(String(typed == null ? '' : typed), hash) : Promise.resolve(false));
/**
 * S7 (VERIFY-EL-SECURITY): a PIN anyone tries first. 0000, 1111 (all one digit), 1234 / 4321 / 3579-style runs (each digit one step from the last, up or down), 1212 and 1122 patterns,
 * and the keypad column 2580 are refused when a PIN is SET (the lock only slows a guesser; it cannot make 1234 safe). → the reason sentence, or null when the PIN is fine.
 */
const isCountingRun = (digits) => Math.abs(digits[1] - digits[0]) === 1 && digits.every((x, i) => i === 0 || x - digits[i - 1] === digits[1] - digits[0]);
const isPairPattern = (digits) => (digits[0] === digits[2] && digits[1] === digits[3]) || (digits[0] === digits[1] && digits[2] === digits[3]);
/** OWNER-LOCK L15/L18: a 6-digit lock PIN is weak when it is one digit, a counting run, or a repeat of a 1-, 2- or 3-digit block (121212, 112233 as pairs) */
const isBlockRepeat = (digits) => [2, 3].some((n) => digits.length % n === 0 && digits.every((x, i) => x === digits[i % n])) || (digits.length === 6 && digits[0] === digits[1] && digits[2] === digits[3] && digits[4] === digits[5]);
const weakShort = (text, digits) => digits.every((x) => x === digits[0]) || isCountingRun(digits) || isPairPattern(digits) || text === '2580';
const weakLong = (digits) => digits.every((x) => x === digits[0]) || isCountingRun(digits) || isBlockRepeat(digits);
function weakPinReason(typed, length) {
  const text = String(typed == null ? '' : typed);
  const want = length || 4;
  if (!new RegExp('^[0-9]{' + want + '}$').test(text)) return null; /* shape is the route's own check */
  const digits = text.split('').map(Number);
  const weak = want === 4 ? weakShort(text, digits) : weakLong(digits);
  if (weak) return want === 4 ? 'Choose a PIN that is not easy to guess: not 0000, 1234, a repeated or counting-up/down pattern.' : 'Choose a PIN that is not easy to guess: not 000000, 123456, a repeated or counting-up/down pattern.';
  return null;
}
/** an express-validator .custom(): throws the sentence for a weak PIN (the 4-digit actor rule) */
const notWeakPin = (value) => {
  const why = weakPinReason(value, 4);
  if (why) throw new Error(why);
  return true;
};
/** OWNER-LOCK L13/L20: the ONE PIN length rule, keyed on identity type: a co-assist signs in with 4 digits, an owner locks the screen with 6. Routes and the web read it here, never a bare 4 or 6. */
const PIN_LENGTH = { actor: 4, entity: 6 };
function pinRule(identityType) {
  const length = PIN_LENGTH[identityType] || PIN_LENGTH.actor;
  return { length, weak: (typed) => weakPinReason(typed, length), notWeak: (value) => { const why = weakPinReason(value, length); if (why) throw new Error(why); return true; } };
}
/** setPin — a new PIN for this identity: attempts reset, lock cleared (moved from routes/actors.js set-pin, M06) */
async function setPin(query, identity_id, pin, opts) {
  const pin_hash = await hashPin(pin);
  await boundRead(query, identity_id, 
    `UPDATE identities
     SET pin_hash = $1, pin_set_at = NOW(),
         pin_attempts = 0, pin_locked_at = NULL
     WHERE identity_id = $2`,
    [pin_hash, identity_id]
  );
  if (opts && opts.lockOnly) return; /* OWNER-LOCK: a screen-lock PIN is not a sign-in proof, so it never clears the sign-in guess budget */
  await require('./account-budget').clear(query, identity_id); /* the owner's reset (or the person's own first PIN) clears the account budget too */
}

/**
 * ── ⭐⭐ ONE SPLITTER FOR WHAT SOMEBODY TYPES AT A SIGN-IN BOX (moved from routes/actors.js, M06) ──────────────────
 * Athi, 2026-09-15: *"can you ensure that no different place has another logic for naming convention."* So the split asks
 * lib/resolveuserid.js's grammar; a shape it does not know is halved at the first '@', exactly as split('@') did.
 */
function splitLogin(username) {
  const c = resolveuserid.classify(username);
  if (c.kind === 'employee' || c.kind === 'employee_typed') {
    return { actor_key: c.actor_key, entity_name: c.at };
  }
  const s = String(username == null ? '' : username);
  const at = s.indexOf('@');
  return at < 0 ? { actor_key: s, entity_name: undefined } : { actor_key: s.slice(0, at), entity_name: s.slice(at + 1) };
}

/**
 * ── ⭐⭐⭐ issueToken — THE ONE PLACE A SIGN-IN BECOMES A TOKEN ([capability: sign-in], 2026-09-23) ────────────
 *
 * Athi: *"it has to be part of identity auth js."* Right — this was the exact bug that would have recurred.
 * routes/entities.js's /verify built its own jwt.sign() call, and the first version of today's fix left
 * `parent_entity_id` out of it: harmless for an entity, but for a coassist it means
 * `auth.entityOf(req) = req.identity.parent_entity_id || req.identity.identity_id` silently falls through to
 * the COASSIST's OWN id — every authed route after sign-in, starting with the one this whole redesign exists
 * for (`POST /api/till/enrol`), would then act on the wrong "whose data is this".
 *
 * ⚠️ ONE FUNCTION, so that mistake can only ever be made once. It takes the identity row this file's own
 * findLoginIdentity() already returns and builds the complete, correct payload for whichever identity_type it
 * is — including the one extra lookup an ACTS-FOR identity needs (their parent's name and bridge id, for a
 * screen to show which shop this now is) — so no caller assembles a JWT by hand again.
 *
 * ⚠️⚠️ NOT ONLY A COASSIST ACTS FOR A PARENT. A storefront CUSTOMER does too — routes/catalogue.js minted its
 * own JWT, twice, with `parent_entity_id: entity.identity_id` written out by hand both times. It happened to
 * get the field right, which is not the same as it being safe: a third hand-built copy is a third place the
 * SAME mistake can be made once more. `ACTS_FOR_PARENT` is the one list that decides which identity_types
 * carry a parent at all; the actor-only fields (actor_key/role/type) stay actor-only underneath it.
 */
const ACTS_FOR_PARENT = ['actor', 'customer'];
/**
 * ⭐⭐ M05 (D3, 2026-10-07) — issueToken(query, identity, { device_id, surface, ua, label }) — A DEVICE THAT NAMES ITSELF GETS
 * A SESSION: the token carries kind:'person' + jti + device_id + surface, its life is 30 d on surface 'till' and 7 d
 * elsewhere, and the jti is LISTED under the device in the shop's policy_flags.devices (lib/person-session.js) — so it can
 * be logged out, renewed and revoked. Without a device id the token is exactly today's (legacy: 7 d, no jti, unlisted):
 * a page that never named its device would not send X-Device-Id either, and a bound token would 401 every request.
 * ⚠️ K-SEC PR A: IF THE LISTING CANNOT BE WRITTEN, THE SIGN-IN IS REFUSED (503 SESSION_NOT_LISTED, try again) — it is never
 * downgraded to a legacy token. A REVOKED device answers 403 DEVICE_REVOKED: the owner removed it. Every legacy token still
 * issued (no device id, or a customer) is counted (person-session noteLegacyMint) so the day it reaches 0 is visible.
 * Customers (storefront) are not person sessions — their token is unchanged, counted apart.
 */
const SESSION_TYPES = ['entity', 'actor'];
/** issueToken — sign the token for a person who just proved themselves, opening a listed session; an owner's screen-lock counter is cleared when the session opens */
async function issueToken(query, identity, opts) {
  const base = {
    identity_id: identity.identity_id,
    bridge_id: identity.bridge_id,
    display_name: identity.display_name,
    email: identity.email || null,
    identity_type: identity.identity_type,
    owner_scope: identity.owner_scope || identity.identity_type
  };
  if (ACTS_FOR_PARENT.includes(identity.identity_type)) {
    let parent = { display_name: null, bridge_id: null };
    /* ⚠️ THE SIGN-IN LOOKUP (IDENTITY_COLS) CARRIES NO hat / access_level — so the claim below read "editor" for every co-assist (the real
       walk FX-L2C saw a viewer's page live while the server refused). One guarded read, actors only, only when the row lacks the level;
       pre-b173 the column is absent and the hat alone decides (lib/access.FROM_HAT). The identity row is widened in place, so
       personShape() after this says the same level. */
    if (identity.identity_type === 'actor' && identity.access_level === undefined) {
      try {
        const lvlCol = await require('./schema').hasColumn('identities', 'access_level');
        const r = await boundRead(query, identity.identity_id, `SELECT hat${lvlCol ? ', access_level' : ''} FROM identities WHERE identity_id = $1`, [identity.identity_id]);
        if (r.rows[0]) {
          identity.hat = r.rows[0].hat;
          if (lvlCol) identity.access_level = r.rows[0].access_level;
        }
      } catch (e) {
        log.fellBack('identity-auth issueToken: the read failed — carried on without it', e); /* the token is still issued; the claim falls back to the hat, the server decides on the row */
      }
    }
    try {
      const p = await boundRead(query, identity.parent_entity_id, 'SELECT display_name, bridge_id FROM identities WHERE identity_id = $1', [identity.parent_entity_id]);
      if (p.rows[0]) parent = p.rows[0];
    } catch (e) {
      log.fellBack('identity-auth issueToken: the read failed — carried on without it', e); /* a token is still issued — the screen just cannot NAME the shop until the next read */
    }
    Object.assign(base, {
      ...(identity.identity_type === 'actor'
        ? /* ⭐ access_level IN THE TOKEN (FX-L2C): CB CRM greys + Add lead / Move to… / Log from this claim; the server still decides each
           write on the ROW (middleware/auth.js re-reads it per request), so a stale claim after a PATCH can only grey too little, never allow */
          { actor_key: identity.actor_key, actor_role: identity.actor_role, actor_type: identity.actor_type, access_level: access.levelOf(identity) }
        : {}),
      parent_entity_id: identity.parent_entity_id,
      parent_entity_name: parent.display_name,
      parent_bridge_id: parent.bridge_id
    });
  }
  const o = opts || {},
    sessions = require('./person-session'),
    device_id = sessions.deviceIdOf(o.device_id);
  if (device_id && SESSION_TYPES.includes(identity.identity_type)) return signToken(base, await openSession(identity, device_id, o));
  /* SEC-113 (18 Nov 2026): a person (entity or actor) sign-in with no device id FAILS CLOSED: 400 NO_DEVICE, never an unlisted, unrevocable token (OWASP ASVS 4.0 v3.3.1/3.3.4 and 3.7: a session must be terminable and listed; ASVS 5.0 v7.4.1, v7.4.3). Only the storefront customer token (not a person session) is still minted unlisted, counted apart. */
  if (SESSION_TYPES.includes(identity.identity_type)) throw Object.assign(new Error('This device did not say who it is. Sign in again.'), { status: 400, code: 'NO_DEVICE' });
  sessions.noteLegacyMint(identity.identity_type, 'not a person session');
  return signToken(base, null);
}

/** OWNER-LOCK Q2: a new owner session clears the screen-lock counter and lock, for every owner alike (with or without a PIN); never auth_fail_count, never in verifyCredential. A failed clear never blocks a sign-in. */
async function clearLockCounter(query, identity) {
  if (identity.identity_type !== 'entity') return;
  try {
    await boundRead(query, identity.identity_id, 'UPDATE identities SET pin_attempts = 0, pin_locked_at = NULL WHERE identity_id = $1', [identity.identity_id]);
  } catch (e) {
    log.fellBack('identity-auth issueToken: the lock counter was not cleared — carried on', e);
  }
}

/**
 * openSession(identity, device_id, opts) → the listed session issueToken signs (lib/person-session open).
 * ⭐ K-SEC PR A (critic C10): a device that named itself never gets a legacy token because our listing failed — that token
 * could not be logged out or revoked, and it is the one the refusal will turn away. Throws DEVICE_REVOKED (403) as before,
 * and SESSION_NOT_LISTED (503, "try again") for any other failure; routes/signin.js sessionRefused answers both in words.
 */
async function openSession(identity, device_id, opts) {
  const sessions = require('./person-session');
  await clearLockCounter(require('../db').query, identity); /* a session is really minted here: the owner's lock counter starts clean (Q2) */
  try {
    return await sessions.open(require('../db').withTransaction, sessions.shopOf(identity), {
      device_id,
      surface: opts.surface,
      by: identity.identity_id,
      ua: opts.ua,
      label: opts.label
    });
  } catch (problem) {
    if (problem && problem.code === 'DEVICE_REVOKED') throw problem;
    require('./logger').warn('issueToken: the session could not be listed — sign-in refused, not downgraded', {
      err: (problem && problem.message) || String(problem)
    });
    throw Object.assign(new Error('We could not sign you in just now. Try again in a minute.'), { status: 503, code: 'SESSION_NOT_LISTED' });
  }
}

const SESSION_CLAIMS = ['iat', 'exp', 'nbf', 'jti', 'device_id', 'kind', 'surface'];
/**
 * signToken(claims, session|null) — THE ONE jwt.sign FOR A PERSON. issueToken() calls it at sign-in and
 * POST /api/signin/renew calls it with the renewed session, so a renewed token carries exactly the claims the sign-in
 * gave it. Session claims are always written from `session`, never carried over from the old token.
 */
function signToken(claims, session) {
  const base = Object.assign({}, claims);
  SESSION_CLAIMS.forEach((item) => {
    delete base[item];
  });
  if (!session) return jwt.sign(base, process.env.JWT_SECRET, { expiresIn: '7d' });
  return jwt.sign(
    Object.assign(base, { kind: 'person', jti: session.jti, device_id: session.device_id, surface: session.surface, iat: session.iat, exp: session.exp }),
    process.env.JWT_SECRET,
    { algorithm: 'HS256' }
  );
}

/**
 * personShape — the ONE shape every caller hands back to a client, whatever the identity_type. This is what
 * closes the gap lib/signin.js's keep() was written against: it reads `a.identity || a.user`, and neither
 * routes/entities.js's `entity:` key nor routes/actors.js's `actor:` key ever matched that. Both now also
 * carry `identity:` in this one shape, so the SAME client code reads an entity and a coassist alike.
 */
function personShape(identity) {
  return {
    identity_id: identity.identity_id,
    bridge_id: identity.bridge_id,
    display_name: identity.display_name,
    email: identity.email || null,
    user_id: identity.user_id || null,
    identity_type: identity.identity_type,
    /**
     * ⭐⭐⭐ THE SHOP THIS PERSON WORKS FOR (2026-09-28). Athi signed in to shop X on a counter, signed out, signed
     * in as shop Y — and was still looking at shop X's products. The counter could not have noticed: nothing in
     * this answer said which shop a person belongs to, so lib/signin.js keep()'s `entity` was always null. An
     * owner IS the shop; a co-assist belongs to its parent_entity_id — the same rule issueToken() writes into the
     * token, stated in the clear so a counter can compare it with the shop it holds, offline, without a token.
     */
    entity_id: identity.parent_entity_id || identity.identity_id,
    /* what this login may do — viewer · commenter · editor (lib/access.levelOf: an owner is always an editor). FX-L2C */
    access_level: access.levelOf(identity)
  };
}

module.exports = {
  viaCode,
  CONTACT_HASHES,
  padHashes,
  choicesOf,
  proveOnContact,
  findLoginIdentity,
  findEntityByNameOrHandle,
  rowsOfCandidates,
  isAccount,
  mobileOf,
  needsPin,
  issueOtp,
  heldOtp,
  holdsLiveCode,
  verifyCredential,
  spendCheckTime,
  SIGNIN_REFUSED_SENTENCE,
  issueToken,
  signToken,
  personShape,
  hashPin,
  pinRule,
  unlockPin,
  weakPinReason,
  notWeakPin,
  pinMatches,
  setPin,
  pinLockActive,
  pinLockMs,
  splitLogin,
  MAX_PIN_ATTEMPTS
};
