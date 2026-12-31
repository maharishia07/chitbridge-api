/*
 * OWNS      the contract of routes/governance.js: each route's OpenAPI operation (S9) and the one way its refusals and faults are worded (said, faultOf, thrownAs, vaultFault, countrySetupFault, conformanceRefusal).
 * CALLED BY routes/governance.js (schemaValidate on each route, router.openapi, problem(req, res, said(...))) → tools/api-register.cjs · tools/api-contract-tests.cjs · tests/api-problem-governance.test.cjs.
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi → the contract cases run from the same schemas
 *           a refusal → problem(req, res, said({ status, code }, error, message)) → the old { error, message } beside the Problem fields
 *           a thrown error → thrownAs(e, req, error, shown) → the status the library chose, the old body, nothing of the cause on a 5xx
 * CARD      20-settings-governance-and-plan/governance-7-layers-govcontext
 * This file shapes NO answer and decides no governance rule: the constitution, the readiness passport and the trade profile are the libraries' (lib/readiness, lib/profile, governance/).
 *
 * ⚠️ The input schemas say what the handlers ALREADY take: names, nothing required, nothing narrowed. Every handler answers a missing or odd value in its own sentence
 *    ("display_name and email required", "Which supplier?"), and those are frozen (docs/contracts/api-legacy.json). Required fields and unknown-key refusal are API-3 (strict_input) with the owners' say.
 * A 4xx a LIBRARY throws (on /source, /compliance, /verify, /profile, /supplier-acceptance, /ai-draft, /country-setup, /profile/vault) shows its own words, as /ai-draft and /profile/vault always did (16 Dec, walk row 8; the one rule is respond.refusalWords).
 */
'use strict';
const { internalSpec } = require('./problem');
const { safeErr, SAFE_SENTENCE, refusalWords } = require('./respond');
const { contractOf, object, array } = require('./contract-kit');
const bounds = require('./bounds'); /* the one set of input bounds: a text past its size is refused in words and never reaches the database (junk fuzz, column 17) */

/** a refusal of the route's own: { status, code } and the old words — `error` always, `message` when the old body had one, any other old keys beside them */
function said(kind, error, message, extra) {
  const legacy = Object.assign({ error }, message === undefined ? {} : { message }, extra || {});
  return { status: kind.status, code: kind.code, detail: message === undefined ? error : message, legacy };
}
/** a read or write that threw something we did not expect: a 500 { error, message } that says nothing of its cause (S8); the real error is logged with the request id */
const faultOf = (e, req, error) => internalSpec(req, e, { error, message: SAFE_SENTENCE });

/** the code a library error carries when it is a word of ours (A_INVARIANT, VAULT_CHANGED ...); else the status's own */
const CODE_FORM = /^[A-Z][A-Z0-9_]+$/;
const CONFORMANCE = { code: 'CONFORMANCE' };
const BY_STATUS = [
  { status: 400, code: 'GOV_BAD_REQUEST' }, { status: 401, code: 'SIGN_IN_FIRST' }, { status: 402, code: 'AI_GATED' }, { status: 404, code: 'NOT_FOUND' }, { status: 409, code: 'GOV_CONFLICT' },
  { status: 413, code: 'BODY_TOO_LARGE' }, { status: 422, code: 'GOV_REFUSED' }, { status: 429, code: 'AI_LIMIT' }, { status: 502, code: 'AI_PROVIDER' }, { status: 503, code: 'GOV_NOT_AVAILABLE' }
];
const codeOf = (e, status) => (e && CODE_FORM.test(String(e.code)) ? e.code : (BY_STATUS.find((entry) => entry.status === status) || { code: status < 500 ? 'GOV_REFUSED' : 'INTERNAL' }).code);

/**
 * a thrown error whose `status` the library chose (a 4xx refusal, or a 503 "not available yet"): the route keeps that status.
 * A 4xx shows the library's own sentence (respond.refusalWords: Athi walk 16 Dec row 8, a refused save said "Something went wrong"); a 5xx never does (S8).
 */
function thrownAs(e, req, error) {
  const status = (e && e.status) || 500;
  const spec = faultOf(e, req, error);
  if (status === 500) return spec;
  const notRead = e.code === 'PAPER_NOT_READ'; /* the writer's own fixed sentence over 500: try again */
  const ours = status < 500 || notRead;
  const words = notRead ? e.message : refusalWords(e); /* refusalWords answers the safe sentence over 500 */
  const refusal = { status, code: codeOf(e, status), detail: ours ? words : spec.detail };
  return Object.assign(spec, refusal, { legacy: { error, message: words } });
}

