'use strict';
// @stage tested
/* lib/netrenew.js — a network member's certificate renews itself, and says how long it has left
   OWNER     cb-rail
   OWNS      when a membership certificate is due for renewal, when a renewal is held back, what is left to a person, and whether this installation's own certificate should be renewed soon
   FLOW      the member's signed certificate question -> renewDue -> netmember.issueTo (re-checked under its lock) · netsync.pullMaster -> passState · netsync.pullMember -> warnOwn · health -> ownRenewSoon
   CALLED BY lib/netmember.js (renewDue) · lib/netsync.js (passState, warnOwn) · routes/health.js (ownRenewSoon)
   CARD      28-platform-and-operations/network-control-panel
   RISK      security
*/
/**
 * ⭐ RENEWED ONLY FOR WHAT WAS ALREADY CERTIFIED (RAIL-243). The same domain, signing key and populations as the certificate before, the same life. Anything that differs is
 * held and said: a person issues it by hand. Renewal follows the member's state: netmember.issueTo refuses a suspended or revoked member, whoever asks.
 * ⭐ ONLY A CERTIFICATE STILL VALID renews itself, and only on the member's own question signed with the key that certificate names. An ended one is left to the network's owner.
 * ⚠️ The warning is computed when asked, so a dead job or an absent master still shows. A quarter of the life left (30 days: 7) means renewal has been failing for days.
 */
const { query } = require('../db');
const log = require('./logger');
const netcert = require('./netcert');
const netmember = require('./netmember');
const { DAY_MS, fingerprint } = netcert;

const RENEW_BELOW = 1 / 3;
const WARN_BELOW = 1 / 4;
const HELD_MS = 60 * 1000;

const lifeOf = (cert) => Date.parse(cert.not_after) - Date.parse(cert.not_before);
const leftOf = (cert, nowMs) => Date.parse(cert.not_after) - nowMs;
const daysOf = (ms) => Math.max(0, Math.floor(ms / DAY_MS));
const populationsOf = (list) => [...new Set(list || ['live'])].sort().join(',');

/** the certificate issued last (as the master answers it), whatever its standing */
async function newestIssued(db, installation_key) {
  const found = await db.query('SELECT cert, status FROM membership_certificate WHERE installation_key = $1 ORDER BY issued_at DESC LIMIT 1', [installation_key]);
  return found.rows[0] || null;
}

/** why the member in front of us is not the one the last certificate was issued to, or null */
function differs(cert, row, manifest) {
  if (String(row.domain).toLowerCase() !== String(cert.domain).toLowerCase()) return 'its domain differs from the certificate before';
  if (fingerprint(manifest.public_key) !== cert.public_key_hash) return 'its signing key differs from the certificate before';
  if (populationsOf(manifest.accepts_populations) !== populationsOf(cert.accepts_populations)) return 'the populations it accepts differ from the certificate before';
  return null;
}

const ENDED = 'its certificate has ended: issue or revoke it by hand';

/** what renewal has to do for this certificate row: null (nothing), a reason it is left to a person, or 'due' */
function standingOf(held) {
  if (!held || held.status !== 'active') return null;
  const left = leftOf(held.cert, Date.now());
  if (left >= lifeOf(held.cert) * RENEW_BELOW) return null;
  return left <= 0 ? ENDED : 'due';
}

/** the next certificate after `cert`, written only while `cert` is still the newest and active */
function issueAfter(installation_key, cert) {
  return netmember.issueTo(installation_key, {
    life_ms: lifeOf(cert),
    refuse: (row, manifest) => differs(cert, row, manifest),
    unless: async (db) => {
      const newest = await newestIssued(db, installation_key);
      return newest && newest.status === 'active' && newest.cert.serial === cert.serial ? null : 'its certificate changed while it was being renewed';
    }
  });
}

/** why a renewal did not happen, said loudly once a quarter of the life or less is left */
function notRenewed(installation_key, cert, failure) {
  const reason = String((failure && failure.message) || failure);
  const soon = !!cert && leftOf(cert, Date.now()) < lifeOf(cert) * WARN_BELOW;
  log[soon ? 'warn' : 'info']('netrenew.not-renewed', { installation_key, why: reason });
  return { days_left: cert ? daysOf(leftOf(cert, Date.now())) : null, held: reason };
}

