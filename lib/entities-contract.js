/*
 * OWNS      the contract of routes/entities.js (23 of its 25 routes, /api/entities — the shop itself: the public vertical list, search and lookup, the profile, policy, the person's preferences,
 *           routing, the platform's populations, the platform report, erasure): each route's OpenAPI operation (S9) and the one way their refusals and faults are worded (the words, failed, policyFault).
 * CALLED BY routes/entities.js (schemaValidate on each route, router.openapi, problem(req, res, { status, ...words.x() } | failed(e, req, label) | policyFault(e, req)))
 *           → tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json · tests/api-problem-entities.test.cjs.
 * FLOW      operation → schemaValidate(operation, schemaOptions) at the route → the register reads router.openapi → the contract cases run from the same schemas
 *           a refusal → problem(req, res, { status, ...words.x(...) }) → the old body ({ error, message } · { error, code, message }) beside the Problem fields
 *           a thrown error → failed(e, req, label) | policyFault(e, req): the refusal the library meant (its own status and words) or a 500 that says nothing of its cause
 * CARD      28-platform-and-operations/entities-routes
 * Reuses lib/products-contract.js (said · failed: the one way to word a refusal and a fault), lib/storefront-contract.js (refusalFor: the chain's "Validation failed" body),
 * lib/exposure.js (KEYS) and lib/owner.js (the owner sentence and code). This file shapes NO answer: the profile, the policy, the routing and the
 * populations are written by the route and the libraries, as before.
 *
 * ⚠️ POST /verify and POST /register ARE in this contract (7 Nov 2026 contract pass; /register: SEC-130 (A), its body and answer are declared, nothing narrowed). Both are the sign-in: /verify is an alias of routes/signin.js's verify handler (its operation is built from
 *    lib/signin-contract.js: the body is closed to the keys the web sends, the refusals the handler writes are Problems with the old keys, a gate names 403 · 409 · 503). /register's checks are
 *    routes/signin.js's express-validator chains and its own handlers, whose refusals are that file's sweep. Only registerNew's three refusals (the User ID is unusable or taken, the sign-up
 *    failed) are worded here; every success body, status, code, rate limit and header of sign-in is untouched.
 * ⚠️ The input schemas say what the handlers ALREADY take: names, nothing required, nothing narrowed. A handler answers a missing or odd value in its own sentence, and those sentences are frozen
 *    in docs/contracts/api-legacy.json, recorded from the code before the sweep. The one thing a schema refuses is a body that is not an object (a list): answered 400 in the chain's own body
 *    ({ error: "Validation failed", details }). A query value is declared as ONE text value (B2, 4 Nov): a value given twice (or as a list) is refused 400 in the same body; any single value, odd or empty, is read as it always was; a path argument is plain text.
 * ⚠️ A legacy `code` key is kept: the Problem's `code` is that same word where the old body had one (USER_ID_*, CURRENCY_*, OWNER_ONLY, VISIBILITY_NOT_MIGRATED, TAX_ID_BAD ...).
 * ⚠️ The Problem owns `hint`: the two database refusals that carried a `hint` key (routing, a desk) keep the database's own hint when it gave one; when it gave none the key used to be null and is now
 *    the register's sentence.
 */
'use strict';
const { waiting } = require('./not-migrated');
const { internalSpec } = require('./problem');
const { SAFE_SENTENCE } = require('./respond');
const { contractOf, object, any, text } = require('./contract-kit');
const bounds = require('./bounds'); /* the one set of input bounds: a list's page size is bounds.limit() (column 16, resource_cap) */
const { ENTITY_VERIFY_ANSWER, VERIFY_REFUSALS, VERIFY_BODY } = require('./signin-contract'); // POST /verify is the sign-in's alias: routes/signin.js's handler, its own operation here
const { said, failed } = require('./products-contract');
const { refusalFor } = require('./storefront-contract');
const owner = require('./owner');
const exposure = require('./exposure');
const platformroot = require('./platformroot');
const policy = require('./policy');