/** the constitution refused an override (GovernanceError: A_INVARIANT tighten-only, B_CAPABILITY): 422 with the engine's own code and sentence */
const conformanceRefusal = (e) => ({ status: 422, code: CODE_FORM.test(String(e.code)) ? e.code : CONFORMANCE.code, detail: e.message, legacy: { error: 'conformance', code: e.code, detail: e.message } });

/** PUT /profile/vault: the library's own sentence is shown whenever it chose a status (a version clash, a vault not set up), the generic one otherwise */
function vaultFault(e, req) {
  if (e && e.code === 'VAULT_CHANGED') return said({ status: 409, code: 'VAULT_CHANGED' }, e.say, e.say, { code: e.code });
  if (!(e && e.status)) return faultOf(e, req, 'Save vault failed');
  safeErr(e, { id: req && req.id, path: req && req.path });
  const words = e.message || SAFE_SENTENCE;
  return { status: e.status, code: codeOf(e, e.status), detail: words, legacy: { error: 'Save vault failed', message: words } };
}

/** Country setup: a library error that SAYS something (e.say) answers in that sentence under { code, error, message }; any other is the route's generic fault */
function countrySetupFault(e, req, generic, fallbackStatus) {
  if (e && e.say) {
    const status = e.status || fallbackStatus;
    return { status, code: codeOf(e, status), detail: e.say, ...(e.field ? { field: String(e.field) } : {}), legacy: { code: e.code, error: e.say, message: e.say } };
  }
  return thrownAs(e, req, generic);
}

/* ── the contract: each route's OpenAPI operation, built from one row of ROUTES ── */
const GATE_STATUS = { platform: 403, writer: 403, owner: 403 };
const ENTITY_VIEW = ['minted_version', 'active_version', 'drift', 'plan', 'effective', 'exceptions'];
const AI_REFUSALS = [
  { status: 402, code: 'AI_GATED', when: 'the shop\'s AI wallet or plan does not allow the call' },
  { status: 413, code: 'BODY_TOO_LARGE', when: 'the context is too large to send' },
  { status: 429, code: 'AI_LIMIT', when: 'the shop is over its AI rate limit' },
  { status: 502, code: 'AI_PROVIDER', when: 'the model provider did not answer' },
  { status: 503, code: 'AI_NOT_CONNECTED', when: 'AI is not connected on this installation (no key)' }
];
/** PUT only: a different country or currency after trading is refused; GET answers only the migration wait */
const SETUP_WRITE_REFUSALS = [
  { status: 409, code: 'COUNTRY_CHANGE_IS_NEW_ENTITY', when: 'a different country or currency is a new entity' },
  { status: 503, code: 'COUNTRY_SETUP_NOT_MIGRATED', when: 'Country setup arrives with the next database update' },
  { status: 400, code: 'COUNTRY_BASIS_NOT_BUILT', when: 'a tax basis the law offers (NZ payments, hybrid) is chosen but the books cannot return it yet' },
  { status: 409, code: 'TAX_DEREGISTER_UNCONFIRMED', when: 'a registered shop is told to stop charging tax without confirm_deregister: true' },
  { status: 422, code: 'NO_COUNTRY_PACK | COUNTRY_NOT_OFFERED', when: 'a country that has no pack, or is not shown for new setups, and is not the stored country of the shop (REQ-COUNTRY-FIRST)' }
];
const SETUP_REFUSALS = [SETUP_WRITE_REFUSALS[1], { status: 403, code: 'BOOKS_GRANT_NONE | BOOKS_GRANT_ENDED', when: "a firm seat's books grant is missing, ended, paused or not yet accepted, or names another shop (the same words as every grant read; ACC-449)" }];
const VAULT_REFUSALS = [
  { status: 503, code: 'VAULT_ENC_UNCONFIGURED | VAULT_STORE_MISSING', when: 'the vault is not set up on this installation' },
  { status: 409, code: 'BANK_EDIT_ON_SETTINGS', when: 'Bank settings is on and the save would change a bank section' }
];
/**
 * S33 strict input: a write's body lists every key its handler (or the library behind it) reads and every key a web caller sends (app.html · app/cap-readiness.js · app/cap-country.js · app/cap-shop.js · app/cap-print.js · app/cap-assist.js · app/cap-dispute.js),
 * and refuses any other by name. A key declared that the handler ignores (profile's certs and party) stays declared. POST /conformance is NOT closed and is TOLERANT BY DESIGN (S33-T, record_as_body): its handler takes the whole body as the thing to check when `data` is absent, so the body is the record; `data` and `scope` are typed, a junk value is refused.
 */
