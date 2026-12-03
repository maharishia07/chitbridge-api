// @stage tested
// @stage-note W3-03: the one place that says "this registration met an e-mail that already had a verified sign-in".
'use strict';
/**
 * lib/signin-existing.js — W3-03 (walk 3 Dec 2026): THE ANSWER TO A REGISTRATION THAT MET AN EXISTING SIGN-IN.
 * OWNS      typedUserIdOf (the verify request's typed User ID) · note (remember what the verifying UPDATE saw, keyed by the request body) · answering (the verify door wrapped: its success answer gains the key) · alreadyRegistered (the one rule)
 * CALLED BY routes/signin.js (markVerified notes; the verify door is wrapped)
 * FLOW      right code → verify's lookup row carries email_verified (read before the write) → markVerified calls note(body, identity) → the door's success answer (the one that carries a token) is given extras(body)
 * CARD      18-identity-sign-in-and-access/sign-in
 * OWNER     cb-security
 * RISK      enumeration: said only AFTER the right code (the mailbox is proved) and only to the register panel (the only sender of agreed_at); a plain sign-in never carries it
 */
const seen = new WeakMap();
/** the one rule: the e-mail was verified before this code AND the request came from the register panel (agreed_at) */
const alreadyRegistered = (wasVerified, body) => wasVerified === true && !!body && typeof body.agreed_at === 'string' && body.agreed_at !== '';
/** remember, for this request body, whether the identity row the verify looked up was already email-verified BEFORE this code (only a real true counts) */
const note = (body, identity) => { if (body && typeof body === 'object') seen.set(body, !!identity && identity.email_verified === true); };
/** what a verify answer adds for this request body: { already_registered: true } or nothing */
const extras = (body) => (alreadyRegistered(seen.get(body), body) ? { already_registered: true } : {});
/** a verify door that adds extras() to its success answer (only an answer with a token); the door's own code is untouched */
const answering = (door) => (req, res, ...rest) => {
  const json = res.json.bind(res);
  res.json = (answer) => json(answer && answer.token ? Object.assign(answer, extras(req.body)) : answer);
  return door(req, res, ...rest);
};
/** the User ID the verify request typed (user_id, else id), trimmed and lower-cased; '' when none: the owner's consent to a staged User ID (SEC-109) */
const typedUserIdOf = (body) => String(Object.assign({ user_id: '', id: '' }, body).user_id || Object.assign({ id: '' }, body).id).trim().toLowerCase();
module.exports = { alreadyRegistered, note, extras, answering, typedUserIdOf };
