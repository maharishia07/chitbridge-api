// routes/signin-provider-handoff.js — POST /api/signin/provider/handoff: swaps the one-time code for a session
// OWNER     cb-security
// RISK      security · personal-data
// OWNS      POST /api/signin/provider/handoff (SEC-112 P1a, route 4): the one-time code the callback left in the web address → a session, through the ONE session writer
// FLOW      page (#h=code, X-Device-Id) ──▶ POST { code } ──▶ lib/signin-provider-door.decide ──▶ per-account cap ──▶ identity-auth.issueToken (the writer POST /verify uses) ──▶ the SAME body as POST /verify; audit `in` method google
// CALLED BY routes/signin-provider.js (router.post)
// CARD      18-identity-sign-in-and-access/sign-in
'use strict';
/**
 * ⭐ THE SESSION NEVER SITS IN A URL. The callback's redirect carries only a 60-second, single-use CODE in the fragment (#h=); this POST swaps it for the session in a response BODY, exactly the way POST /verify hands one over.
 *    Nothing here writes a token to a log, a header or an address.
 * ⭐ ONE SESSION WRITER: identity-auth.issueToken(query, identity, deviceOfSignin(req)). A device that was removed (DEVICE_REVOKED), no device (NO_DEVICE) and a failed listing (SESSION_NOT_LISTED) answer as POST /verify does.
 * ⭐ ASK-CAP SIBLING: the per-account budget uses the sign-in ask cap's numbers (SIGNIN_ASK_PER_ACCOUNT_MAX per SIGNIN_ASK_PER_ACCOUNT_WINDOW_MIN); the per-address budget is the sign-in budget this route is listed in (server.js authLimiter).
 */
const { problem } = require('../lib/problem');
const log = require('../lib/logger');
const identityAuth = require('../lib/identity-auth');
const sessions = require('../lib/person-session');
const events = require('../lib/signin-events');
const door = require('../lib/signin-provider-door');
const tickets = require('../lib/signin-provider-ticket');
const { rateLimit } = require('../lib/rate-limit');
const { query } = require('../db');

const intFromEnv = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
/** one budget per account, counted before a session is written; run by hand because the account is known only after the code is read */
const accountBudget = rateLimit({
  name: 'signin-provider-per-account',
  windowMs: intFromEnv('SIGNIN_ASK_PER_ACCOUNT_WINDOW_MIN', 15) * 60 * 1000,
  max: intFromEnv('SIGNIN_ASK_PER_ACCOUNT_MAX', 5),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => 'acct:' + String(req.signinAccount || ''),
  message: { error: 'Too many attempts', message: 'That account was signed in to several times already. Try again in a few minutes, or use your code.' }
});
/** true when the budget is spent and the 429 is already sent */
const overBudget = (req, res) => new Promise((resolve) => Promise.resolve(accountBudget(req, res, () => resolve(false))).then(() => (res.headersSent ? resolve(true) : null)));

const shopOf = (identity) => identity.parent_entity_id || identity.identity_id;
/** one signin_events row; never a claim value: the subject goes in only as the keyed hash (b880) */
function note(req, identity, action, code, jti, claims, providerKey) {
  let subject_hash = null;
  try {
    subject_hash = claims && claims.subject ? require('../lib/vaultcrypto').keyedSubjectHash(providerKey, claims.issuer, claims.tenant, claims.subject) : null;
  } catch (failure) {
    log.warn('signin_provider', { why: 'subject hash not made: ' + String((failure && failure.code) || 'ERR') });
  }
  events.record(Object.assign(events.fromRequest(req), { entity_id: shopOf(identity), identity_id: identity.identity_id, action, method: providerKey, code: code || null, jti: jti || null, subject_hash }));
}
const refused = (req, res, decided) => {
  log.info('signin_provider', { event: 'handoff_refused', refusal: decided.refusal });
  return problem(req, res, { status: decided.status, code: decided.refusal, detail: decided.detail });
};
/** the session writer's own refusals, worded as POST /verify words them */
function sessionRefused(failure, req, res) {
  const code = failure && failure.code;
  const status = { DEVICE_REVOKED: 403, NO_DEVICE: 400, SESSION_NOT_LISTED: 503 }[code];
  if (!status) return false;
  problem(req, res, { status, code, detail: code === 'DEVICE_REVOKED' ? 'The shop removed this device. Ask the owner.' : failure.message });
  return true;
}
const jtiOf = (token) => {
  try {
    return (require('jsonwebtoken').decode(token) || {}).jti || null;
  } catch (failure) {
    log.warn('signin_provider', { why: 'token id not read: ' + String((failure && failure.code) || 'ERR') });
    return null;
  }
};