const CLOSED = { additionalProperties: false };
/* a handle or id in the path: some text, no control character (a NUL byte was a 500 from the database), no longer than any handle */
const HANDLE = Object.assign({}, bounds.text({ max: 200 }), { minLength: 1 });
/* a clearance's fields: each text bounded (a 20 KB value past an index was a 500), the end date a real-looking day or empty (a text the database cannot read as a date was a 500) */
const CLEARANCE_TEXT = bounds.orNull(bounds.text({ max: 200 }));
/** a field the put-back cannot do without: a text, never empty and never null */
const PAPER_KEY = Object.assign(bounds.text({ max: 200 }), { minLength: 1 });
const CLEARANCE_DAY = { 'x-bound': true, type: ['string', 'null'], maxLength: 10, pattern: '^$|^(19|2\\d)\\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$' };
const CLEARANCE_BODY = { standard_key: CLEARANCE_TEXT, doc_key: CLEARANCE_TEXT, evidence_ref: bounds.orNull(bounds.text({ max: 2000, lines: true })), valid_until: CLEARANCE_DAY };
const ROUTES = {
  'GET /entities/:id': { summary: 'The protected entity\'s own view: plan, effective constitution and exceptions (a shop reads its own; the platform reads any)', inline: [503], out: object(ENTITY_VIEW) },
  'POST /entities': { summary: 'Create a governed entity under the active constitution (platform only)', gates: ['platform'], inline: [400, 409, 503], body: ['params_override', 'plan', 'display_name', 'email'], rules: CLOSED, ok: 201, out: object(['id', 'effective', 'exceptions']) },
  'POST /entities/:id/reattest': { summary: 'Re-stamp an entity to the active constitution and clear its drift (platform only)', gates: ['platform'], inline: [503], body: [], rules: CLOSED, out: object(['message', 'constitution_version', 'drift', 'effective', 'exceptions']) },
  'POST /conformance': { summary: 'Advisory check of a process or chit against the active standards: a verdict, nothing is blocked', gates: ['platform'], body: { data: { type: ['object', 'null'] }, scope: { type: ['string', 'null'] } } },
  'GET /boilerplate/:key': { summary: 'A sealed boilerplate: its declared sources and bound locale', gates: ['platform'], out: object() },
  'POST /boilerplate/:key/adopt': { summary: 'Stamp the caller\'s entity with a boilerplate so it resolves that mould\'s declared sources', gates: ['platform'], body: [], rules: CLOSED, out: object(['message', 'boilerplate', 'standards', 'locale']) },
  'POST /source': { summary: 'Register a source as a sealed source-entity and stamp it (platform only)', gates: ['platform'], inline: [400], body: ['source_key', 'title', 'facet', 'kind', 'template'], rules: CLOSED, refusals: [{ status: 400, code: 'GOV_BAD_REQUEST', when: 'the source key or kind is missing or unknown' }], out: object(['message', 'source']) },
  'GET /source/:key': { summary: 'A source: its typed content and its owning source-entity', out: object() },
  'GET /readiness': { summary: 'The caller\'s own trade readiness, optionally for a destination and vertical', query: ['destination', 'vertical', 'origin'], out: object(['may']) },
  'GET /lanes': { summary: 'The caller\'s market-readiness matrix: readiness per destination and the gaps', query: ['vertical', 'origin'], out: object(['may']) },
  'GET /track-record': { summary: 'The caller\'s own track record: counterparties, settled dealings, dispute health', out: object() },
  'GET /instruments': { summary: 'The commercial instruments grouped by the risk they cover', query: ['incoterm', 'cross_border'], out: object() },
  'GET /journey': { summary: 'The ordered settlement chain, with the partner and cover per stage', query: ['incoterm', 'cross_border'], out: object() },
  'GET /commerce-standards': { summary: 'The commerce standards (Incoterms, UCP, FRM) as governed source-entities', out: object() },
  'GET /profile': { summary: 'The shop\'s trade profile: mode, markets, sectors, adopted certificates', out: object() },
  'PUT /profile': { summary: 'Save the trade profile (owner or editor)', gates: ['writer'], body: ['trade_mode', 'markets', 'sectors', 'certs', 'adopted', 'party'], rules: CLOSED, refusals: [{ status: 400, code: 'GOV_BAD_REQUEST', when: 'a profile field the library cannot take' }], out: object() },
  'GET /vault-schema': { summary: 'The vault section types on offer and the tags that can be checked at source', out: object(['section_types', 'verifiable_tags']) },
  'PUT /profile/vault': { summary: 'Save the trade vault as a versioned merge-patch, or a first whole fill (owner or editor)', gates: ['writer'], inline: [409], body: ['version', 'patch', 'vault', 'sections', 'identity', 'signatory', 'registrations', 'banking', 'logistics'], rules: CLOSED, refusals: VAULT_REFUSALS.concat([{ status: 400, code: 'GOV_BAD_REQUEST', when: 'a vault the library cannot take' }, { status: 422, code: 'TAX_NUMBER_AT_COUNTRY_SETUP', when: 'a different business number: it is set in Country setup' }]), out: object() },
  'GET /profile/readiness': { summary: 'The shop\'s own required set (mandatory and adopted) resolved from its profile', out: object() },
  'GET /profile/path': { summary: 'The forward roadmap: which markets could be reached next and what to add', out: object() },
  'GET /country-setup': { summary: 'Country setup: country, currency, financial-year start, tax registration, and whether the step is still to do (a firm seat under a books grant reads only country, tax.registered, tax.number and asked.basis; an adviser grant also tax.input_credit)', refusals: SETUP_REFUSALS, out: object() },
  'PUT /country-setup': { summary: 'Complete Country setup (owner only)', gates: ['owner'], body: ['country', 'currency', 'fy_start_month', 'tax', 'particulars', 'timezone', 'source', 'confirm_deregister'], rules: CLOSED, refusals: SETUP_WRITE_REFUSALS, out: object() },
  'POST /ai-draft': { summary: 'Draft a clearance document with the AI co-assist: a draft for a person to confirm, metered per shop', inline: [400], body: { skill_id: CLEARANCE_TEXT, doc_type: CLEARANCE_TEXT, context: { type: ['object', 'null'] } }, rules: CLOSED, refusals: AI_REFUSALS, out: object() },
  'GET /ai-usage': { summary: 'The shop\'s AI spend', out: object() },
  'GET /ai-skills': { summary: 'The AI skills the co-assist can be invoked to do', out: object(['skills'], { skills: array() }) },
  'GET /readiness/:bridge_id': { summary: 'A counterparty\'s shareable readiness passport: status and validity only, never another shop\'s registry values', params: { bridge_id: HANDLE }, out: object(['supplier', 'facts']) },
  'POST /compliance': { summary: 'Gather a clearance document for the acting shop (owner or editor)', gates: ['writer'], body: Object.assign({}, CLEARANCE_BODY, { status: bounds.orNull(bounds.text({ max: 40 })) }), rules: CLOSED, refusals: [{ status: 400, code: 'GOV_BAD_REQUEST', when: 'a clearance the library cannot take' }, { status: 503, code: 'PAPER_NOT_READ', when: 'a read the save depends on did not answer; nothing is changed' }], out: object(['message']) },
  'POST /compliance/restore': { summary: 'Put a paper\'s earlier record back; the one it replaces is kept (owner or editor)', gates: ['writer'], body: { standard_key: PAPER_KEY, doc_key: PAPER_KEY, replaced_at: PAPER_KEY }, required: ['standard_key', 'doc_key', 'replaced_at'], rules: CLOSED, refusals: [{ status: 409, code: 'NOTHING_EARLIER', when: 'no earlier record of this paper is kept' }, { status: 409, code: 'EARLIER_CHANGED', when: 'the earlier record is not the one the caller saw (replaced_at); nothing is changed' }, { status: 503, code: 'PAPER_NOT_READ', when: 'a read the save depends on did not answer; nothing is changed' }], out: object(['message'], { message: { type: 'string' } }, true) },
  'POST /verify': { summary: 'Machine-verify a registry ID (IEC, GSTIN, PAN) and record the clearance (owner or editor)', gates: ['writer'], inline: [422], body: Object.assign({}, CLEARANCE_BODY, { id_type: CLEARANCE_TEXT, id_value: CLEARANCE_TEXT }), rules: CLOSED, refusals: [{ status: 400, code: 'GOV_BAD_REQUEST', when: 'a clearance the library cannot take' }, { status: 503, code: 'PAPER_NOT_READ', when: 'a read the save depends on did not answer; nothing is changed' }], out: object(['message', 'verdict']) },
  'POST /supplier-acceptance': { summary: 'Record that this shop looked at a supplier\'s readiness and accepted it (owner or editor)', gates: ['writer'], inline: [400, 404, 503], body: ['supplier', 'note'], rules: CLOSED, out: object(['message', 'acceptance', 'summary']) },
  'GET /supplier-acceptance/:handle': { summary: 'The latest acceptance of a supplier by this shop, if any', params: { handle: HANDLE }, out: object(['acceptance', 'applied']) }
};
/* Bank settings (off unless CB_BANK_SETTINGS is on): one account per Bank section of the vault, lib/bank-accounts */
const BANK_TEXT = bounds.text({ max: 80 });
const BANK_FIELDS = Object.fromEntries(['name', 'account_no', 'iban', 'bank_name', 'ifsc', 'bsb', 'swift', 'holder', 'kind', 'currency', 'upi_id', 'payid', 'limit_minor', 'limit_until'].map((key) => [key, BANK_TEXT]));
const BANK_REF = { ref: HANDLE };
const BANK_REFUSALS = [
  { status: 403, code: 'OWNER_ONLY', when: 'only the owner adds or changes bank details' },
  { status: 404, code: 'NOT_FOUND | BANK_ACCOUNT_GONE', when: 'Bank settings is off, or the account is not there' },
  { status: 409, code: 'BANK_ACCOUNT_TWICE | BANK_ACCOUNT_USED | BANK_HAS_BALANCE | BANK_MAIN_STAYS | BANK_ACCOUNT_RETIRED | BANK_NO_MAIN | BANK_LEDGER_TAKEN | BANK_ACCOUNT_FULL', when: 'the account cannot take that act as it stands' },
  { status: 422, code: 'BANK_FIELD_BAD | BANK_LEDGER_BAD | BANK_REF_NEEDED', when: 'a value that does not read as what it says it is' },
  { status: 503, code: 'BANK_DETAILS_UNREADABLE | VAULT_ENC_UNCONFIGURED | BANK_LAST4_NOT_READY', when: 'the saved details cannot be read or stored just now; nothing is changed' }
];
Object.assign(ROUTES, {
  'GET /bank-accounts': { summary: 'The shop\'s bank accounts, numbers as their last four (the owner may ask for one in full with show)', query: ['show'], inline: [403, 404, 503], refusals: BANK_REFUSALS.slice(0, 1).concat(BANK_REFUSALS[1], BANK_REFUSALS[4]), out: object(['accounts', 'books', 'checks', 'posting']) },
  'POST /bank-accounts': { summary: 'Add a bank account (owner); the same ref twice answers the first one', gates: ['owner'], inline: [404, 409, 503], body: Object.assign({ ref: BANK_TEXT, ledger: BANK_TEXT }, BANK_FIELDS), required: ['ref', 'name'], rules: CLOSED, refusals: BANK_REFUSALS, ok: 201, out: object(['account']) },
  'PATCH /bank-accounts/:ref': { summary: 'Change a bank account\'s name or details (owner); a changed number keeps the old one in its history', gates: ['owner'], inline: [409, 503], params: BANK_REF, body: BANK_FIELDS, rules: CLOSED, refusals: BANK_REFUSALS, out: object(['account']) },
  'POST /bank-accounts/:ref/retire': { summary: 'Retire a bank account that has been used (owner)', gates: ['owner'], inline: [409, 503], body: [], rules: CLOSED, params: BANK_REF, refusals: BANK_REFUSALS, out: object(['account', 'rules_off']) },
  'POST /bank-accounts/:ref/bring-back': { summary: 'Offer a retired bank account again (owner)', gates: ['owner'], inline: [409, 503], body: [], rules: CLOSED, params: BANK_REF, refusals: BANK_REFUSALS, out: object(['account']) },
  'DELETE /bank-accounts/:ref': { summary: 'Delete a bank account nothing has happened on (owner)', gates: ['owner'], inline: [409, 503], params: BANK_REF, refusals: BANK_REFUSALS, out: object(['deleted']) }
});
const contract = contractOf({ mount: '/api/governance', routes: ROUTES, gateStatus: GATE_STATUS, extension: 'x-governance-refusals' });

module.exports = { said, faultOf, thrownAs, vaultFault, countrySetupFault, conformanceRefusal, contract, OPERATIONS: contract.OPERATIONS, allowedStatuses: contract.allowedStatuses };
