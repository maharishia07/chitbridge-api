'use strict';
/**
 * lib/registration-hold.js — A REGISTRATION THAT IS NOT FINISHED: the mark on the account, and the short proof that its mailbox was confirmed.
 * OWNS      HOLD_KEY (policy_flags.registration_step = 'details', written by the register INSERT, cleared only by finish) · held (read fresh; a failed read refuses) · ticket / ticketIdentity
 *           (the 30-minute proof that opens POST /api/entities/register/finish and no session door) · refusal (what identity-auth.issueToken throws for a held account) · CODE_MS (the registration code's life)
 * CALLED BY routes/entities.js (registerNew) · routes/signin.js (verify, ask) · routes/registration-finish.js · lib/identity-auth.js issueToken · lib/signin-step1.js
 * FLOW      register: claimInsert (mark, User ID only noted) ──▶ verify: held ──▶ finishBody (ticket, no session) ──▶ finish: ticketIdentity ──▶ lifted
 * CARD      18-identity-sign-in-and-access/sign-in
 * OWNER     cb-security
 * RISK      security
 */
const crypto = require('crypto');
const { boundRead } = require('./bound-read');
const log = require('./logger');

const HOLD_KEY = 'registration_step';
const HOLD_VALUE = 'details';
const PURPOSE = 'finish-registration';
const TICKET_MS = 30 * 60 * 1000;
/** NIST SP 800-63B: a code mailed to prove an address lives at most 10 minutes (the sign-in code is unchanged) */
const CODE_MS = 10 * 60 * 1000;
const CODE_MAIL = { ttl: '10 minutes' };

/** the flags a new, unfinished shop is inserted with: the mark, and the User ID asked for (claimed only at finish) */
const insertFlags = (askedUserId) => JSON.stringify({ [HOLD_KEY]: HOLD_VALUE, pending_user_id: askedUserId });

/** → { held, userId } for an entity, read now. A read that fails throws 503: never "not held" on a guess. */
async function held(query, identity_id) {
  let row;
  try {
    const found = await boundRead(query, identity_id, "SELECT policy_flags ->> 'registration_step' AS step, policy_flags ->> 'pending_user_id' AS asked FROM identities WHERE identity_id = $1", [identity_id]);
    row = found && found.rows && found.rows[0];
  } catch (err) {
    throw Object.assign(new Error('Sign-in could not be completed. Try again in a moment.'), { status: 503, code: 'SESSION_NOT_LISTED', cause: err });
  }
  return { held: !!row && row.step === HOLD_VALUE, userId: (row && row.asked) || null };
}

const key = () => crypto.createHmac('sha256', String(process.env.JWT_SECRET)).update(PURPOSE).digest();
const signatureOf = (body) => crypto.createHmac('sha256', key()).update(body).digest('base64url');

/** the proof handed to the page after a right code: who, for what, until when — signed with a key no other door uses */
function ticket(identity_id, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ p: PURPOSE, id: identity_id, exp: now + TICKET_MS })).toString('base64url');
  return body + '.' + signatureOf(body);
}

/** the account a ticket stands for, or null: wrong signature, wrong purpose, out of time or not a ticket at all */
function ticketIdentity(given, now = Date.now()) {
  const [body, signature] = String(given || '').split('.');
  if (!body || !signature) return null;
  const expected = Buffer.from(signatureOf(body)), sent = Buffer.from(signature);
  if (expected.length !== sent.length || !crypto.timingSafeEqual(expected, sent)) return null;
  try {
    const said = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return said.p === PURPOSE && said.exp > now ? String(said.id) : null;
  } catch (e) {
    log.warn('registration proof: signed but unreadable', { why: String(e && e.message) });
    return null;
  }
}

/** what a session door throws for a held account: the door answers it with a fresh ticket, never a session */
const refusal = (identity, userId) =>
  Object.assign(new Error('This registration is not finished yet.'), { status: 409, code: 'REGISTRATION_UNFINISHED', userId: userId || null, identityId: identity.identity_id });

/** the body of "your code is right, now finish": no session in it */
const finishBody = (identity, userId) => ({
  message: 'E-mail confirmed',
  finish_registration: true,
  registration_token: ticket(identity.identity_id),
  email: identity.email || null,
  business_name: identity.display_name || '',
  user_id: userId || ''
});

/**
 * the register INSERT's statement. claim 'at_proof' (the register page): the User ID is only noted; it is claimed when the registration is finished, so a try that was never confirmed holds no name.
 * values = the insert's columns in order, the User ID fifth
 */
function claimInsert(claim, registrationInsert, values, more) {
  if (claim !== 'at_proof') return registrationInsert(values, more);
  more.push(['policy_flags', insertFlags(values[4])]);
  return registrationInsert(values.map((value, at) => (at === 4 ? null : value)), more);
}

/** no session for a shop whose registration is not finished: read fresh, and a failed read refuses */
async function refuseHeld(query, identity) {
  if (identity.identity_type !== 'entity') return;
  const state = await held(query, identity.identity_id);
  if (state.held) throw refusal(identity, state.userId);
}

/** the status a spent sign-in code leaves: a shop whose registration is not finished stays pending, only finish makes it active */
async function statusAfterCode(query, identity) {
  return identity.identity_type === 'entity' && (await held(query, identity.identity_id)).held ? 'status' : "'active'";
}

/** what a good sign-in answers, the same from verify and from finishing a registration */
function signedIn(identity, token, mintedConstitution) {
  return {
    message: 'Verified successfully',
    token,
    /**
     * ⭐ THE SET-PIN SIGNAL ON EVERY DOOR (2026-10-08, Athi: an employee's first sign-in "does NOT ask them to set a
     * PIN"). /api/actors/login has always answered `requires_pin_setup` for a first-time co-assist; this door — which
     * the stored `.br` id reaches from every page, because its dot after the '@' reads as an e-mail — signed the
     * same person in and said nothing, so no page could show the step. Same word, same meaning, additive: present
     * only when a co-assist just signed in by code and holds no PIN yet.
     */
    ...(identity.identity_type === 'actor' && !identity.pin_hash ? { requires_pin_setup: true } : {}),
    entity: {
      identity_id: identity.identity_id,
      bridge_id: identity.bridge_id,
      display_name: identity.display_name,
      email: identity.email
    },
    // ⭐ the ONE shape lib/signin.js's keep() reads (a.identity || a.user) — `entity:` above is kept for its readers
    identity: require('./identity-auth').personShape(identity),
    constitution: mintedConstitution
  };
}

module.exports = { claimInsert, refuseHeld, statusAfterCode, signedIn, HOLD_KEY, HOLD_VALUE, CODE_MS, CODE_MAIL, TICKET_MS, insertFlags, held, ticket, ticketIdentity, refusal, finishBody };