/* ── the words ──────────────────────────────────────────────────────────────────────────────────────────── */
const BAD_REQUEST = 'ENTITY_BAD_REQUEST';
const CLASH = 'ENTITY_CLASH';
const NOT_MIGRATED = 'ENTITY_NOT_MIGRATED';
const NO_ROOT = 'NO_PLATFORM_ROOT';
const NOT_ROOT = 'NOT_PLATFORM_ROOT';
const badRequest = (error, message) => said(BAD_REQUEST, { error, message });
const notFound = (legacy) => said('NOT_FOUND', legacy);
const clash = (error, message) => said(CLASH, { error, message });
/** a part the database does not hold yet; the migration id (b249 ...) stays out of the words */
const notYetThere = (what) => said(NOT_MIGRATED, { error: 'Not available yet', message: waiting(what, false, 'Nothing was changed.') });

/** the User ID sentences: one source for the sign-up (registerNew) and the profile save */
const userIdTaken = (value) => said('USER_ID_TAKEN', { error: 'That User ID is taken', code: 'USER_ID_TAKEN', message: '"' + value + '" is already registered. Choose another — it cannot be changed later.' });
const userIdInvalid = (reason, more) => said('USER_ID_INVALID', Object.assign({ error: 'Choose a User ID', code: 'USER_ID_INVALID', message: reason }, more));
const userIdFixed = (existing) =>
  said('USER_ID_IMMUTABLE', {
    error: 'A User ID cannot be changed',
    code: 'USER_ID_IMMUTABLE',
    message:
      'Your User ID is "' + existing + '". It is how people sign in and how everything else is named, so it is fixed for the life of the business — like an email address. The name above it can be changed to anything.',
    user_id: existing
  });
const userIdEntityOnly = () =>
  said('USER_ID_ENTITY_ONLY', {
    error: 'Not permitted',
    code: 'USER_ID_ENTITY_ONLY',
    message: 'A User ID belongs to the business, not to a person. You sign in as "key@business" — that is your login, and it cannot be changed here.'
  });
/** REQ-COUNTRY-FIRST 5.4: the register door's refusal of a country the registrant chose but may not take (country-setup.refusalAtRegister: { code, title, message }) — its own words, never "this shop's country" (no shop exists yet) */
const countryRefused = (refusal) => said(refusal.code, { error: refusal.title, code: refusal.code, message: refusal.message });
const currencyEntityOnly = () =>
  said('CURRENCY_ENTITY_ONLY', {
    error: 'Not permitted',
    code: 'CURRENCY_ENTITY_ONLY',
    message: 'The currency your prices are written in belongs to the business. Ask whoever runs the account to change it in Settings.'
  });
/** the library's own refusal of a currency ({ code, message[, allowed] }): kept whole, under the screen's word "Currency not permitted" */
const currencyRefused = (refusal) => ({ code: refusal.code, detail: refusal.message, legacy: Object.assign({ error: 'Currency not permitted' }, refusal) });
/** the ONE currency lock (country-setup.currencyLockRefusal): a shop that has traded keeps its money; its sentence names what fixed it */
const currencyLocked = (refusal) => ({ code: refusal.code, detail: refusal.message, legacy: { error: "Currency is fixed", message: refusal.message, code: refusal.code } });
const TAX_NUMBER_AT_COUNTRY_SETUP = "TAX_NUMBER_AT_COUNTRY_SETUP";
/** ABN-HOME: the business/tax number is changed in Country setup only (one home) */
const taxNumberAtCountrySetup = () => said(TAX_NUMBER_AT_COUNTRY_SETUP, { error: "Tax number not changed here", code: TAX_NUMBER_AT_COUNTRY_SETUP, message: "The business number is set in Country setup (Settings, Country setup), not here." });
/** a catalogue visibility the plan or the operator closed: the sentence names who closed it */
const visibilityCapped = (verdict, by) => ({ code: verdict.status === 400 ? BAD_REQUEST : 'VISIBILITY_CAPPED', detail: verdict.message, legacy: { error: 'Not allowed', message: verdict.message, capped_by: by } });
const visibilityNotMigrated = () =>
  said('VISIBILITY_NOT_MIGRATED', { error: 'Not stored', message: waiting('Network visibility', false, 'Nothing was changed; the item keeps its current visibility.'), code: 'VISIBILITY_NOT_MIGRATED' });
