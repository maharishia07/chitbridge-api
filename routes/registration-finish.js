'use strict';
/**
 * routes/registration-finish.js — STEP 3 OF REGISTERING: POST /api/entities/register/finish (a part of routes/entities.js, which uses it).
 * OWNS      the finish route and its cap · closeRegistration (the User ID claimed and the hold lifted in one statement) · the refusals of finish
 * USES      lib/registration-hold (the mark, the ticket, the sign-in answer) · lib/owner-onboarding · routes/signin (sessionRefused, note, jtiOf)
 * CALLED BY routes/entities.js (router.use)
 * FLOW      finish ──▶ askedFinish (ticket, device, terms, User ID) ──▶ claimShop ──▶ onboardOwner ──▶ session
 * CARD      18-identity-sign-in-and-access/sign-in
 * OWNER     cb-security
 * RISK      security
 */
const router = require('express').Router();
const signin = require('./signin');
const { onboardOwner } = require('../lib/owner-onboarding');
const log = require('../lib/logger');
const hold = require('../lib/registration-hold');
const identityAuth = require('../lib/identity-auth');
const sessions = require('../lib/person-session');
const contract = require('../lib/entities-contract');
const { boundRead } = require('../lib/bound-read');
const { query } = require('../db');
const { problem } = require('../lib/problem');
const { textOf } = require('../lib/input-hygiene');
const { declaresStatuses } = require('../lib/contract-kit');
const { schemaValidate } = require('../middleware/validate');
const { rateLimit } = require('../lib/rate-limit');
const { intFromEnv } = require('../lib/limits');
const { failed } = require('../lib/products-contract'); // a fault of ours: a 500 that says nothing of its cause

/** the shop's User ID is set and the hold lifted in ONE statement: a second finish finds no row, and a name another shop took is the unique index's 23505, nothing changed */
async function closeRegistration(identity_id, userId) {
  const patch = require('../lib/policy').patchSql([hold.HOLD_KEY], null, { op: 'remove' }, 3);
  const done = await boundRead(query, identity_id, `UPDATE identities SET ${patch.sql}, user_id = COALESCE(user_id, $2), status = 'active', last_active_at = NOW()
     WHERE identity_id = $1 AND policy_flags ->> 'registration_step' = 'details' AND COALESCE(status, '') NOT IN ('erased', 'closed')
     RETURNING identity_id, bridge_id, display_name, email, email_verified, user_id, identity_type, owner_scope, parent_entity_id`, [identity_id, userId, ...patch.params]);
  return (done && done.rows && done.rows[0]) || null;
}
const FINISHED = { error: 'Already finished', code: 'REGISTRATION_FINISHED', message: 'This registration is already finished. Sign in with your e-mail.' };
const EXPIRED = { error: 'Start again', code: 'REGISTRATION_EXPIRED', message: 'That took too long. Sign in with your e-mail and you come back to this step.' };
const NO_DEVICE_WORDS = { error: 'Sign-in failed', code: 'NO_DEVICE', message: 'This device did not say who it is. Sign in again.' };
const refusedFinish = (req, res, status, words) => problem(req, res, { status, code: words.code, detail: words.message, legacy: words });

/** the User ID sent with finish, judged → { value } or the words to refuse with */
function wantedUserId(typed) {
  const handle = require('../lib/handle');
  const verdict = handle.checkRoot(textOf(typed) || '');
  return verdict.ok ? { value: verdict.value } : { words: { error: 'Choose a User ID', code: 'USER_ID_INVALID', message: verdict.reason } };
}

const refusal = (status, words) => ({ refused: { status, words } });
const accepted = (given) => typeof given === 'string' && !isNaN(Date.parse(given));

/** what finish was sent, judged → { identityId, device, userId } or { refused } */
function askedFinish(req) {
  const identityId = hold.ticketIdentity(req.body.registration_token);
  if (!identityId) return refusal(401, EXPIRED);
  const device = sessions.deviceOfSignin(req);
  if (!sessions.deviceIdOf(device.device_id)) return refusal(400, NO_DEVICE_WORDS);
  if (!accepted(req.body.agreed_at)) return refusal(400, { error: 'Accept the terms', code: 'TERMS_REQUIRED', message: 'Accept the terms to finish.' });
  const wanted = wantedUserId(req.body.user_id);
  if (wanted.words) return refusal(400, wanted.words);
  return { identityId, device, userId: wanted.value };
}

/** the held shop becomes the caller's → { identity } or { refused }: the name taken meanwhile, or already finished */
async function claimShop({ identityId, userId }) {
  try {
    const identity = await closeRegistration(identityId, userId);
    return identity ? { identity } : refusal(409, FINISHED);
  } catch (err) {
    if (!(err && err.code === '23505')) throw err;
    return refusal(409, { error: 'That User ID is taken', code: 'USER_ID_TAKEN', message: '"' + userId + '" is already registered. Choose another.', suggestion: userId + '-' + (10 + require('crypto').randomInt(90)) });
  }
}

/** finishRegistration — step 3 of registering: the ticket of a confirmed mailbox, the User ID, the setup, the checked country details and the terms → the shop is made and signed in */
async function finishRegistration(req, res) {
  let identity = null;
  try {
    const asked = askedFinish(req);
    const claimed = asked.refused ? asked : await claimShop(asked);
    if (claimed.refused) return refusedFinish(req, res, claimed.refused.status, claimed.refused.words);
    identity = claimed.identity;
    const constitution = await onboardOwner(req, identity);
    const token = await identityAuth.issueToken(query, identity, asked.device);
    signin.note(req, identity, 'in', 'otp', null, signin.jtiOf(token));
    return res.json(hold.signedIn(identity, token, constitution));
  } catch (err) {
    if (signin.sessionRefused(err, req, res, identity, 'otp')) return;
    log.error('Finish registration error', { why: String(err && err.message) });
    problem(req, res, failed(err, req, 'Registration failed'));
  }
}
/** a ticket cannot be guessed, but the door that turns one into a session is still capped per address of the caller */
const finishCap = rateLimit({ name: 'register-finish', windowMs: 15 * 60 * 1000, max: intFromEnv('REGISTER_FINISH_MAX', 30), standardHeaders: true, legacyHeaders: false, message: { error: 'Too many tries', message: 'Wait a few minutes and try again.' } });

// @does The proof of a confirmed e-mail plus the shop's setup and terms (public, rate limited) -> we finish the business and sign it in -> the sign-in answer, or a refusal saying what to fix.
router.post('/register/finish', signin.door('entity-verify'), finishCap, declaresStatuses([401, 409, 429, 503]), schemaValidate(contract.entities.operationFor('POST /register/finish'), contract.optionsFor('POST /register/finish')), finishRegistration);

module.exports = router;
