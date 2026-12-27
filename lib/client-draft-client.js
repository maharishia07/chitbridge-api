'use strict';
/**
 * @stage new
 * lib/client-draft-client.js — the client's side of "add a client", with no sign-in: open the link, ask for a code, look, say yes or "I did not ask for this" (NET-131).
 * OWNER     cb-network
 * RISK      security
 * OWNS      open(token) · askCode(token) · look(token, code) · yes(token, code, body, context) · no(token) · CODE_MINUTES
 * CALLED BY routes/client-invite.js (public, POST only, the token in the body)
 * FLOW      link hash → (draft, firm) through ops.client_draft_by_link → every read and write under the FIRM's binding; a code try is counted and committed BEFORE the code is compared.
 * ⚠️ Opening the link changes nothing. Whether the address already has a sign-in is said only after the code.
 * CARD      04-network/connections-and-invitations
 */
const crypto = require('crypto');
const { query, withEntity } = require('../db');
const log = require('./logger');
const schema = require('./schema');
const { refusal, notReady } = require('./client-draft-refusal');
const mail = require('./client-draft-mail');

const CODE_MINUTES = 15;
const TRIES_A_CODE = 5;
const TRIES_AN_INVITATION = 15;
const CODES_A_DAY = 5;
/** what the client reads before the yes, beside the choices */
const TERMS = [
  'The access lasts 12 months unless you pick another end date. You can end it at any time.',
  'If you choose "post for me", there is no limit on the amount of an entry, and nobody checks it first.',
  'You also become connected to this firm. The connection stays after the access ends, until you end it.'
];
const gone = () => refusal('CLIENT_DRAFT_GONE', 410, 'This invitation is no longer open. Ask your accountant for a new one.');
const locked = () => refusal('CLIENT_CODE_LOCKED', 429, 'Too many tries, or the code ran out. Ask for a new code.');

/** the draft a link names, or gone: → { draftId, firm } */
async function byLink(token) {
  if (!(await schema.hasTable('client_draft'))) throw notReady();
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) throw gone();
  const found = (await query('SELECT draft_id, entity_id FROM ops.client_draft_by_link($1)', [mail.keyed('link:' + token)])).rows[0];
  if (!found) throw gone();
  return { draftId: found.draft_id, firm: found.entity_id };
}
/** the draft as it stands, only while it can still be answered */
async function waiting(handle, at) {
  const draft = (await handle.query("SELECT * FROM client_draft WHERE draft_id = $1 AND entity_id = $2 AND state = 'sent' AND expires_at > now()", [at.draftId, at.firm])).rows[0];
  if (!draft) throw gone();
  return draft;
}
const firmNames = async (handle, firm) => (await handle.query('SELECT display_name, gstn, email FROM identities WHERE identity_id = $1', [firm])).rows[0] || {};

/** open(token) → the two names and nothing else (nothing is written) */
async function open(token) {
  const at = await byLink(token);
  return withEntity(at.firm, async (handle) => {
    const draft = await waiting(handle, at);
    const firm = await firmNames(handle, at.firm);
    return { firm: firm.display_name, firm_tax_no: firm.gstn || null, reply_to: firm.email || null, name: draft.name, email_hint: require('./firm-invite').hintOf(draft.email) };
  });
}

/** askCode(token) → a new code to the draft's address (five a day an address); the answer never says whether the letter left */
async function askCode(token) {
  const at = await byLink(token);
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const to = await withEntity(at.firm, async (handle) => {
    const draft = await waiting(handle, at);
    if (draft.total_tries >= TRIES_AN_INVITATION) throw locked();
    const counted = await handle.query('SELECT ops.client_mail_count_code($1, $2) AS ok', [mail.addressKey(draft.email), CODES_A_DAY]);
    if (!counted.rows[0].ok) throw refusal('CLIENT_CODE_LIMIT', 429, 'You have asked for a lot of codes today. Try again tomorrow.');
    await handle.query('UPDATE client_draft SET code_hash = $3, code_tries = 0, code_expires_at = now() + make_interval(mins => $4) WHERE draft_id = $1 AND entity_id = $2',
      [at.draftId, at.firm, mail.keyed('code:' + at.draftId + ':' + code), CODE_MINUTES]);
    return draft.email;
  });
  const delivered = await mail.deliver(to, mail.codeLetter(code));
  log.info('client invite: code', { draft: at.draftId, delivered });
  return { asked: true, message: 'If the address is right, a code is on its way. It works for ' + CODE_MINUTES + ' minutes.' };
}