/** a team or a desk the database's trigger refused: its own sentence, and its hint when it gave one; callers ask knownerr.isTriggerRefusal(e) first (SEC-94), any other 23514 is a fault */
const triggerRefused = (error, e) => Object.assign(said(CLASH, { error, message: e.message }), e.hint ? { hint: e.hint } : {});

const words = {
  searchTooShort: () => badRequest('Search query too short', 'Enter at least 2 characters'),
  meUnknown: () => notFound({ error: 'Entity not found' }),
  /* the shared handler of the two preference doors carries these two statuses in their words: only one of the doors can answer a 404 */
  unknownPrefSet: () => ({ status: 404, ...notFound({ error: 'Unknown preference set' }) }),
  badPreference: (message) => ({ status: 400, ...badRequest('Bad preference', message) }),
  exposureNoSwitch: () => badRequest('validation', 'switches required — keys: ' + exposure.KEYS.join(', ')),
  policyOwnerOnly: (sentence) => said(owner.OWNER_ONLY, { error: owner.OWNER_ONLY_WORDS, code: owner.OWNER_ONLY, may: false, why: sentence, message: sentence }),
  userIdTaken,
  countryRefused,
  userIdInvalid,
  userIdFixed,
  userIdEntityOnly,
  currencyEntityOnly,
  currencyRefused,
  currencyLocked,
  taxNumberAtCountrySetup,
  visibilityCapped,
  visibilityNotMigrated,
  badHandler: () => badRequest('Bad handler', 'dispute_handler_actor_id must be an actor under your entity'),
  userIdRace: () => clash('Taken', 'That user_id is already in use'),
  sealed: () => said('ENTITY_SEALED', { error: 'Forbidden', message: 'Protected (sealed) entity — cannot be erased.' }),
  routingBadKind: () => badRequest('Not a routable kind', 'Routing is set per kind of work, and that is not one of them.'),
  routingNotThere: () => notYetThere('The routing table'),
  routingFolderNone: () => notFound({ error: 'Folder not found' }) /* SEC-100: an unknown folder and another shop's folder, one answer */,
  routingPersonNone: () => notFound({ error: 'Person not found' }) /* SEC-103: an unknown person and another shop's person, one answer */,
  teamOutsideNetwork: (e) => triggerRefused('Not your network', e),
  folderGone: () => clash('Gone', 'That folder or person no longer exists. Pick another.'),
  populationCodeUnusable: () =>
    badRequest('Not a usable code', 'Lowercase letters, digits and underscore, 2–24 characters, starting with a letter. It is stored on every entity in the population and appears in links.'),
  populationNeedsName: () => badRequest('Needs a name', 'What should it be called?'),
  populationNeedsNote: () => badRequest('Needs a note', 'Say what this population is for. A world nobody can describe is one nobody can decide to use.'),
  populationExists: (code) => clash('Already exists', 'There is already a population called ' + code + '.'),
  populationRegistryMissing: () => notYetThere('The population registry'),
  identityUnknown: () => notFound({ error: 'Not found' }) /* K-1: an id in the address that is not an id names no business */,
  noSuchPopulation: (code) => notFound({ error: 'No such population', message: 'There is no population called ' + code + '.' }),
  deskColumnMissing: () => notYetThere('The desk setting'),
  notADesk: (e) => triggerRefused('Not a desk for this population', e),
  misNoRoot: () => said(NO_ROOT, { error: platformroot.NO_ROOT_BODY.error, message: platformroot.NO_ROOT_BODY.message }),
  misNotRoot: () => said(NOT_ROOT, { error: 'Not the platform root', message: 'The platform report is available to the operator entity only.' })
};

/** a 5xx that must not carry the cause but never had a `message` key either (the populations list): the screen's label alone */
const failedBare = (e, req, label) => internalSpec(req, e, { error: label });

/**
 * policyFault(e, req) — the spec of whatever PATCH /policy's catch got. A refusal the policy library meant (it carries a status, and a code when the pack names one: REG_KIND_NOT_OFFERED) keeps its
 * status, its code and its sentence; anything else is a 500 that says nothing of its cause.
 */
