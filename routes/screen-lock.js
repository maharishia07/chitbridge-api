// routes/screen-lock.js — the owner's SCREEN LOCK: a 6-digit PIN that covers an open screen, never a way in
// OWNER     cb-security
// RISK      security
// OWNS      GET /api/session/lock · POST /api/session/pin (first) · PUT /api/session/pin (change) · POST /api/session/pin/remove · POST /api/session/unlock (REQ-OWNER-SCREEN-LOCK L1-L23)
// FLOW      owner token ──▶ auth ──▶ ownerSession (entity only; GET /lock also lets a staff seat in and answers it the constant "no lock") ──▶ lockLimiter (keyed on the verified token) ──▶ identityAuth.unlockPin (the employee PIN's verifyPin: lock window, doubling relock, shared pin_attempts) ──▶ { ok } | 400 left | 401 + session ended
// CALLED BY web public/app/cb-lock.js · Settings › Security (public/app/cap-settings-lock.js) · registration's optional PIN step
// CARD      18-identity-sign-in-and-access/sign-in
'use strict';
/**
 * ⭐ A LOCK, NOT A LOGIN. Nothing here returns a token or opens a session; sign-in never asks an owner for this PIN (identityAuth.needsPin stays actor-only).
 * ⭐ ONE COUNTER. A wrong PIN at the lock, at change or at remove counts on the SAME pin_attempts / pin_locked_at as every PIN (countWrongPin) and never on the sign-in account budget (D5, L17).
 * ⭐ THE LIMIT ENDS THE SESSION. A PIN_LOCKED answer or a miss that reaches the limit closes THIS session (person-session close) and answers 401, so a second device cannot sit on a dead overlay (critic point 2).
 * ⭐ CHANGE AND REMOVE take the current PIN (same unlockPin, same limit) or a fresh e-mailed code through verifyCredential (L19); a token thief who set the first PIN cannot keep the owner out.
 */
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { query, withTransaction } = require('../db');
const { tolerate: tolerateSecret } = require('../lib/identity-secret');
const { boundRead } = require('../lib/bound-read');
const identityAuth = require('../lib/identity-auth');
const sessions = require('../lib/person-session');
const events = require('../lib/signin-events');
const policy = require('../lib/policy');
const { problem, internalSpec } = require('../lib/problem');
const { rateLimit } = require('../lib/rate-limit');
const { callerKey } = require('../lib/limiter-key');
const { contract, SAID } = require('../lib/screen-lock-contract');

const said = (status, code, detail) => ({ status, code, detail, legacy: { error: detail, code, message: detail } });
const refuse = (req, res, status, code, detail, more) => problem(req, res, Object.assign(said(status, code, detail || SAID[code] || code), more || {}));
const shopOf = (req) => auth.entityOf(req);
const idOf = (req) => req.identity.identity_id;

/** only an owner's own session: a key, a co-assist and a customer are refused in words */
function ownerSession(req, res, next) {
  if (req.api_key || !req.identity || req.identity.identity_type !== 'entity') return refuse(req, res, 403, 'OWNER_ONLY', SAID.OWNER_ONLY);
  next();
}
/** a staff seat: a signed-in co-assist of a shop, never a key. It holds no screen lock of its own (the lock is the owner's) */
const staffSeat = (req) => !req.api_key && !!req.identity && req.identity.identity_type === 'actor' && !!req.identity.parent_entity_id;
/** GET /lock only: the owner, or a staff seat (answered the plain "no lock" below). Every other seat (a key, a customer, anything unclear) is refused as before; the writing doors keep ownerSession */
function ownerOrStaffSession(req, res, next) {
  return staffSeat(req) ? next() : ownerSession(req, res, next);
}
/** what a staff seat is told: ONE constant for every staff seat of every shop (the owner's "no lock" shape). It reads no owner row and no shop policy, so it can say nothing of the owner's lock */
const NO_LOCK_OF_ITS_OWN = Object.freeze({ has_pin: false, pin_length: identityAuth.pinRule('entity').length, idle_minutes: 0 });
/** the unlock limiter is keyed on the verified token (lib/limiter-key), so a made-up header cannot buy a new bucket */
const lockLimiter = rateLimit({ name: 'screen-lock-per-token', windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, keyGenerator: callerKey });

