// lib/pin-rules.js — the PIN rules: how a PIN may look (weak ones refused), how long it is, and the owner's lock-counter clear
// OWNER     cb-security
// RISK      security
// OWNS      the PIN rules: which PINs are too easy to guess (4-digit actor, 6-digit owner lock), the one PIN length per identity type, and the clearing of an owner's lock counter at sign-in
// CALLED BY lib/identity-auth.js (re-exports weakPinReason, notWeakPin, pinRule) · routes/signin.js · routes/actors.js · routes/screen-lock.js
// FLOW      a route asks pinRule(identityType) for its length and weak check ──▶ weakPinReason(typed, length) ──▶ a sentence or null
// CARD      18-identity-sign-in-and-access/sign-in
'use strict';
const log = require('./logger');
const { boundRead } = require('./bound-read');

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
  if (weak) return want === 4 ? 'Choose a PIN that is not easy to guess: not 0000, 1234, a repeated or counting-up/down pattern.' : 'Choose a PIN that is not easy to guess: not 000000, a repeated block like 121212, or a counting-up/down run.';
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

/** OWNER-LOCK Q2: a new owner session clears the screen-lock counter and lock, for every owner alike (with or without a PIN); never auth_fail_count, never in verifyCredential. A failed clear never blocks a sign-in. */
async function clearLockCounter(query, identity) {
  if (identity.identity_type !== 'entity') return;
  try {
    await boundRead(query, identity.identity_id, 'UPDATE identities SET pin_attempts = 0, pin_locked_at = NULL WHERE identity_id = $1', [identity.identity_id]);
  } catch (e) {
    log.fellBack('identity-auth issueToken: the lock counter was not cleared — carried on', e);
  }
}

module.exports = { weakPinReason, notWeakPin, pinRule, clearLockCounter };