function policyFault(e, req) {
  if (!(e && e.status)) return failed(e, req, 'Policy update failed');
  const code = e.code || (e.status < 500 ? BAD_REQUEST : NOT_MIGRATED);
  const message = e.message || SAFE_SENTENCE;
  return { status: e.status, code, detail: message, legacy: Object.assign({ error: 'Policy update failed' }, e.code ? { code: e.code } : {}, { message }) };
}

const CODES = [
  ...new Set([
    BAD_REQUEST,
    CLASH,
    NOT_MIGRATED,
    NO_ROOT,
    NOT_ROOT,
    'INTERNAL',
    'INVALID_INPUT',
    'NOT_FOUND',
    'OWNER_ONLY',
    'NOT_PLATFORM',
    'ENTITY_SEALED',
    'USER_ID_TAKEN',
    'USER_ID_INVALID',
    'REGISTRATION_EXPIRED',
    'REGISTRATION_FINISHED',
    'TERMS_REQUIRED',
    'USER_ID_IMMUTABLE',
    'USER_ID_ENTITY_ONLY',
    'CURRENCY_ENTITY_ONLY',
    'CURRENCY_MALFORMED',
    'CURRENCY_NOT_ALLOWED',
    'COUNTRY_CHANGE_IS_NEW_ENTITY',
    'COUNTRY_NOT_OFFERED',
    'NO_COUNTRY_PACK',
    'TAX_ID_BAD',
    'VISIBILITY_CAPPED',
    'VISIBILITY_NOT_MIGRATED',
    'REG_KIND_NOT_OFFERED'
  ])
];

/* ── the shapes ─────────────────────────────────────────────────────────────────────────────────────────── */
const GATE_STATUS = { root: 404 };
const ROOT_GATE = ['root'];
/** the refusals a library raises beyond a row's own statuses: its status and code, the words are the library's (frozen in docs/contracts/api-legacy.json) */
const refusal = (status, code, when) => ({ status, code, when });
const PROFILE_BODY = ['display_name', 'gstn', 'logo_url', 'address', 'business_status', 'currency_code', 'supplies', 'storefront_access', 'self_copy_pref', 'dispute_handler_actor_id', 'user_id', 'ui_prefs', 'catalogue_visibility'];
/** the keys of the two preference sets (routes/entities.js PREF_SETS holds the same lists; tests/entities-strict-input.test.cjs compares them) and of the policy (lib/policy FLAGS, plus the platform-bound ones the library refuses in its own sentence) */
const LOCALE_PREF_KEYS = ['lang', 'langs', 'region', 'locale', 'nu', 'hc', 'ca', 'fw', 'tz', 'workdays'];
const UI_PREF_KEYS = ['theme', 'fs', 'motion', 'stripes', 'edition', 'font', 'weight', 'kural', 'start', 'netview'];
const POLICY_KEYS = Object.keys(policy.FLAGS).concat(Object.keys(policy.BOUND));
const PREFS_NOTE = 'a body of the preference keys to set (a key sent empty is removed)';

/** the query values GET /mis reads: each is one value (the handler reads it as text) */
const MIS_QUERY = ['population', 'ownership', 'sort', 'dir', 'q', 'kind', 'limit', 'offset', 'vertical', 'plan', 'position', 'visibility', 'entity_visibility', 'supplies', 'standing'];

