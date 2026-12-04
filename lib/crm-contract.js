/*
 * OWNS      the contract of the CRM routes (24): routes/crm.js (/api/crm) — each route's OpenAPI operation (S9) and the one way its refusals and faults are worded
 *           (said, crmFault, keyFence, notYourParty, noSuchFollowup).
 * CALLED BY routes/crm.js (schemaValidate on each route, router.openapi, problem(req, res, crmFault(e, req) | keyFence() | notYourParty() | noSuchFollowup()))
 *           → tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json · tests/api-problem-crm.test.cjs.
 * FLOW      operation → schemaValidate(operation, schemaOptions) at the route → the register reads router.openapi → the contract cases run from the same schemas
 *           a thrown error → crmFault(e, req) → the refusal the library meant (400 · 403 · 404 · 409 · 503, its own code and words) or a 500 that says nothing of its cause
 *           a refusal → problem(req, res, spec) → the old { code, error, message, why? } beside the Problem fields
 * CARD      11-crm-and-marketing/crm-routes
 * This file shapes NO answer: the parties, follow-ups, calls, leads, consent rows, requests and groups are lib/crm*.js, lib/privacy.js and lib/memberships.js, as before.
 *
 * ⚠️ LAW AND CONSENT live in these routes. Nothing here decides who may be contacted: privacy.gate answers 403 { code, why } from the library, and crmFault only carries
 *    that refusal to the caller with the words it always had. The privacy request due dates, the answer-once rule, the send gate and the import rules are the libraries'.
 * ⚠️ The input schemas say what the handlers ALREADY take: names, nothing required, nothing typed (a handler reads every field through String(...) and answers a missing or odd
 *    value in its own sentence, frozen in docs/contracts/api-legacy.json, recorded from the code before the sweep). A schema refuses a body that is not an object, a query value
 *    given twice, and (S33, the 13 writes) a body key no one reads: answered 400 in the CRM's own three keys, the unknown key named. A malformed id in a path stays the handler's own 400 BAD_ID (the path argument is plain text).
 * ⚠️ Libraries throw their refusals with a status and a code (bad(msg, status, code)); the status is read at run time, so 409 and 503 are listed in `x-crm-refusals`, not declared.
 */
'use strict';
const { waiting } = require('./not-migrated');
const { internalSpec } = require('./problem');
const { SAFE_SENTENCE } = require('./respond');
const { contractOf, object, array } = require('./contract-kit');
const { SEATS } = require('./role-matrix');
const bounds = require('./bounds'); /* the one set of input bounds (MKT-26) */

/** the old body of a refusal, as the spec parts problem() takes: { code, detail, legacy }; the words a person reads are `message`, else `error` */
const said = (code, legacy) => ({ code, detail: legacy.message === undefined ? legacy.error : legacy.message, legacy });

/* ── the words of a refusal ─────────────────────────────────────────────────────────────────────────────── */
const FAILED = { error: 'Failed', message: SAFE_SENTENCE };
const SIGN_IN_WORDS = 'Sign in to use CRM.';
const NOT_MIGRATED = { error: 'Not migrated yet', message: waiting('Follow-ups and call notes', true, 'Nothing was saved; write it down and add it after the update.') };
/** a key (a counter or a connector) reaches no CRM route: 403 SIGN_IN */
const keyFence = () => said('SIGN_IN', { code: 'SIGN_IN', error: SIGN_IN_WORDS, message: SIGN_IN_WORDS });
/** the party is not on this shop's list (or is another shop's: the same answer) */
const notYourParty = () => said('NOT_FOUND', { code: 'NOT_FOUND', error: 'Not found', message: 'Not your party.' });
/** no such follow-up in this shop */
const noSuchFollowup = () => said('NOT_FOUND', { code: 'NOT_FOUND', error: 'Not found', message: 'No such follow-up.' });

