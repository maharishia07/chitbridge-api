'use strict';
/**
 * @stage new
 * lib/client-draft.js — the firm's side of "add a client": its own drafts, saved, sent and cancelled. Nothing else exists until the client says yes (NET-131).
 * OWNER     cb-network
 * RISK      security
 * OWNS      list(firm) · save(firm, person, body, draftId?) · send(firm, draftId, base) · cancel(firm, draftId)
 * CALLED BY routes/client-drafts.js (the signed-in owner of the firm)
 * ⚠️ No answer here ever holds a code, a link, or whether the address already has a sign-in or said no: the firm reads "Sent" in every case.
 * CARD      04-network/connections-and-invitations
 */
const crypto = require('crypto');
const { withEntity } = require('../db');
const log = require('./logger');
const publicBase = require('./public-base');
const schema = require('./schema');
const { refusal, notReady } = require('./client-draft-refusal');
const rules = require('./client-draft-rules');
const mail = require('./client-draft-mail');

const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINK_DAYS = 30;
const PERMISSION_VERSION = 1; /* the sentence "I have this client's written permission to put their details into this service" */
const OPEN_DRAFTS = 300;
const LETTERS_A_DAY_A_FIRM = 20;
const LETTERS_A_DAY_AN_ADDRESS = 3; /* over every firm */
const HELD_NAMES = /\b(bank|chitbridge|chit bridge|tax office|ato|asic|government|police)\b/i;

const gone = () => refusal('CLIENT_DRAFT_NOT_FOUND', 404, 'That client is not on your list.');
const wrong = (words) => refusal('CLIENT_DRAFT_WRONG', 422, words);

async function ready() {
  if (!(await schema.hasTable('client_draft'))) throw notReady();
}
/** what the firm reads of its own draft: named columns only, never a hash or a counter */
function viewOf(row) {
  const ymd = require('./books-engines').ymd;
  const state = row.state === 'sent' && row.expires_at && new Date(row.expires_at) <= new Date() ? 'run_out' : row.state;
  return {
    draft_id: row.draft_id, version: row.version, state, name: row.name, country: row.country, tax_no: row.tax_no, gst: row.gst, gst_period: row.gst_period, gst_basis: row.gst_basis,
    gst_from: ymd(row.gst_from), start_day: ymd(row.start_day), timezone: row.timezone, email: row.email, opening: row.opening, sent_at: row.sent_at, client_entity: row.client_entity
  };
}

function nameOf(typed) {
  const name = String(typed || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 60) throw wrong('Give the business name, 2 to 60 characters.');
  if (/https?:|www\.|@|\.[a-z]{2,}(\/|$)|[<>]/i.test(name)) throw wrong('A business name cannot hold a web or e-mail address.');
  if (HELD_NAMES.test(name)) throw wrong('A name like a bank, a government office or ChitBridge cannot be used here. If it is their real name, ask us.');
  return name;
}
function openingOf(rows) {
  const list = rows == null ? [] : rows;
  if (!Array.isArray(list) || list.length > 200) throw wrong('Opening balances: at most 200 lines.');
  return list.map((row, i) => {
    const dr = Number(row && row.dr_minor) || 0;
    const cr = Number(row && row.cr_minor) || 0;
    const whole = Number.isSafeInteger(dr) && Number.isSafeInteger(cr) && dr >= 0 && cr >= 0;
    if (!whole || (dr > 0) === (cr > 0) || !/^[0-9A-Za-z-]{1,20}$/.test(String((row && row.code) || '')))
      throw wrong('Opening balances, line ' + (i + 1) + ': an account and one amount, a debit or a credit.');
    return { code: String(row.code), dr_minor: dr, cr_minor: cr };
  });
}
/** the typed body → the columns, every rule of save */
function draftOf(body) {
  const country = String((body && body.country) || 'AU').trim().toUpperCase();
  if (!rules.OPEN_COUNTRIES.includes(country)) throw refusal('CLIENT_COUNTRY_NOT_OPEN', 422, 'A new client can be added for Australia only, for now. Your client can sign up and connect.');
  const gst = ['yes', 'no'].includes(body.gst) ? body.gst : 'unknown';
  const tax_no = rules.taxNumberOf(country, body.tax_no);
  if (gst === 'yes' && !tax_no) throw wrong('A business registered for GST has an ABN. Enter it.');
  const email = String(body.email || '').trim().toLowerCase();
  if (email && (email.length > 200 || !EMAIL.test(email))) throw wrong('That e-mail address does not look right.');
  const out = {
    name: nameOf(body.name), country, currency: 'AUD', timezone: String(body.timezone || '').trim(), tax_no, gst,
    gst_period: gst === 'yes' ? String(body.gst_period || '').trim() || null : null,
    gst_basis: gst === 'yes' && ['cash', 'accrual'].includes(body.gst_basis) ? body.gst_basis : null,
    gst_from: gst === 'yes' && /^\d{4}-\d{2}-\d{2}$/.test(String(body.gst_from || '')) ? body.gst_from : null,
    start_day: String(body.start_day || ''), email: email || null
  };
  const pack = require('./regulation').packFor(country);
  const zones = (pack && pack.timeZones) || [];
  if (!zones.includes(out.timezone)) throw wrong('Pick the time zone the business is in.');
  out.start_day = rules.startDayOf(out);
  out.opening = openingOf(body.opening);
  return out;
}
/** is `email` the same mailbox as any of these rows' (the +tag, Gmail's dots and capitals do not make another address) */
const sameMailbox = (rows, email) => rows.some((row) => row.email && mail.normalAddress(row.email) === mail.normalAddress(email));
/** the firm's own address and its people's are never the client's */
async function refuseOwnAddress(handle, firm, email) {
  if (!email) return;
  const own = await handle.query('SELECT email FROM identities WHERE (identity_id = $1 OR parent_entity_id = $1) AND email IS NOT NULL', [firm]);
  if (sameMailbox(own.rows, email)) throw wrong("That is an address of your own practice. Enter the client's.");
}
async function refuseTwice(handle, firm, email, draftId) {
  if (!email) return;
  const open = await handle.query("SELECT email FROM client_draft WHERE entity_id = $1 AND state IN ('draft', 'sent') AND draft_id IS DISTINCT FROM $2 AND email IS NOT NULL", [firm, draftId || null]);
  if (sameMailbox(open.rows, email)) throw refusal('CLIENT_DRAFT_TWICE', 409, 'Another client on your list has this e-mail address.');
}

