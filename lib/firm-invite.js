'use strict';
/**
 * @stage tested
 * lib/firm-invite.js — the e-mail that invites a bookkeeper or auditor who is not on ChitBridge yet (or, sent by a firm, invites a client: NET-132), the list of those still waiting, and taking one back
 * OWNER     cb-network
 * RISK      plain
 * OWNS      sendFirmInvite({ entityId, email, deps? }) → { sent, delivered, message, invite_id } · waitingInvites(entityId) → { invites[] } · cancelInvite({ entityId, inviteId }) → { cancelled, message } · refusalWords(refused) · hintOf(email) · the two caps (per business per day, per address per week)
 * CALLED BY src/routes/network.js POST /firm-invites (owner only) · GET /firm-invites · POST /firm-invites/:id/cancel · tests/firm-invite-table.test.cjs · tests/firm-connect-1138.test.cjs
 * FLOW      ops.firm_invite_claim (ONE statement, ONE transaction: both caps are counted from the TABLE and the row is made; the inviter's name is read in the same trip) → ONE fixed e-mail (no free text; the firm's letter or the shop's, by which side sends: lib/people practiceOf, never a field of the request) → the row is marked delivered or not and old rows are purged (ONE statement) → the answer says whether it was DELIVERED, never "sent" when it was not
 * CARD      04-network/connections-and-invitations
 *
 * THE TABLE (b944; the owner 17 Dec 2026: "yes, add the invitations table"; it replaces the earlier "No table" rule and the two in-process Maps). Nothing connects from an invitation: a row is only the cap's memory and the owner's list.
 * Scope: the row belongs to the INVITING business (RLS by entity_id); an invitee has no id. The address is never stored: an HMAC under a server secret (the cap's key) and a masked hint (j***@firm.example).
 * A cancelled row STAYS (the cap still counts it); rows older than 8 days are purged by ops.firm_invite_purge after each send. Before b944 runs the send answers 503 in words and the list is empty.
 * Numbers (cb-security sizing): 20 invitations per business per day, 1 per address per 7 days (the windows are fixed inside ops.firm_invite_claim; only the counts are configurable).
 */
const crypto = require('crypto');
const log = require('./logger');
const { boundRead } = require('./bound-read');
const { waiting } = require('./not-migrated');

const DAY_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * DAY_MS; /* the cap window AND how long a row stays on the list */
const LIST_LIMIT = 200; /* above 20 a day x 7 days: no waiting invitation is cut off */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MISSING_CODES = ['42P01', '42883']; /* undefined table / function: b944 has not run on this database yet */
const fromEnv = (name, fallback) => (Number.isFinite(parseInt(process.env[name], 10)) ? parseInt(process.env[name], 10) : fallback);
const limitsNow = () => ({ perBusinessDay: fromEnv('FIRM_INVITE_PER_BUSINESS_DAY', 20), perAddressWeek: fromEnv('FIRM_INVITE_PER_ADDRESS_WEEK', 1) });

const REFUSALS = {
  business: 'You have sent a lot of invitations today. Try again tomorrow.',
  address: 'That address was invited a short while ago. Wait a few days before inviting it again.'
};
const escapeHtml = (value) => String(value == null ? '' : value).slice(0, 120).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const tableMissing = (e) => !!e && MISSING_CODES.includes(e.code);
const notReady = () => Object.assign(new Error(waiting('Invitations by e-mail', true, 'Tell them your sign-in name yourself.')), { status: 503, code: 'INVITE_NOT_MIGRATED' });

/** the cap's key: HMAC-SHA256 of the lower-cased address under a server secret, so a stolen table cannot be guessed against a list of addresses */
function addressKey(email) {
  const secret = process.env.FIRM_INVITE_HMAC_KEY; /* its own key, never the sign-in secret: rotating that must not reset the caps (Athi 17 Dec) */
  if (!secret || secret.length < 32) throw notReady();
  return crypto.createHmac('sha256', secret).update(String(email).trim().toLowerCase()).digest('hex');
}
/** hintOf('jane@firm.example') → 'j***@firm.example': the shape the owner recognises, never the address (at most 80 characters) */
function hintOf(email) {
  const address = String(email).trim();
  const at = address.lastIndexOf('@');
  return (address.slice(0, 1) + '***' + address.slice(at)).slice(0, 80);
}
/** refusalWords(refused) → the sentence of a cap hit ('business' | 'address') */
const refusalWords = (refused) => REFUSALS[refused] || REFUSALS.address;
/** a firm inviting a client: the firm keeps the books, the client chooses what it may see and do */
function firmLetter(inviter) {
  const name = escapeHtml(inviter.name || 'A business');
  return { subject: `${String(inviter.name || 'A business').slice(0, 80)} would like to keep your books on ChitBridge`,
    html: `<p>${name} would like to keep your books on ChitBridge. Create your business, then accept their request. You choose what they may see and do.</p>` };
}
/** the fixed template: who is inviting, how to find them, what to do. Nothing the sender typed is in it except the address it goes to. firm = the sender is a practice (the server's own reading) */
function templateOf(inviter, firm) {
  if (firm === true) return firmLetter(inviter);
  const name = escapeHtml(inviter.name || 'A business');
  const subject = `${String(inviter.name || 'A business').slice(0, 80)} invites you to connect on ChitBridge`;
  const html = `<p>${name} would like you to look after their books or audit them on ChitBridge.</p>
<p>Their sign-in name is <b>${escapeHtml(inviter.user_id || inviter.bridge_id)}</b>${inviter.bridge_id ? ` (bridge id ${escapeHtml(inviter.bridge_id)})` : ''}.</p>
<p>What to do: create your business on ChitBridge, then ask ${name} to connect by that name. They will accept, and then choose what you may see. Nothing is shared until they do.</p>`;
  return { subject, html };
}
const FINISH_SQL = `WITH marked AS (UPDATE firm_invite SET delivered = $2 WHERE invite_id = $1 RETURNING 1)
  SELECT (SELECT count(*) FROM marked)::int AS marked, ops.firm_invite_purge() AS purged`;