/** b276 not run (the code, or a missing table / column the follow-ups read): the short 503 every screen maps to its own line */
function migrationRefusal(e) {
  if (e && (e.code === 'CRM_NOT_MIGRATED' || require('./crm-followups').isTableGone(e))) return { status: 503, ...said('CRM_NOT_MIGRATED', Object.assign({ code: 'CRM_NOT_MIGRATED' }, NOT_MIGRATED)) };
  if (e && e.code === 'PRIVACY_NOT_MIGRATED') return { status: 503, ...said(e.code, { code: e.code, error: NOT_MIGRATED.error, message: e.message }) };
  if (e && e.code === 'LEADS_NOT_MIGRATED') return { status: 503, ...said('LEADS_NOT_MIGRATED', { code: 'LEADS_NOT_MIGRATED', error: e.message, message: e.message }) };
  return null;
}
/** K-1: Postgres refuses a NUL byte in text (22021; 22P05 inside a jsonb value). That is the caller's value, not our fault: a 422 (understood, not processable) in the CRM's three keys that names nothing of the database */
const BAD_TEXT = ['22021', '22P05'];
const badValue = () => ({ status: 422, ...said('CRM_BAD_REQUEST', { code: 'CRM_BAD_REQUEST', error: 'Cannot save this text', message: 'Cannot save this text. Type it again.' }) });
/**
 * crmFault(e, req) — the spec of whatever a CRM route's catch got. A migration not run is a 503 in the short words; a library's refusal (a status under 500, with its code or
 * REFUSED) keeps its status, code, sentence and `why`; anything else is a 500 that says nothing of its cause (the real error is logged with the request id).
 */
function crmFault(e, req) {
  const migration = migrationRefusal(e);
  if (migration) return migration;
  if (e && BAD_TEXT.includes(e.code)) return badValue();
  if (e && e.status && e.status < 500) {
    const code = e.code || 'REFUSED';
    return { status: e.status, ...said(code, Object.assign({ code, error: e.message, message: e.message }, e.why ? { why: e.why } : {})) };
  }
  return internalSpec(req, e, FAILED);
}

/** a body the schema refuses is answered 422 (API-S4) in the CRM's three keys: the first failure's sentence */
const schemaOptions = { status: 422, code: 'CRM_BAD_REQUEST', legacy: (failures) => ({ code: 'CRM_BAD_REQUEST', error: failures[0].detail, message: failures[0].detail }) };

/** every code this file's routes answer under, for the test that each is a register row with its sentence */
const CODES = [
  'CRM_NOT_MIGRATED', 'PRIVACY_NOT_MIGRATED', 'LEADS_NOT_MIGRATED', 'GROUPS_NOT_MIGRATED', 'SIGN_IN', 'REFUSED', 'CRM_BAD_REQUEST', 'NOT_FOUND',
  'BAD_ID', 'BAD_BEFORE', 'BAD_CHANNEL', 'BAD_PURPOSE', 'BAD_AFTER', 'BAD_ASSIGNEE', 'ASSIGNEE_VIEW_ONLY', 'NOT_ASSIGNEE', 'NOT_HOLDER_DONE', 'BAD_DUE', 'NEED_DAY', 'BAD_OUTCOME', 'BAD_GROUP', 'BAD_KIND', 'BAD_KEY',
  'BAD_NAME', 'BAD_PHONE', 'NO_ROWS', 'NO_TEXT', 'NOTHING_TO_DO', 'PURPOSE_FIXED', 'CHANNEL_NOT_SENDABLE', 'TOO_LONG', 'TOO_MANY', 'TOO_MANY_GROUPS', 'OWNER_ONLY', 'VIEW_ONLY',
  'EXISTS', 'MINT_REFUSED', 'HAS_DUES', 'IS_CUSTOMER', 'ANSWERED', 'NO_CONSENT', 'CONSENT_WITHDRAWN', 'SAID_NO', 'OPTED_OUT', 'INTERNAL'
];