/** the owner's own row with its lock PIN, read the way set-pin reads it (b874-tolerant view) */
async function rowOf(req) {
  const r = await boundRead(query, idOf(req), await tolerateSecret('SELECT identities.identity_id, identities.identity_type, identities.status, s.pin_hash AS pin_hash, identities.pin_attempts, identities.pin_locked_at FROM identities LEFT JOIN ops.identity_secret s ON s.for_identity = identities.identity_id WHERE identities.identity_id = $1'), [idOf(req)]);
  return r.rows[0] || null;
}
/** one signin_events row for the lock (existing actions only: no migration) */
function audit(req, action, code) {
  events.record(Object.assign(events.fromRequest(req), { entity_id: shopOf(req), identity_id: idOf(req), action, method: 'pin', code, jti: (req.session && req.session.jti) || null }));
}
/** the limit: this session ends, 401, one audit row */
async function endSession(req, res) {
  try {
    if (req.session) await sessions.close(withTransaction, shopOf(req), req.session.device_id, req.session.jti);
  } finally {
    audit(req, 'locked', 'LOCK_LIMIT_REVOKE');
  }
  return refuse(req, res, 401, 'LIMIT', SAID.LIMIT);
}
/** judge a typed lock PIN on the owner's row: null when right, else the answer is already written */
async function judgePin(req, res, row, typed) {
  const r = await identityAuth.unlockPin(query, row, typed);
  if (r.ok) return null;
  if (r.reason === 'NO_PIN') return refuse(req, res, 409, 'NO_PIN', SAID.NO_PIN);
  if (r.limit) return endSession(req, res);
  audit(req, 'fail', 'LOCK_PIN_WRONG');
  return refuse(req, res, 400, 'PIN_WRONG', SAID.PIN_WRONG, { legacy: { error: SAID.PIN_WRONG, code: 'PIN_WRONG', message: SAID.PIN_WRONG, left: r.left } });
}
/** change / remove proof: the current PIN, or a fresh code through the sign-in credential check (that one counts on the account budget, as every code does) */
async function proveOwner(req, res, row, body) {
  if (body.otp && !body.current_pin) {
    const person = (await identityAuth.rowsOfCandidates(query, [idOf(req)]))[0];
    const check = person ? await identityAuth.verifyCredential(query, person, { otp: body.otp }) : { ok: false };
    if (check.ok) return null;
    audit(req, 'fail', 'LOCK_PROOF_FAILED');
    return refuse(req, res, 401, 'PROOF', SAID.PROOF);
  }
  return judgePin(req, res, row, body.current_pin);
}
const fault = (req, res, err) => problem(req, res, internalSpec(req, err, { error: 'Server error', message: 'Could not do that. This is our fault.' }));
/** the first thing wrong with a new PIN and its repeat, answered in words, or null when it is fine */
const pinChecks = (req, res, pin, confirm) => {
  const rule = identityAuth.pinRule('entity');
  if (!new RegExp('^[0-9]{' + rule.length + '}$').test(String(pin || ''))) return refuse(req, res, 400, 'VALIDATION_FAILED', 'The PIN is ' + rule.length + ' digits.');
  const weak = rule.weak(pin);
  if (weak) return refuse(req, res, 400, 'VALIDATION_FAILED', weak);
  if (pin !== confirm) return refuse(req, res, 400, 'VALIDATION_FAILED', 'The two PINs do not match.');
  return null;
};

