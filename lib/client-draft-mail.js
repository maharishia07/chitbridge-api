'use strict';
/**
 * @stage new
 * lib/client-draft-mail.js — the only letters of "add a client": the invitation and the code. Off unless CLIENT_DRAFT_MAIL=on; on a test server they go to a file instead (NET-131).
 * OWNER     cb-network
 * RISK      security
 * OWNS      keyed(value) · addressKey(email) · hintOf (from firm-invite) · invitationLetter(facts) · codeLetter(code) · deliver(to, letter) → boolean · outboxFile() · refuseOutboxOutsideTest()
 * CALLED BY lib/client-draft.js (send) · lib/client-draft-client.js (code) · server.js at boot (refuseOutboxOutsideTest)
 * CARD      04-network/connections-and-invitations
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { notReady } = require('./client-draft-refusal');

const escapeHtml = (value) => String(value == null ? '' : value).slice(0, 200).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** HMAC-SHA256 under this feature's own secret (never the sign-in secret: rotating that must not forget a "no") */
function keyed(value) {
  const secret = process.env.CLIENT_DRAFT_HMAC_KEY;
  if (!secret || secret.length < 32) throw notReady();
  return crypto.createHmac('sha256', secret).update(String(value)).digest('hex');
}
/** one mailbox, one mark: lower case, the +tag dropped, Gmail's dots dropped */
function normalAddress(email) {
  const [box, domain = ''] = String(email).trim().toLowerCase().split('@');
  let name = box.split('+')[0];
  const gmail = domain === 'gmail.com' || domain === 'googlemail.com';
  if (gmail) name = name.replace(/\./g, '');
  return name + '@' + (gmail ? 'gmail.com' : domain);
}
const addressKey = (email) => keyed('address:' + normalAddress(email));

const ours = () => String(process.env.CLIENT_DRAFT_CONTACT || 'the ChitBridge support page').trim();

/** ⚠️ FIXED WORDS (cb-security, cb-country; our own draft until a professional has read them): the firm's name, number and reply address, the link, our contact, a plain stop line. Nothing else the firm typed. */
function invitationLetter({ firm, firmNumber, replyTo, link }) {
  const name = escapeHtml(firm);
  return {
    subject: String(firm).slice(0, 80) + ' asks to keep your books on ChitBridge',
    html: `<p>${name}${firmNumber ? ' (ABN ' + escapeHtml(firmNumber) + ')' : ''} has prepared your books for you to look at. Nothing is set up, and no books exist, unless you say yes.</p>
<p><a href="${escapeHtml(link)}">See what was prepared</a> (the link works for 30 days, once).</p>
<p>To ask ${name} something, write to ${escapeHtml(replyTo)}. To ask us, use ${escapeHtml(ours())}.</p>
<p>Not expecting this? Open the link and press "I did not ask for this". No sign-in is needed, and they cannot write to you again from here.</p>`
  };
}
const codeLetter = (code) => ({ subject: 'Your code: ' + code, html: `<p>Your code is <b>${escapeHtml(code)}</b>. It works for 15 minutes. Give it to nobody: your accountant does not need it.</p>` });

/** the file a test server writes letters to (so a walk can read the link and the code), or null */
function outboxFile() {
  const file = process.env.CLIENT_DRAFT_OUTBOX;
  if (!file || !require('./fault-switch').postureIsTest()) return null;
  const resolved = path.resolve(file);
  const app = path.resolve(__dirname, '..');
  return resolved.startsWith(path.join(app, 'public') + path.sep) ? null : resolved;
}
/** at boot: an outbox named anywhere but a test server, or inside a served folder, stops the start */
function refuseOutboxOutsideTest() {
  if (process.env.CLIENT_DRAFT_OUTBOX && !outboxFile()) throw new Error('CLIENT_DRAFT_OUTBOX is for test servers only, and never inside a served folder. Unset it.');
}
/** deliver(to, letter) → true only when the letter left (or was filed on a test server); with the switch off nothing leaves */
async function deliver(to, letter) {
  const file = outboxFile();
  if (file) {
    fs.appendFileSync(file, JSON.stringify({ to, subject: letter.subject, html: letter.html, at: new Date().toISOString() }) + '\n');
    return true;
  }
  if (process.env.CLIENT_DRAFT_MAIL !== 'on') return false;
  const sent = await require('./notify').sendEmail(to, letter.subject, letter.html).catch(() => null);
  return !!(sent && sent.delivered);
}

module.exports = { keyed, normalAddress, addressKey, invitationLetter, codeLetter, outboxFile, refuseOutboxOutsideTest, deliver };