const ROUTES = {
  'POST /register': { summary: 'Register a shop with an e-mail and a User ID, or ask for a sign-in code: a held or a free address gets the same words, and nothing says which accounts exist (SEC-130)', public: true, invalid: 400, inline: [400, 409, 422], body: ['email', 'user_id', 'id', 'display_name', 'mode', 'context', 'country', 'claim'], rules: { additionalProperties: false }, out: object(['message'], { message: text, email: text, need: text, dev_otp: text, handle: any, operator_issued: { type: 'boolean' } }, true) },
  'POST /register/finish': { summary: 'Finish a registration whose e-mail is confirmed: the User ID, the setup, the country details and the accepted terms, with the ticket the right code gave; once only, and it signs the new shop in', public: true, invalid: 400, inline: [400, 401, 409, 503], body: ['registration_token', 'user_id', 'constitution', 'context', 'agreed_at'], rules: { additionalProperties: false }, out: ENTITY_VERIFY_ANSWER },
  'POST /verify': { summary: 'Sign in with the code or the PIN sent to an e-mail or User ID; a wrong secret and an unknown account get the one sign-in sentence (SEC-81)', public: true, invalid: 400, inline: VERIFY_REFUSALS, body: VERIFY_BODY, rules: { additionalProperties: false }, out: ENTITY_VERIFY_ANSWER },
  'GET /constitutions': { summary: 'The verticals a registrant can choose at sign-up, the installation, and the countries it may pick (?tz= the device zone); no sign-in', public: true, query: ['tz'], invalid: 400, out: object(['constitutions', 'installation', 'allowed_countries', 'countries']) },
  'GET /search': { summary: 'Find a LISTED business (or, kind=product, a product in a listed shop) by name, here or on another installation (?q=, two characters or more; ?where=here|<installation>|all); an exact User ID or Bridge ID still finds one; never an internal one', query: ['q', 'kind', 'limit', 'where'], queryBounds: { limit: bounds.limit() }, invalid: 400, inline: [400, 404], out: object(['results', 'count', 'answers']) },
  'GET /search/places': { summary: 'The installations the Where picker offers: the ones we deal with that are active, by name and domain', out: object(['places']) },
  'GET /policy': { summary: "The shop's policy flags, with the words and who may change each (the owner asking ?with=pay also gets `pay`: the pay accounts and the pack version, read-only)", out: object(['flags', 'country', 'schema', 'bound', 'bound_schema', 'may', 'asked'], { asked: { type: 'object', additionalProperties: { type: 'boolean' } }, pay: { type: 'object' } }) },
  'PATCH /policy': {
    summary: "Change the shop's policy flags (a body of flag: value; the owner alone for some)",
    invalid: 400,
    inline: [403],
    body: POLICY_KEYS,
    rules: { additionalProperties: false },
    refusals: [refusal(400, BAD_REQUEST, 'a flag the policy does not know, one that is platform-bound, or a kind the shop country does not offer (REG_KIND_NOT_OFFERED)'), refusal(503, NOT_MIGRATED, 'the policy flags column is not set up yet')],
    out: object(['flags'])
  },
  'GET /header': { summary: "The shell's header sheet in one read: the business, its licences and whether it is trade ready", out: object(['business', 'licences', 'trade_ready']) },
  'GET /sides': { summary: 'What this business leans on and what leans on it, in one answer', out: object(['lean', 'use', 'roles', 'impact']) },
  'GET /me': { summary: 'The signed-in person and their shop: profile, capabilities, governance (?include=readiness,channels,vault bundles those reads)', query: ['include'], invalid: 400, inline: [404], out: object(['entity', 'capabilities', 'capabilities_debug', 'governance']) },
  'PATCH /me/prefs/:kind': { summary: "Store one of the person's own preference sets (kind: locale or ui); " + PREFS_NOTE, invalid: 400, body: LOCALE_PREF_KEYS.concat(UI_PREF_KEYS), rules: { additionalProperties: false }, out: object([]) },
  'PATCH /me/exposure': { summary: "The shop's default Shown to customers switches", invalid: 400, inline: [400], body: Object.fromEntries(exposure.KEYS.map((key) => [key, { type: 'boolean' }])), rules: { additionalProperties: false }, out: object(['message', 'exposure']) },
  'POST /me/preview-token': { summary: "A 15-minute key for the owner's preview of THIS shop: it opens that shop's preview read and no other door", invalid: 400, body: [], rules: { additionalProperties: false }, out: object(['token', 'expires_in']) },
  'GET /me/can-see-costs': { summary: 'May the caller see cost and margin in Offer Lab', out: object(['can_see_costs', 'is_owner', 'may_set_rate', 'may_set_tax_id']) },
  'PATCH /profile': {
    summary: "Change the shop's own details: name, tax number, address, currency, User ID (once), visibility",
    invalid: 400,
    inline: [403, 409, 422],
    body: PROFILE_BODY,
    refusals: [refusal(422, 'TAX_NUMBER_AT_COUNTRY_SETUP', 'a different business number: it is set in Country setup'), refusal(422, 'CURRENCY_NOT_ALLOWED', 'the currency is outside what the constitution permits'), refusal(409, 'COUNTRY_CHANGE_IS_NEW_ENTITY', 'the shop holds a product, a chit or a books entry: its money is fixed')],
    rules: { additionalProperties: false }, out: object(['message'])
  },
  'PATCH /:id/erase': { summary: 'Mark an identity erased (the platform only); a sealed one is refused, an id that names no entity is a 404', invalid: 400, inline: [403, 404], body: [], rules: { additionalProperties: false }, out: object(['message', 'id']) },
  'GET /usage': { summary: 'What this shop has been billed for (?days=, 1 to 365)', query: ['days'], invalid: 400, out: object(['ok', 'window_days', 'counts', 'total_cost_usd', 'rate_card', 'daily', 'by_meter', 'recent']) },
  'GET /routing/preview': { summary: 'Where a ticket of a kind would go (?kind=&audience=&to_bridge_id=); a value given twice is refused 400, else always 200, ok: false says why not', query: ['kind', 'audience', 'to_bridge_id'], invalid: 400, out: object([]) },
  'GET /routing': { summary: 'Where each kind of work goes: the folders, the people and the teams to choose from', out: object(['kinds', 'folders', 'people', 'teams']) },
  'PUT /routing': { summary: 'Set where one kind of work goes', invalid: 400, inline: [400, 404, 409], body: ['kind', 'folder_id', 'assignee_actor_id', 'route_to_entity_id'], rules: { additionalProperties: false }, out: object(['ok', 'kind']) },
  'GET /populations': { summary: "The platform's populations and the businesses that could answer each one's support (the platform root only)", gates: ROOT_GATE, inline: [403], out: object(['populations']) },
  'PUT /populations/:code/desk': { summary: "Name the business that answers a population's support, or clear it (the platform root only)", gates: ROOT_GATE, invalid: 400, inline: [403, 404, 409], body: ['desk_entity_id'], rules: { additionalProperties: false }, out: object(['ok', 'code', 'desk_entity_id']) },
  'POST /populations': { summary: 'Add a population (the platform root only)', gates: ROOT_GATE, invalid: 400, inline: [400, 403, 409], ok: 201, body: ['code', 'label', 'note'], rules: { additionalProperties: false }, out: object(['ok', 'code', 'label']) },
  'GET /mis': { summary: 'The platform report across every business (the platform root only; ?population= and the filters, paging and order of its lists)', query: MIS_QUERY, invalid: 400, inline: [403, 404], out: object([]) },
  'GET /entitlements': { summary: "The shop's plan, features and quotas, reported only (no route gates on them today)", out: object(['plan', 'name', 'sellable', 'limited', 'features', 'quotas', 'vertical', 'entity_kind', 'envelope', 'enforced', 'note']) }
};