/** the one device this sign-in speaks for, or the refusal to send; header and body must agree (M2) */
function deviceOrRefusal(req) {
  const sessionDevice = sessions.deviceOfSignin(req);
  const device = door.deviceIdOf(sessionDevice && sessionDevice.device_id);
  if (!device) return { sessionDevice, refusal: { status: 400, code: 'NO_DEVICE', detail: 'This device must say who it is before it can sign in.' } };
  const header = door.deviceIdOf(req.headers['x-device-id']);
  if (header && header !== device) return { sessionDevice, refusal: { status: 400, code: 'DEVICE_MISMATCH', detail: 'This device said two different things. Start again from the sign-in page.' } };
  return { sessionDevice, device };
}
/** the code the door decides on: the door's answer, or our own 503 in true words (M3: a fault of ours is never "not switched on") */
async function decideCode(req, res, device) {
  try {
    return await door.decide(String((req.body && req.body.code) || ''), device);
  } catch (failure) {
    return ourFault('handoff', failure);
  }
}
/** a refused code that names exactly one connected account leaves one failure row for that account */
function noteSingleLinkRefusal(req, decided) {
  const links = decided.payload && decided.payload.links;
  const onlyLink = links && links.length === 1 ? links[0] : null;
  if (onlyLink) note(req, { identity_id: onlyLink.identity_id, parent_entity_id: onlyLink.entity_id }, 'fail', decided.refusal, null, decided.payload.claims, decided.payload.provider);
}
/** the body POST /verify hands over, so the page cannot tell the two doors apart */
const sessionBody = (identity, token) => ({
  message: 'Verified successfully',
  token,
  ...(identity.identity_type === 'actor' && !identity.pin_hash ? { requires_pin_setup: true } : {}),
  entity: { identity_id: identity.identity_id, bridge_id: identity.bridge_id, display_name: identity.display_name, email: identity.email },
  identity: identityAuth.personShape(identity),
  constitution: null
});
/** open the session through the one writer; the writer's own refusals are worded as POST /verify words them */
async function openSession(req, res, decided, sessionDevice) {
  const { identity } = decided;
  try {
    const token = await identityAuth.issueToken(query, identity, sessionDevice);
    note(req, identity, 'in', null, jtiOf(token), decided.claims, decided.provider);
    return res.json(sessionBody(identity, token));
  } catch (failure) {
    if (sessionRefused(failure, req, res)) return note(req, identity, 'fail', failure.code, null, decided.claims, decided.provider);
    log.error('signin_provider', { why: 'session not opened: ' + String((failure && failure.code) || 'ERR') });
    return problem(req, res, { status: 500, code: 'INTERNAL', detail: 'Sign-in failed. Try again, or use your code.' });
  }
}