/** judge(at, code) → the try is counted in its own committed statement, then compared; a right code gives its try back */
async function judge(at, code) {
  const given = mail.keyed('code:' + at.draftId + ':' + String(code || '').trim());
  const held = await withEntity(at.firm, async (handle) => (await handle.query(
    `UPDATE client_draft SET code_tries = code_tries + 1, total_tries = total_tries + 1
      WHERE draft_id = $1 AND entity_id = $2 AND state = 'sent' AND expires_at > now() AND code_hash IS NOT NULL AND code_expires_at > now() AND code_tries < $3 AND total_tries < $4
      RETURNING code_hash`,
    [at.draftId, at.firm, TRIES_A_CODE, TRIES_AN_INVITATION]
  )).rows[0]);
  if (!held) throw locked();
  if (!crypto.timingSafeEqual(Buffer.from(held.code_hash), Buffer.from(given))) throw refusal('CLIENT_CODE_WRONG', 401, 'That code is not right.');
  await withEntity(at.firm, (handle) => handle.query('UPDATE client_draft SET code_tries = code_tries - 1, total_tries = total_tries - 1 WHERE draft_id = $1 AND entity_id = $2 AND code_tries > 0', [at.draftId, at.firm]));
}

/** every opening line with the account's own name, and what is not explained yet (debit less credit, through the money helper) */
function openingShown(draft) {
  const chart = ((require('./books-engines').packs().packFor(draft.country) || {}).chart) || [];
  const money = require('./books-money-ops');
  const rows = Array.isArray(draft.opening) ? draft.opening : [];
  return {
    lines: rows.map((row) => ({ code: row.code, name: (chart.find((account) => account.code === row.code) || {}).name || row.code, dr_minor: row.dr_minor, cr_minor: row.cr_minor })),
    not_explained_minor: rows.length ? money.sumMinor(rows, draft.currency, (row) => money.diffMinor(row.dr_minor || 0, row.cr_minor || 0, draft.currency)) : 0,
    currency: draft.currency
  };
}

/** look(token, code) → everything that was prepared, and `seen`, the version the yes agrees to */
async function look(token, code) {
  const at = await byLink(token);
  await judge(at, code);
  return withEntity(at.firm, async (handle) => {
    const draft = await waiting(handle, at);
    const firm = await firmNames(handle, at.firm);
    const held = await require('./signin-lookup').candidates((sql, params) => handle.query(sql, params), 'email', draft.email);
    const view = require('./client-draft').viewOf(draft);
    return {
      firm: firm.display_name, seen: draft.version, has_sign_in: held.length > 0, suggested_user_id: require('./client-draft-press').suggestedUserId(draft.name),
      name: view.name, country: view.country, tax_no: view.tax_no, gst: view.gst, gst_period: view.gst_period, gst_basis: view.gst_basis, gst_from: view.gst_from,
      timezone: view.timezone, start_day: view.start_day, email: view.email, opening: openingShown(draft), terms: TERMS
    };
  });
}

/** yes(token, code, body, context) → the press. body = { seen, may, costs, until?, user_id?, agree: true } */
async function yes(token, code, body, context) {
  const at = await byLink(token);
  await judge(at, code);
  return require('./client-draft-press').pressYes({
    firm: at.firm, draftId: at.draftId, seen: body && body.seen, context,
    answer: { may: body && body.may, costs: body && body.costs, until: body && body.until, user_id: body && body.user_id, agreed_at: body && body.agree === true ? new Date().toISOString() : null }
  });
}

/** no(token) → "I did not ask for this": one press, no code; figures, number and address go; this address gets no more letters of this kind */
async function no(token) {
  const at = await byLink(token);
  await withEntity(at.firm, async (handle) => {
    const draft = await waiting(handle, at);
    const done = await handle.query(
      `UPDATE client_draft SET state = 'refused', refused_at = now(), opening = '[]'::jsonb, tax_no = NULL, email = NULL, link_hash = NULL, code_hash = NULL, updated_at = now()
        WHERE draft_id = $1 AND entity_id = $2 AND state = 'sent'`,
      [at.draftId, at.firm]
    );
    if (done.rowCount !== 1) throw gone();
    await handle.query('SELECT ops.client_mail_refuse($1, $2)', [mail.addressKey(draft.email), at.firm]);
  });
  return { refused: true, message: 'Done. Nothing was set up, the details are deleted, and this address gets no more of these letters.' };
}

module.exports = { open, askCode, look, yes, no, CODE_MINUTES };