/** claim the cap and make the row (ONE trip) → { inviteId, inviter } or throws 429 INVITE_LIMIT / 503 */
async function claim(query, entityId, email) {
  const limits = limitsNow();
  let row;
  try {
    row = (await boundRead(query, entityId, `SELECT c.invite_id, c.refused, i.display_name AS name, i.user_id, i.bridge_id
  FROM ops.firm_invite_claim($1, $2, $3, $4, $5) c LEFT JOIN identities i ON i.identity_id = $1`, [entityId, addressKey(email), hintOf(email), limits.perBusinessDay, limits.perAddressWeek])).rows[0] || {};
  } catch (e) {
    if (tableMissing(e)) throw notReady();
    throw e;
  }
  if (row.refused) throw Object.assign(new Error(refusalWords(row.refused)), { status: 429, code: 'INVITE_LIMIT' });
  return { inviteId: row.invite_id, inviter: row };
}
/** mark the row delivered or not and purge what is past the window (ONE trip); a failure here never undoes a sent e-mail: it is logged and the invitation stays counted */
async function finish(query, entityId, inviteId, delivered) {
  try {
    await boundRead(query, entityId, FINISH_SQL, [inviteId, delivered]);
  } catch (e) {
    log.warn('firm invite: the row could not be marked or purged', { entity: entityId, invite: inviteId, code: e.code, why: e.message });
  }
}
/** sendFirmInvite({ entityId, email }) → { sent, delivered, message, invite_id } or throws { status: 429, code: 'INVITE_LIMIT' } / { status: 503, code: 'INVITE_NOT_MIGRATED' } */
async function sendFirmInvite({ entityId, email, deps = {} }) {
  const mail = deps.sendEmail || require('./notify').sendEmail;
  const query = deps.query || require('../db').query;
  const { inviteId, inviter } = await claim(query, entityId, email);
  const firm = await (deps.practiceOf || require('./people').practiceOf)(entityId, entityId); /* read in the business's own scope (the owner's login); not known (null) = the shop's letter, as before */
  const { subject, html } = templateOf(inviter, firm);
  const result = await mail(String(email).trim(), subject, html).catch((e) => ({ delivered: false, error: e.message }));
  const delivered = !!(result && result.delivered);
  await finish(query, entityId, inviteId, delivered);
  log.info('firm invite', { entity: entityId, invite: inviteId, delivered });
  return delivered
    ? { sent: true, delivered: true, invite_id: inviteId, message: 'The invitation was sent. Nothing connects until they sign up and you accept.' }
    : { sent: false, delivered: false, invite_id: inviteId, message: 'The invitation was NOT sent: e-mail is not available right now. Tell them your sign-in name yourself.' };
}
/** waitingInvites(entityId) → { invites: [{ invite_id, hint, sent_at }] }: this business's delivered, not cancelled invitations of the last 7 days, newest first (empty before b944) */
async function waitingInvites(entityId, { now = Date.now(), deps = {} } = {}) {
  const query = deps.query || require('../db').query;
  try {
    const { rows } = await boundRead(query, entityId,
      `SELECT invite_id, address_hint AS hint, sent_at FROM firm_invite WHERE entity_id = $1 AND delivered AND cancelled_at IS NULL AND sent_at >= $2 ORDER BY sent_at DESC LIMIT ${LIST_LIMIT}`,
      [entityId, new Date(now - WEEK_MS)]);
    return { invites: rows.map((r) => ({ invite_id: r.invite_id, hint: r.hint, sent_at: r.sent_at })) }; /* named columns only, whatever the row holds */
  } catch (e) {
    if (tableMissing(e)) return { invites: [] };
    throw e;
  }
}
/** cancelInvite({ entityId, inviteId }) → { cancelled: true, message } or throws 404 INVITE_NOT_FOUND (no such row, another business's row, already cancelled): the row stays and still counts toward the caps */
async function cancelInvite({ entityId, inviteId, now = Date.now(), deps = {} }) {
  const query = deps.query || require('../db').query;
  const gone = Object.assign(new Error('That invitation is not waiting any more.'), { status: 404, code: 'INVITE_NOT_FOUND' });
  if (!UUID.test(String(inviteId))) throw gone;
  let rows;
  try {
    ({ rows } = await boundRead(query, entityId,
      'UPDATE firm_invite SET cancelled_at = $3 WHERE invite_id = $1 AND entity_id = $2 AND cancelled_at IS NULL RETURNING invite_id', [inviteId, entityId, new Date(now)]));
  } catch (e) {
    if (tableMissing(e)) throw gone;
    throw e;
  }
  if (!rows.length) throw gone;
  return { cancelled: true, message: 'Taken off your list. The e-mail already went out, and that address cannot be invited again until the week is over.' };
}
module.exports = { sendFirmInvite, waitingInvites, cancelInvite, refusalWords, hintOf, limitsNow, templateOf, WEEK_MS };