/** the accounts a chooser step offers: 409 CHOOSE_IDENTITY in the M14 shape, with the ticket the page sends back to POST /provider/choose */
async function chooseStep(req, res, decided) {
  const ticket = await tickets.open(decided.held, 'choose');
  const choices = await tickets.choicesOfLinks(decided.held.links);
  const message = 'That sign-in is connected to more than one account. Choose one.';
  res.locals.code = 'CHOOSE_IDENTITY';
  return problem(req, res, { status: 409, code: 'CHOOSE_IDENTITY', detail: message, legacy: { error: 'Which account?', code: 'CHOOSE_IDENTITY', message, choices, ticket } });
}
/** a step instead of a session (P1b): not linked, or an e-mail the provider did not confirm → the connect-or-register screen's body; several links → the chooser */
async function stepAnswer(req, res, decided) {
  if (decided.step === 'choose') return chooseStep(req, res, decided);
  return res.json(await tickets.connectBody(await tickets.open(decided.held, 'connect'), decided.held));
}
/** the tail both doors share: the per-account budget, then the one session writer */
async function signInDecided(req, res, decided, sessionDevice) {
  req.signinAccount = decided.identity.identity_id;
  if (await overBudget(req, res)) return; // 429 RATE_LIMITED is already sent
  return openSession(req, res, decided, sessionDevice);
}

// @does A one-time code from the provider hand-off and this device's id -> we check it, find the one account connected to that provider identity and start its session -> the same answer as the code sign-in, a step (connect or choose) when none or several are connected, or a refusal in words.
async function handoff(req, res) {
  res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
  const { sessionDevice, device, refusal } = deviceOrRefusal(req);
  if (refusal) return problem(req, res, refusal);
  const decided = await decideCode(req, res, device);
  if (decided.step) return stepAnswer(req, res, decided);
  if (decided.refusal) return refusedAndNoted(req, res, decided);
  return signInDecided(req, res, decided, sessionDevice);
}
/** a refused code: one failure row when it names exactly one account (never for a fault of ours), then the problem answer */
function refusedAndNoted(req, res, decided) {
  if (!decided.ourFault) noteSingleLinkRefusal(req, decided);
  return refused(req, res, decided);
}

// @does A ticket from the chooser step and the id of one of its accounts, with this device's id -> we spend the ticket, check that provider identity is linked to that account and start its session -> the same answer as the code sign-in, or a refusal in words.
async function choose(req, res) {
  res.set({ 'Cache-Control': 'no-store', Pragma: 'no-cache' });
  const { sessionDevice, device, refusal } = deviceOrRefusal(req);
  if (refusal) return problem(req, res, refusal);
  const decided = await decideChosen(req, res, device);
  if (decided.refusal) return refused(req, res, decided);
  return signInDecided(req, res, decided, sessionDevice);
}
/** the refusal for a fault of ours: a 503 in true words (M3), the cause only as a code word in the log */
function ourFault(why, failure) {
  log.error('signin_provider', { why: why + ' failed: ' + String((failure && failure.code) || 'ERR') });
  return { refusal: 'SIGNIN_UNAVAILABLE', status: door.STATUS.SIGNIN_UNAVAILABLE, detail: door.WORDS.SIGNIN_UNAVAILABLE, ourFault: true };
}
/** the ticket's link the person chose, or null (a made-up, spent or other-device ticket, a ticket of another kind, an id that is not one of its links) */
async function chosenLink(body, device) {
  const held = await tickets.take(body.ticket, device);
  if (!held || held.step !== 'choose') return {};
  return { held, link: await tickets.linkChosen(held.links || [], body.id) };
}
/** the ticket and the chosen id → the door's answer for that one link (the same checks as a one-link hand-off), or a refusal */
async function decideChosen(req, res, device) {
  try {
    const { held, link } = await chosenLink(req.body || {}, device);
    if (!link) return { refusal: 'SSO_HANDOFF', status: door.STATUS.SSO_HANDOFF, detail: door.WORDS.SSO_HANDOFF };
    const early = door.entryRefusal(Object.assign({}, held, { links: [link] }), device);
    return early && early.refusal ? early : await door.signInOn(held, link);
  } catch (failure) {
    return ourFault('choose', failure);
  }
}

module.exports = { handoff, choose, accountBudget };