const COLUMNS = ['name', 'country', 'currency', 'timezone', 'tax_no', 'gst', 'gst_period', 'gst_basis', 'gst_from', 'start_day', 'email', 'opening'];
const valuesOf = (draft) => COLUMNS.map((column) => (column === 'opening' ? JSON.stringify(draft.opening) : draft[column]));

/** save(firm, person, body, draftId?) → the draft. permission: true is needed; a saved change ends the letter already sent (the client agrees to one version) */
async function save(firm, person, body, draftId) {
  await ready();
  if (!body || body.permission !== true) throw refusal('CLIENT_PERMISSION_NEEDED', 422, "Tick that you have this client's written permission to put their details here.");
  if (draftId && !UUID.test(draftId)) throw gone();
  const draft = draftOf(body);
  return withEntity(firm, async (handle) => {
    await require('../src/services/network').nodeOf(firm, { ensure: true }, handle); /* the firm's place on the tree, made here (under its own binding) so the client's press never has to */
    await refuseOwnAddress(handle, firm, draft.email);
    await refuseTwice(handle, firm, draft.email, draftId);
    const by = [person, PERMISSION_VERSION];
    if (!draftId) {
      const open = await handle.query("SELECT count(*)::int AS n FROM client_draft WHERE entity_id = $1 AND state IN ('draft', 'sent')", [firm]);
      if (open.rows[0].n >= OPEN_DRAFTS) throw refusal('CLIENT_DRAFT_FULL', 429, 'You have ' + OPEN_DRAFTS + ' clients waiting. Cancel some first.');
      const made = await handle.query(
        `INSERT INTO client_draft (entity_id, set_up_by, permission_by, permission_version, permission_at, ${COLUMNS.join(', ')})
         VALUES ($1, $2, $2, $3, now(), ${COLUMNS.map((_, i) => '$' + (i + 4)).join(', ')}) RETURNING *`,
        [firm, ...by, ...valuesOf(draft)]
      );
      return viewOf(made.rows[0]);
    }
    const changed = await handle.query(
      `UPDATE client_draft SET ${COLUMNS.map((column, i) => column + ' = $' + (i + 5)).join(', ')}, permission_by = $3, permission_version = $4, permission_at = now(),
              version = version + 1, state = 'draft', link_hash = NULL, code_hash = NULL, updated_at = now()
        WHERE draft_id = $1 AND entity_id = $2 AND state IN ('draft', 'sent', 'cancelled') RETURNING *`,
      [draftId, firm, ...by, ...valuesOf(draft)]
    );
    if (changed.rowCount !== 1) throw gone();
    return viewOf(changed.rows[0]);
  });
}

async function list(firm) {
  await ready();
  return withEntity(firm, async (handle) => {
    const rows = await handle.query('SELECT * FROM client_draft WHERE entity_id = $1 ORDER BY created_at DESC LIMIT 500', [firm]);
    const on = await handle.query('SELECT 1 FROM client_draft_sender WHERE entity_id = $1', [firm]);
    return { may_send: on.rows.length > 0, drafts: rows.rows.map(viewOf) };
  });
}

/** one more letter counted (a day's limit, kept in the same marks as the codes); false = the limit is reached */
const countLetter = async (handle, what, max) => (await handle.query('SELECT ops.client_mail_count_code($1, $2) AS ok', [mail.keyed(what), max])).rows[0].ok;