/**
 * renew one member if due; `provenKey` is the public key that verified the member's own signed question, so it is the member's own key that asks.
 * Never throws. → null (nothing to do) | { days_left, renewed } | { days_left, held }
 */
async function renewDue(installation_key, provenKey) {
  let cert = null;
  try {
    const held = await newestIssued({ query }, installation_key);
    const standing = standingOf(held);
    if (!standing) return null;
    cert = held.cert;
    if (standing !== 'due') return { days_left: 0, held: standing };
    if (!provenKey || fingerprint(provenKey) !== cert.public_key_hash) throw new Error('the question was not signed with the key on its certificate');
    const issued = await issueAfter(installation_key, cert);
    log.info('netrenew.renewed', { installation_key, serial: issued.serial, not_after: issued.not_after });
    return { days_left: daysOf(leftOf(issued, Date.now())), renewed: issued.serial };
  } catch (e) {
    return notRenewed(installation_key, cert, e);
  }
}

/**
 * the master's list, one member each sync run: an ended certificate waits for a person; one still valid with a quarter of its life or less left has not been renewed.
 * Never throws. → null (nothing to say) | { days_left, held }
 */
async function passState(installation_key) {
  try {
    const held = await newestIssued({ query }, installation_key);
    if (!held || held.status !== 'active') return null;
    const left = leftOf(held.cert, Date.now());
    if (left >= lifeOf(held.cert) * WARN_BELOW) return null;
    const reason = left <= 0 ? ENDED : 'not renewed yet: it is renewed when the member asks';
    log.warn('netrenew.needs-attention', { installation_key, why: reason, not_after: held.cert.not_after });
    return { days_left: daysOf(left), held: reason };
  } catch (e) {
    log.fellBack('netrenew passState: not read', e);
    return null;
  }
}

/** this installation's own certificate that still counts, or null */
async function ownCounting() {
  const found = await query(
    `SELECT cert FROM membership_certificate WHERE installation_key = $1 AND status = 'active'
        AND serial NOT IN (SELECT serial FROM network_revoked) ORDER BY issued_at DESC LIMIT 1`,
    [netmember.ownKey()]
  );
  return found.rows[0] ? found.rows[0].cert : null;
}

let soonHeld = null; /* { at, answer } — the answer (or the read still running) for a minute, as netmember.roleOf keeps the role */

/** reads it: see ownRenewSoon */
async function readRenewSoon() {
  try {
    const role = (await netmember.roleOf()).role;
    if (role !== 'member') return null;
    if (!netmember.pinned(null)) return true; /* a member with no master pinned can neither check nor renew anything: its owner has to hear it */
    const cert = await ownCounting();
    return !cert || leftOf(cert, Date.now()) < lifeOf(cert) * WARN_BELOW;
  } catch (e) {
    log.fellBack('netrenew ownRenewSoon: not read', e);
    soonHeld = null; /* a failed read is not remembered */
    return null;
  }
}

/** true when this member's certificate has a quarter of its life or less left (or none counts); null when not a member or the read fails. One read a minute, however often it is asked. */
function ownRenewSoon() {
  if (!soonHeld || Date.now() - soonHeld.at >= HELD_MS) soonHeld = { at: Date.now(), answer: readRenewSoon() };
  return soonHeld.answer;
}

/** forget the memo (tests) */
function _reset() {
  soonHeld = null;
}

/** said once per sync run when a quarter of the life or less is left; never stops the sync */
async function warnOwn() {
  try {
    const cert = await ownCounting();
    if (cert && leftOf(cert, Date.now()) >= lifeOf(cert) * WARN_BELOW) return;
    const todo = cert ? 'it renews when this installation asks the network master; if it does not, tell the network’s owner' : 'ask the network’s owner to issue a new one';
    log.warn('netrenew.own-certificate-ending', { not_after: cert ? cert.not_after : null, todo });
  } catch (e) {
    log.fellBack('netrenew warnOwn: not read', e);
  }
}

module.exports = { renewDue, passState, ownRenewSoon, warnOwn, _reset };