/* ── the shapes ─────────────────────────────────────────────────────────────────────────────────────────── */
/** S33 strict input: a write's body lists every key the route, its library or a web caller (cap-crm*.js, cap-finance-cheques.js) sends, and refuses any other by name (UNKNOWN_FIELD, the old 400) */
const CLOSED = { additionalProperties: false };
const PAGE_QUERY = ['page', 'limit'];
const GATE_STATUS = { session: 403 };
const SESSION = ['session', 'refuses'];
const REFUSALS = [
  { status: 503, code: 'CRM_NOT_MIGRATED', when: 'the follow-up tables (b276) are not run yet' },
  { status: 503, code: 'PRIVACY_NOT_MIGRATED', when: 'the consent or request tables (b306, b307) are not run yet' },
  { status: 503, code: 'LEADS_NOT_MIGRATED', when: 'the lead stages table (b297) is not run yet' },
  { status: 409, code: 'GROUPS_NOT_MIGRATED', when: 'the named-group column (b205) is not run yet' },
  { status: 409, code: 'HAS_DUES', when: 'the party has open dues, so it cannot be removed' },
  { status: 409, code: 'IS_CUSTOMER', when: 'the party has traded, so it is a customer and has no lead stage to move' },
  { status: 409, code: 'EXISTS', when: 'the name or phone is already on the list' },
  { status: 409, code: 'ANSWERED', when: 'the privacy request is not found, or was already answered (an answer is given once)' },
  { status: 403, code: 'OWNER_ONLY', when: 'the action is the owner’s alone' },
  { status: 403, code: 'VIEW_ONLY', when: 'the login can only view' },
  { status: 403, code: 'NOT_ASSIGNEE', when: 'only the owner or the assignee can hand a follow-up on' },
  { status: 400, code: 'ASSIGNEE_VIEW_ONLY', when: 'the person named to hold a follow-up has view-only access (the one assignable rule, lib/assign-chit)' },
  { status: 403, code: 'NOT_HOLDER_DONE', when: 'only the owner or the person a follow-up is assigned to can mark it done or reopen it' },
  { status: 403, code: 'NO_CONSENT', when: 'the privacy gate refuses an out call or message (also CONSENT_WITHDRAWN, SAID_NO, OPTED_OUT), with its sentence as `why`' }
];

/* MKT-26: the text of an offer is text (a number or an object went out as "5" or "[object Object]"); null stays the handler's own NO_TEXT. The length is the one the sender cuts room from (lib/crm-groups TEXT_MAX); the footer room is the handler's */
const SEND_BODY = { text: bounds.orNull(bounds.text({ max: require('./crm-groups').TEXT_MAX, lines: true })), channel: {}, purpose: {}, dry: {}, include_overdue_ids: bounds.orNull(bounds.list({ of: bounds.text({ max: 64 }), max: 500 })) };