/** the letter's facts, after every check of send */
async function markSent(firm, draftId, version) {
  return withEntity(firm, async (handle) => {
    const on = await handle.query('SELECT 1 FROM client_draft_sender WHERE entity_id = $1', [firm]);
    if (!on.rows.length) throw refusal('CLIENT_SENDER_OFF', 403, 'Sending to a new client is switched on firm by firm. Ask us to switch yours on.');
    const refusals = await handle.query('SELECT ops.client_mail_refusals($1) AS n', [firm]);
    if (refusals.rows[0].n >= 3) throw refusal('CLIENT_SENDER_STOPPED', 403, 'Sending is paused: several people said they did not ask for this. Talk to us.');
    const found = await handle.query('SELECT * FROM client_draft WHERE draft_id = $1 AND entity_id = $2 FOR UPDATE', [draftId, firm]);
    const draft = found.rows[0];
    if (!draft || !['draft', 'sent'].includes(draft.state)) throw gone();
    if (Number(draft.version) !== Number(version)) throw refusal('CLIENT_DRAFT_CHANGED', 409, 'This was changed since you opened it. Look at it again, then send.');
    if (!draft.email) throw wrong("Enter the client's e-mail address first.");
    if (draft.gst === 'unknown') throw wrong('Say whether the client is registered for GST before you send.');
    if (draft.gst === 'yes' && (!draft.gst_period || !draft.gst_basis)) throw wrong('Say how often they lodge and on which basis before you send.');
    rules.startDayOf(draft);
    await refuseOwnAddress(handle, firm, draft.email);
    await refuseTwice(handle, firm, draft.email, draftId);
    if (!(await countLetter(handle, 'letters-firm:' + firm, LETTERS_A_DAY_A_FIRM))) throw refusal('CLIENT_LETTER_LIMIT', 429, 'You have sent ' + LETTERS_A_DAY_A_FIRM + ' letters today. Send the rest tomorrow.');
    const room = await countLetter(handle, 'letters-to:' + mail.normalAddress(draft.email), LETTERS_A_DAY_AN_ADDRESS);
    const token = crypto.randomBytes(32).toString('base64url');
    const sent = await handle.query(
      `UPDATE client_draft SET state = 'sent', link_hash = $3, code_hash = NULL, code_tries = 0, total_tries = 0, sent_at = now(), expires_at = now() + make_interval(days => $4), updated_at = now()
        WHERE draft_id = $1 AND entity_id = $2 AND version = $5 RETURNING *`,
      [draftId, firm, mail.keyed('link:' + token), LINK_DAYS, draft.version]
    );
    if (sent.rowCount !== 1) throw gone();
    const who = await handle.query('SELECT display_name, gstn, email FROM identities WHERE identity_id = $1', [firm]);
    const refused = await handle.query('SELECT ops.client_mail_refused($1) AS no', [mail.addressKey(draft.email)]);
    return { token, draft: sent.rows[0], firm: who.rows[0], quiet: refused.rows[0].no || !room }; /* quiet: the firm reads Sent, no letter leaves */
  });
}
/** the web address a letter's link opens: from our configuration only, never from a request */
function webBase() {
  const base = publicBase.webBase();
  if (!/^https?:\/\/[^/]+/.test(base)) throw notReady();
  return base;
}

/** send(firm, draftId, { version }) → the draft as "Sent", whatever happens to the letter (an address that said no, or had its letters today, gets none) */
async function send(firm, draftId, { version }) {
  await ready();
  if (!UUID.test(draftId)) throw gone();
  const base = webBase();
  const made = await markSent(firm, draftId, version);
  if (!made.quiet) {
    const letter = mail.invitationLetter({ firm: made.firm.display_name, firmNumber: made.firm.gstn, replyTo: made.firm.email, link: base + '/client-invite.html#' + made.token });
    const delivered = await mail.deliver(made.draft.email, letter);
    log.info('client draft: letter', { entity: firm, draft: draftId, delivered });
  }
  return viewOf(made.draft);
}

async function cancel(firm, draftId) {
  await ready();
  if (!UUID.test(draftId)) throw gone();
  return withEntity(firm, async (handle) => {
    const done = await handle.query(
      "UPDATE client_draft SET state = 'cancelled', link_hash = NULL, code_hash = NULL, updated_at = now() WHERE draft_id = $1 AND entity_id = $2 AND state IN ('draft', 'sent') RETURNING *",
      [draftId, firm]
    );
    if (done.rowCount !== 1) throw gone();
    return viewOf(done.rows[0]);
  });
}

/** the accounts an opening balance may be typed against, from the country's own chart (no books exist yet) */
async function ledgers(country) {
  if (!rules.OPEN_COUNTRIES.includes(country)) throw refusal('CLIENT_COUNTRY_NOT_OPEN', 422, 'A new client can be added for Australia only, for now.');
  const chart = (require('./books-engines').packs().packFor(country) || {}).chart || [];
  return { ledgers: chart.map((account) => ({ code: account.code, name: account.name, group: account.group })) };
}

module.exports = { save, list, send, cancel, ledgers, viewOf, PERMISSION_VERSION };