// @does Nothing in, an owner token -> we say whether a lock PIN is held, its length and the shop's idle minutes (a staff seat is told it holds no lock, the same words for every shop) -> the lock facts.
router.get('/lock', auth, ownerOrStaffSession, ...contract.checked('GET /lock'), async (req, res) => {
  try {
    res.set({ 'Cache-Control': 'no-store' });
    if (staffSeat(req)) return res.json(Object.assign({}, NO_LOCK_OF_ITS_OWN));
    const row = await rowOf(req);
    const flags = await policy.get(shopOf(req));
    const idle = String(flags.screen_lock_idle == null ? '5' : flags.screen_lock_idle);
    res.json({ has_pin: !!(row && row.pin_hash), pin_length: identityAuth.pinRule('entity').length, idle_minutes: idle === 'off' ? 0 : Number(idle) });
  } catch (err) {
    fault(req, res, err);
  }
});

// @does A 6-digit PIN and its repeat in -> we keep it as the owner's lock PIN (a first one only) -> a confirmation.
router.post('/pin', auth, ownerSession, ...contract.checked('POST /pin'), async (req, res) => {
  try {
    const body = req.body || {};
    const refusal = pinChecks(req, res, body.pin, body.confirm_pin);
    if (refusal !== null) return refusal;
    const row = await rowOf(req);
    if (row && row.pin_hash) return refuse(req, res, 409, 'PIN_HELD', SAID.PIN_HELD);
    await identityAuth.setPin(query, idOf(req), body.pin, { lockOnly: true });
    audit(req, 'link', 'LOCK_PIN_SET');
    res.json({ ok: true });
  } catch (err) {
    fault(req, res, err);
  }
});

// @does The current PIN (or a fresh code) and a new 6-digit PIN twice in -> we change the lock PIN -> a confirmation.
router.put('/pin', auth, ownerSession, lockLimiter, ...contract.checked('PUT /pin'), async (req, res) => {
  try {
    const body = req.body || {};
    const row = await rowOf(req);
    if (!row || !row.pin_hash) return refuse(req, res, 409, 'NO_PIN', SAID.NO_PIN);
    const refusal = pinChecks(req, res, body.new_pin, body.confirm_pin);
    if (refusal !== null) return refusal;
    const stopped = await proveOwner(req, res, row, body);
    if (stopped !== null) return stopped;
    await identityAuth.setPin(query, idOf(req), body.new_pin, { lockOnly: true });
    audit(req, 'link', 'LOCK_PIN_CHANGED');
    res.json({ ok: true });
  } catch (err) {
    fault(req, res, err);
  }
});

// @does The current PIN (or a fresh code) in -> we remove the lock PIN -> a confirmation.
router.post('/pin/remove', auth, ownerSession, lockLimiter, ...contract.checked('POST /pin/remove'), async (req, res) => {
  try {
    const row = await rowOf(req);
    if (!row || !row.pin_hash) return refuse(req, res, 409, 'NO_PIN', SAID.NO_PIN);
    const stopped = await proveOwner(req, res, row, req.body || {});
    if (stopped !== null) return stopped;
    await boundRead(query, idOf(req), 'UPDATE identities SET pin_hash = NULL, pin_set_at = NULL, pin_attempts = 0, pin_locked_at = NULL WHERE identity_id = $1', [idOf(req)]);
    audit(req, 'unlink', 'LOCK_PIN_REMOVED');
    res.json({ ok: true });
  } catch (err) {
    fault(req, res, err);
  }
});

// @does The lock PIN in -> we check it against the owner of THIS token only -> a confirmation (no token), a wrong-PIN count, or the session ended at the limit.
router.post('/unlock', auth, ownerSession, lockLimiter, ...contract.checked('POST /unlock'), async (req, res) => {
  try {
    const row = await rowOf(req);
    const stopped = await judgePin(req, res, row, (req.body || {}).pin);
    if (stopped !== null) return stopped;
    res.json({ ok: true });
  } catch (err) {
    fault(req, res, err);
  }
});

router.openapi = { paths: contract.pathsOf(), schemas: {} };
router.contract = contract;
module.exports = router;