const ROUTES = {
  'GET /parties': { summary: 'The party list, one row per party, 500 a page (total · page · limit · next), narrowed by ?q (name, phone, e-mail, party no), with what this login may do', gates: SESSION, query: ['view', 'with', 'q', 'heads', ...PAGE_QUERY], queryBounds: { q: bounds.text({ max: 100 }), heads: bounds.oneOf(['1']) }, out: object(['parties', 'total', 'page', 'limit', 'next', 'may'], { parties: array() }) },
  'GET /parties/:id': { summary: 'One party: the list row, the relationship, points, open follow-ups and what this login may do', gates: SESSION, invalid: 400, out: object(['party_id', 'may']) },
  'GET /parties/:id/timeline': { summary: 'Everything that happened with a party, newest first, in pages', gates: SESSION, inline: [400], query: ['limit', 'before'], out: object(['party_id', 'entries', 'next_before', 'migrated', 'total', 'page', 'limit'], { entries: array() }) },
  'GET /parties/:id/contact-prefs': { summary: 'Every consent row of a party and who may be contacted on which channel, with the law’s words', gates: SESSION, invalid: 400, out: object(['party_id', 'history', 'may', 'law'], { history: array() }) },
  'POST /parties/:id/contact-prefs': { summary: 'Note one consent change: a new row, never an update (append-only)', gates: SESSION, inline: [400], ok: 201, body: ['channel', 'purpose', 'allowed', 'basis', 'source', 'source_ref', 'note'], rules: CLOSED, out: object(['pref']) },
  'POST /parties/:id/interactions': { summary: 'Log a call, visit, message or note; an out call or message asks the consent gate first', gates: SESSION, inline: [400], ok: 201, body: ['kind', 'direction', 'body', 'at', 'channel', 'purpose'], rules: CLOSED, out: object(['interaction']) },
  'GET /followups': { summary: 'The follow-ups, mine, all or the unassigned, open or done, in pages, with how many are late and due today', gates: SESSION, query: ['scope', 'done', ...PAGE_QUERY], out: object(['followups', 'total', 'page', 'limit', 'late', 'today', 'shop_day', 'may'], { followups: array() }) },
  'POST /followups': { summary: 'Make a follow-up for a party', gates: SESSION, inline: [400], refusals: [{ status: 404, code: 'NOT_FOUND', when: 'the party is not on this shop’s list' }], ok: 201, body: ['party_id', 'what', 'due_at', 'after', 'assignee_user_id', 'source'], rules: CLOSED, out: object(['followup']) },
  'PATCH /followups/:id': { summary: 'Mark a follow-up done, move its day, hand it on or reword it', gates: SESSION, inline: [400], body: ['done', 'due_at', 'after', 'assignee_user_id', 'what'], rules: CLOSED, out: object(['followup']) },
  'PATCH /followups': { seats: SEATS.OWNER_MANAGER_ONLY, refusals: [{ status: 409, code: 'STALE_FOLLOWUP', when: 'an Undo entry names who it expects to hold the follow-up (expected_holder) and someone else holds it now; nothing is moved' }], summary: 'Undo a hand-over of follow-ups: put each back with who held it (the previous[] list a hand-over answered); partner or manager; a follow-up since done is skipped and named', gates: SESSION, inline: [429], body: { previous: { type: 'array', maxItems: 500, items: { type: 'object', additionalProperties: false, required: ['followup_id'], properties: { followup_id: { type: 'string', maxLength: 64 }, actor_id: { type: ['string', 'null'], maxLength: 64 }, expected_holder: { type: ['string', 'null'], maxLength: 64 }, plug: { type: 'string', maxLength: 32 }, chit_id: { type: 'string', maxLength: 64 }, subject_id: { type: ['string', 'null'], maxLength: 64 } } } } }, rules: CLOSED, out: object(['moved', 'skipped'], { moved: { type: 'integer' }, skipped: array() }) },
  'DELETE /followups/:id': { summary: 'Delete a follow-up', gates: SESSION, invalid: 400, out: object(['ok']) },
  'DELETE /parties/:id': { summary: 'Remove a party from my list (owner only, no open dues); hides the row and deletes no history', gates: SESSION, invalid: 400, out: object(['ok', 'party_id']) },
  'POST /leads': { summary: 'Add one lead: a local party with its first stage', gates: SESSION, inline: [400], ok: 201, body: { name: { type: 'string', maxLength: 200 }, phone: {}, stage: {} }, rules: CLOSED, out: object(['party']) },
  'GET /calls': { summary: 'Today’s call queue and the outcome buttons', gates: SESSION, query: ['scope', ...PAGE_QUERY], out: object(['calls', 'total', 'page', 'limit', 'late', 'today', 'outcomes', 'may', 'shop_day'], { calls: array() }) },
  'POST /parties/:id/outcome': { summary: 'One tap after a call: the call logged, the next follow-up and the stage move in one go', gates: SESSION, inline: [400], ok: 201, body: ['outcome', 'followup_id', 'after', 'due_at'], rules: CLOSED, out: object(['interaction', 'followup', 'stage', 'suggest']) },
  'POST /leads/import': { summary: 'Import up to 500 leads a browser read from a CSV: added, merged or skipped (dry only previews; the preview answers 200)', gates: SESSION, inline: [400], ok: 201, body: ['rows', 'dry'], rules: CLOSED, out: object(['dry', 'added', 'merged', 'skipped', 'rows'], { dry: {}, added: {}, merged: {}, skipped: {}, rows: array() }, true) },
  'POST /parties/:id/stage': { summary: 'Move a lead to another stage: a new row, the old rows are the history', gates: SESSION, inline: [400], body: ['stage'], rules: CLOSED, out: object(['ok', 'party_id', 'lead']) },
  'POST /walk-ins/add': { summary: 'A phone that holds points becomes a local customer and the points move to them', gates: SESSION, inline: [400], ok: 201, body: { phone: {}, name: { type: 'string', maxLength: 200 } }, rules: CLOSED, out: object(['party', 'points_claimed']) },
  'GET /privacy-requests': { summary: 'The register of privacy requests and grievances, with who may answer', gates: SESSION, query: ['open', ...PAGE_QUERY], queryBounds: { limit: bounds.limit() }, out: object(['requests', 'total', 'page', 'limit', 'open', 'late', 'may_answer', 'why'], { requests: array() }) },
  'POST /privacy-requests': { summary: 'Log a privacy request: the due date is the one the law sets', gates: SESSION, inline: [400], refusals: [{ status: 404, code: 'NOT_FOUND', when: 'the party is not on this shop’s list' }], ok: 201, body: ['kind', 'who', 'party_id', 'country', 'received_at'], rules: CLOSED, out: object(['request']) },
  'POST /privacy-requests/:id/answer': { summary: 'The owner answers a privacy request, once', gates: SESSION, inline: [400], refusals: [{ status: 404, code: 'NOT_FOUND', when: 'the request is not one this shop holds (unknown, or another shop’s); ANSWERED is only for one already answered' }], body: ['outcome', 'answer'], rules: CLOSED, out: object(['request']) },
  'GET /segments': { summary: 'The segments and named groups with their counts, offers and who may be sent offers', gates: SESSION, out: object(['segments', 'groups', 'groups_migrated', 'consent_migrated', 'channel', 'purpose', 'customers', 'may'], { segments: array(), groups: array() }) },
  'GET /segments/:key/audience': { summary: 'The customers of a segment or a group as the send would read them: one page, searched (?q), sorted (?sort), narrowed to the overdue or not (?overdue), or every matching id (?ids=1, at most 5,000)', gates: SESSION, inline: [400], query: ['q', 'sort', 'ids', 'overdue', ...PAGE_QUERY], queryBounds: { q: bounds.text({ max: 100 }), sort: bounds.text({ max: 40 }), ids: bounds.oneOf(['1', 'true']), overdue: bounds.oneOf(['1', '0', 'all']), limit: bounds.limit() }, refusals: [{ status: 404, code: 'NOT_FOUND', when: 'no customer of this shop carries the group (unknown, or another shop’s)' }, { status: 422, code: 'SORT_NOT_ALLOWED', when: 'the sort key is not one the audience lists' }, { status: 422, code: 'TOO_MANY_TO_SELECT', when: 'ids=1 matches more than 5,000 customers; nothing is cut' }], out: object(['total'], { rows: array(), ids: array(), page: {}, limit: {}, capped: {}, cap_note: {} }, true) },
  'POST /groups': { summary: 'Make or change a named group: who to add and who to take out, in one go', gates: SESSION, inline: [400], ok: 201, body: ['name', 'add', 'remove'], rules: CLOSED, out: object(['name', 'added', 'removed', 'count']) },
  'DELETE /groups/:name': { summary: 'Take a group off every customer (owner only)', gates: SESSION, invalid: 400, out: object(['name', 'removed']) },
  'POST /segments/:key/send': { summary: 'Message a segment or a group through the one consent gate; dry gives the count and who is refused, by code', gates: SESSION, inline: [400], refusals: [{ status: 404, code: 'NOT_FOUND', when: 'no customer of this shop carries the group (unknown, or another shop’s)' }], body: SEND_BODY, rules: CLOSED, out: object(['key', 'send_ref', 'dry', 'channel', 'purpose', 'members', 'may', 'refused', 'refused_by', 'sent', 'sent_n', 'failed_n', 'refused_n', 'overdue'], { refused: array(), refused_by: array(), sent: array(), overdue: array() }) }
};

/** the contract of this area, of the kit's making */
const contract = contractOf({ mount: '/api/crm', routes: ROUTES, gateStatus: GATE_STATUS, refusals: REFUSALS, refusalsWhen: 'refuses', extension: 'x-crm-refusals' });
const OPERATIONS = contract.OPERATIONS;
/** the refusal statuses a test may see from one route */
const allowedStatuses = () => contract.allowedStatuses();

module.exports = { said, crmFault, keyFence, notYourParty, noSuchFollowup, schemaOptions, CODES, OPERATIONS, ROUTES, allowedStatuses, contract };
