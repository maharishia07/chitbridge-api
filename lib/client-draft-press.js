'use strict';
/**
 * @stage tested
 * lib/client-draft-press.js — the client's ONE press (NET-131): sign-in, business, opening balances, connection and access are all made, or nothing is.
 * OWNER     cb-network
 * RISK      security · money
 * OWNS      pressYes({ firm, draftId, seen, answer, context }) → { client_entity, user_id, suspense_minor }
 * CALLED BY the client's yes door, after the code was judged (its count commits apart).
 * FLOW      ONE transaction: bind FIRM (lock the draft, still sent, the version the client saw, still switched on) → bind CLIENT (identity → country setup → required answers →
 *           tree node, agency edge asked and approved → books on → opening → number claimed → sign-up evidence → grant) → bind FIRM again (draft = taken, exactly 1 row, else all rolls back).
 * ⚠️ NO SECOND WAY: every write goes through the writer the ordinary door uses (registration-row · country-setup.save · services/network requestEdgeOn/approveOn · books.enable/postOpening · books-grant.giveOn).
 * ⚠️ The firm is never the maker of the business: created_by stays NULL, so no re-issue door and no creator policy opens it to the firm.
 * CARD      04-network/connections-and-invitations
 */
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const log = require('./logger');
const { refusal } = require('./client-draft-refusal');

/** the caller's handle now speaks for `id` (row security reads these two; local to the transaction) */
const bind = (handle, id) => handle.query("SELECT set_config('app.current_entity', $1, true), set_config('app.current_actor', $1, true)", [String(id)]);

const changed = () => refusal('CLIENT_DRAFT_CHANGED', 409, 'This was changed since you opened it. Look at it again before you say yes.');
const gone = () => refusal('CLIENT_DRAFT_GONE', 410, 'This invitation is no longer open. Ask your accountant for a new one.');
const alreadyHere = () => refusal('CLIENT_TAXNO_HERE', 409, 'A business with this number is already on ChitBridge. Sign in to it and connect your accountant there.');
const hasSignIn = () => refusal('CLIENT_HAS_SIGN_IN', 409, 'This e-mail address already has a sign-in. Sign in and connect your accountant there.');

/** step 1 (firm's binding): the draft, locked, still open and the version the client saw; the firm still switched on; the firm's place on the tree */
async function openDraft(handle, firm, draftId, seen) {
  await bind(handle, firm);
  const found = await handle.query('SELECT * FROM client_draft WHERE draft_id = $1 AND entity_id = $2 FOR UPDATE', [draftId, firm]);
  const draft = found.rows[0];
  if (!draft || draft.state !== 'sent' || !draft.expires_at || new Date(draft.expires_at) <= new Date()) throw gone();
  if (Number(draft.version) !== Number(seen)) throw changed();
  const on = await handle.query('SELECT 1 FROM client_draft_sender WHERE entity_id = $1', [firm]);
  if (!on.rows.length) throw gone();
  await require('./client-draft-rules').refuseFirmAddress(handle, firm, draft.email); /* asked again here: the firm's people can change between the letter and the yes */
  const node = await require('../src/services/network').nodeOf(firm, {}, handle); /* ensured when the draft was saved */
  if (!node) throw gone();
  return { draft, node };
}

/** the user id offered from the business name, inside the 20 characters a user id may have */
const suggestedUserId = (name) => require('./handle').slug(name).slice(0, 20).replace(/-+$/, '');

/** step 2 (still the firm's binding): the number and the address are still free → the client's user id */
async function stillFree(handle, draft, wanted) {
  if (draft.tax_no) {
    const held = await handle.query('SELECT ops.client_taxno_held($1, $2) AS held', [draft.country, draft.tax_no]);
    if (held.rows[0].held) throw alreadyHere();
  }
  const lookup = require('./signin-lookup');
  if ((await lookup.candidates((sql, params) => handle.query(sql, params), 'email', draft.email)).length) throw hasSignIn();
  const { verdict, suggestion } = require('./signin-step1').userIdVerdict(wanted, draft.name);
  if (!verdict.ok) throw Object.assign(refusal('CLIENT_USER_ID', 400, verdict.reason), { suggestion });
  if ((await lookup.candidates((sql, params) => handle.query(sql, params), 'handle', verdict.value)).length) throw refusal('CLIENT_USER_ID_TAKEN', 409, 'That user id is taken. Choose another.');
  return verdict.value;
}

/** the client's identity row, through the one registration insert; an e-mail held by a record that is no account says so and is logged */
async function makeIdentity(handle, id, draft, userId) {
  const istest = require('./istest');
  const mark = istest.atRegistration(draft.email, await istest.ready());
  const { registrationRow } = require('./registration-row');
  const row = await registrationRow([id, require('./bridgeid').generateBridgeId(), draft.name, draft.email, userId, mark.entity_kind, draft.country],
    { mark, guess: { currency: draft.currency, timezone: draft.timezone }, status: 'active' });
  try {
    await handle.query(row.sql, row.args);
  } catch (e) {
    if (e.code === '23505' && /email/i.test(String(e.constraint || e.detail || ''))) {
      log.warn('client-draft: the address is held by a record that is no account', { draft: draft.draft_id });
      throw refusal('CLIENT_EMAIL_HELD', 409, 'We could not set up a sign-in for this e-mail address. Ask your accountant to use another one, or tell us.');
    }
    throw e;
  }
  await handle.query('UPDATE identities SET email_verified = true WHERE identity_id = $1', [id]); /* the code proved the mailbox */
}