const entities = contractOf({ mount: '/api/entities', routes: ROUTES, gateStatus: GATE_STATUS, extension: 'x-entities-refusals' });
const OPERATIONS = entities.OPERATIONS;

/* ── the schema's own refusal, in the shape these routes' chains always refused in ── */
/** the body that is not an object: the old chain's 400 "Validation failed" body, one entry for the body itself */
const schemaOptions = refusalFor([]);
/** PATCH /policy: a flag the policy does not know keeps the 400 body it always answered with ({ error: 'Policy update failed', message: 'Unknown or invalid policy flag: <key>' }, the web shows `message`); any other schema refusal is the chains' "Validation failed" */
const policyOptions = Object.assign({}, schemaOptions, {
  legacy: (failures, req) => {
    const unknown = failures.find((failure) => failure.code === 'UNKNOWN_FIELD');
    return unknown ? { error: 'Policy update failed', message: 'Unknown or invalid policy flag: ' + unknown.field } : schemaOptions.legacy(failures, req);
  }
});
/** the schemaValidate options of one route: the chains' own, but for the one route above */
const optionsFor = (route) => (route === 'PATCH /policy' ? policyOptions : schemaOptions);

module.exports = { LOCALE_PREF_KEYS, UI_PREF_KEYS, POLICY_KEYS, words, said, failed, failedBare, policyFault, CODES, schemaOptions, optionsFor, OPERATIONS, ROUTES, entities, allowedStatuses: entities.allowedStatuses };