/** the country setup body from the draft: the SAME writer and the SAME required-answers check the books route uses */
async function setUpBooksCountry(handle, id, draft) {
  const countrySetup = require('./country-setup');
  const pack = require('./regulation').packFor(draft.country);
  /* "unknown" is never stored as "not registered" (never default an unasked fact): the required-answers check below then refuses, and Send asks for yes or no */
  const registered = draft.gst === 'yes' ? true : draft.gst === 'no' ? false : null;
  const particulars = registered ? { period: draft.gst_period, basis: draft.gst_basis } : {};
  await countrySetup.save(handle, id, {
    country: draft.country,
    currency: draft.currency,
    timezone: draft.timezone,
    fy_start_month: pack && pack.fiscalYear ? pack.fiscalYear.startMonth : undefined,
    tax: Object.assign({ registered }, draft.tax_no ? { number: draft.tax_no } : {}, registered ? { scheme: 'regular' } : {}),
    particulars
  }, id);
  await require('./country-setup-missing').requireAnswers(handle, id);
}

/** the connection: the firm asks, the client accepts, through the two writers of an edge */
async function connect(handle, id, firmNode) {
  const network = require('../src/services/network');
  const child = await network.nodeOf(id, { ensure: true }, handle);
  const edge = await network.requestEdgeOn(handle, { parent: firmNode, child, type: 'agency', actor: firmNode, bothLocal: true });
  await network.approveOn(handle, edge.id, child);
}

/** books on, then the opening balances (none = balances later, nothing posted); a difference other than the one shown rolls everything back → what sits in Suspense */
async function openBooks(handle, id, draft, startDay) {
  const books = require('./books');
  await books.enable(handle, id, { by: id });
  const rows = Array.isArray(draft.opening) ? draft.opening : [];
  if (!rows.length) return 0;
  const money = require('./books-money-ops');
  const shown = money.sumMinor(rows, draft.currency, (row) => money.diffMinor(row.dr_minor || 0, row.cr_minor || 0, draft.currency));
  const posted = await books.postOpening(handle, id, { rows, date: startDay, currency: draft.currency, by: id, client_ref: 'client-draft-' + draft.draft_id });
  if (posted.suspense_minor !== shown) {
    log.error('client-draft: the opening posted is not the opening shown', { draft: draft.draft_id });
    throw refusal('CLIENT_OPENING_DIFFERS', 409, 'The opening balances did not post as you saw them. Nothing was set up. Ask your accountant to check them.');
  }
  return posted.suspense_minor;
}

/** the number's claim and the sign-up evidence, both under the client's binding */
async function claimAndRecord(handle, id, draft, context) {
  if (draft.tax_no) {
    try {
      await handle.query('SELECT ops.client_taxno_claim($1, $2, $3)', [draft.country, draft.tax_no, id]);
    } catch (e) {
      if (e.code === '23505') throw alreadyHere();
      throw e;
    }
  }
  await require('./signup-context').insertSignupContext((sql, params) => handle.query(sql, params), {
    identity_id: id, country: draft.country, currency: draft.currency, timezone: draft.timezone, locale: context.locale || null, languages: [], device: {},
    ip: context.ip || null, user_agent: context.user_agent || null, agreed_at: context.agreed_at, country_source: null
  });
}

/** the access the client gives, through the one writer of a grant */
async function giveAccess(handle, id, firm, choices) {
  const grants = require('./books-grant');
  const input = require('./client-access').grantInput(firm, choices);
  await grants.giveOn(handle, id, id, await grants.giveTerms(id, input));
}

/** step 3 (the firm's binding again): the draft is taken, its figures, number, address and secrets gone; exactly one row or everything rolls back */
async function markTaken(handle, firm, draft, id) {
  await bind(handle, firm);
  const done = await handle.query(
    `UPDATE client_draft SET state = 'taken', client_entity = $3, opening = '[]'::jsonb, tax_no = NULL, email = NULL, link_hash = NULL, code_hash = NULL, updated_at = now()
      WHERE draft_id = $1 AND entity_id = $2 AND state = 'sent' AND version = $4`,
    [draft.draft_id, firm, id, draft.version]
  );
  if (done.rowCount !== 1) throw gone();
}

/**
 * pressYes({ firm, draftId, seen, answer, context }) → { client_entity, user_id, suspense_minor }.
 * answer = { may: 'post'|'prepare'|'look', costs: true|false, until?, user_id?, agreed_at } (what only the client can say); context = { ip, user_agent, locale }.
 */
async function pressYes({ firm, draftId, seen, answer, context = {} }) {
  const agreedAt = answer && answer.agreed_at;
  if (typeof agreedAt !== 'string' || Number.isNaN(Date.parse(agreedAt))) throw refusal('CLIENT_TERMS_NEEDED', 422, 'Read the terms and tick that you agree.');
  const id = uuidv4();
  const made = await db.withTransaction(async (handle) => {
    const { draft, node } = await openDraft(handle, firm, draftId, seen);
    const startDay = require('./client-draft-rules').startDayOf(draft);
    const userId = await stillFree(handle, draft, String((answer && answer.user_id) || '').trim() || suggestedUserId(draft.name));
    await bind(handle, id);
    await makeIdentity(handle, id, draft, userId);
    await setUpBooksCountry(handle, id, draft);
    await connect(handle, id, node);
    const suspense = await openBooks(handle, id, draft, startDay);
    await claimAndRecord(handle, id, draft, Object.assign({ agreed_at: agreedAt }, context));
    await giveAccess(handle, id, firm, answer);
    await markTaken(handle, firm, draft, id);
    return { client_entity: id, user_id: userId, suspense_minor: suspense };
  });
  require('./country-setup').forget(id);
  require('./books-hooks').forget(id);
  return made;
}

module.exports = { pressYes, suggestedUserId };
