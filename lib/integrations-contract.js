/*
 * OWNS      the contract of routes/integrations.js: each route's OpenAPI operation (S9) and the answers those routes gave before the standard (S2, S14).
 * CALLED BY routes/integrations.js (schemaValidate on each route, router.openapi) → tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json.
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi → the contract cases run from the same schemas
 * CARD      23-connectors-and-integrations/tally-connector
 * Kept apart from the route file so its handlers keep their places (and their history) while the contract grows here.
 */
'use strict';
const { problemResponse } = require('./problem');
const { SAFE_SENTENCE } = require('./respond');
const bounds = require('./bounds'); /* the one set of input bounds (CON-110, CON-123) */
const { shapeOf, outputFilter } = require('./output-allowlist'); /* S34: the answers' closed schemas, derived by tools/api-allowlist.cjs from recorded answers */

/* ── the contract: each route's OpenAPI operation, the ONE source the register, the contract tests, schemaValidate and /api/openapi.json share (S9) ──
   ⚠️ a page argument (page · limit · days · adapter) is declared as text: the route reads it leniently (a bad one falls back), and a schema that
   refused "abc" would turn a fallback into a refusal no caller has ever had. */
const refused = problemResponse;
const json = (schema) => ({ 'application/json': { schema } });
/* OpenAPI 3.1: a body that is not JSON is a string of its media type (API-STANDARD S9) */
const media = (type) => ({ [type]: { schema: { type: 'string', contentMediaType: type } } });
const object = (required, properties) => ({ type: 'object', required, properties: properties || {} });
const text = { type: 'string' };
const PAGE_PARAMS = [
  { name: 'page', in: 'query', required: false, schema: text },
  { name: 'limit', in: 'query', required: false, schema: text }
];
const pathParam = (name) => ({ name, in: 'path', required: true, schema: { type: 'string', minLength: 1 } });
const SESSION_OR_KEY = [{ bearer: [] }, { apiKey: [] }];
/** the 200 schema a GET route answers today (docs/contracts/api-output-shapes.json), else the hand-written one */
const answered = (route, handWritten, method = 'GET') => {
  const derived = shapeOf(method + ' /api/integrations' + route);
  return derived && String(derived.status) === '200' ? derived.schema : handWritten;
};
/** the output filter of a GET route as a list to spread after its gates (empty until a shape is derived from recorded answers) */
const filterFor = (route, method = 'GET') => {
  const filter = outputFilter(shapeOf(method + ' /api/integrations' + route), method + ' /api/integrations' + route);
  return filter ? [filter] : [];
};
/** S34: a 200 schema that lists the keys its handler answers and refuses the rest */
const CLOSED_KEYS = { additionalProperties: false };
const NO_SIGN_IN = refused('no or bad credentials');
const FAULT = refused('a fault of ours');
const KIT_OPERATION = {
  summary: 'What a kit should be: its version and every file with its hash (the update path)',
  tags: ['integrations'],
  security: SESSION_OR_KEY,
  responses: {
    200: { description: 'the manifest', content: json(answered('/kit', object(['version', 'at', 'files'], { version: text, at: text, files: { type: 'array', items: object(['name', 'sha256', 'bytes']) } }))) },
    401: NO_SIGN_IN,
    500: FAULT
  }
};
const KIT_FILE_OPERATION = {
  summary: 'One file of the kit, exactly as the zip carries it (the name is checked against the kit list)',
  tags: ['integrations'],
  security: SESSION_OR_KEY,
  'x-no-keys-to-leak': true /* the answer is the file's own text: no keys to allow-list (S34) */,
  parameters: [pathParam('0')] /* the wildcard: Express names it 0 */,
  responses: { 200: { description: 'the file', content: media('text/plain') }, 401: NO_SIGN_IN, 404: refused('not a file of the kit'), 422: refused('the file name is missing'), 500: FAULT }
};
const DOCS_OPERATION = {
  summary: "A connector's instruction document, as markdown",
  tags: ['integrations'],
  'x-no-keys-to-leak': true /* markdown text: no keys to allow-list (S34) */,
  parameters: [pathParam('id')],
  responses: { 200: { description: 'the document', content: media('text/markdown') }, 404: refused('no such connector, or it has no document'), 422: refused('the id is missing'), 500: FAULT }
};
const CATALOGUE_OPERATION = {
  summary: 'The connectors that exist, with a download each and whether this shop may have it',
  tags: ['integrations'],
  responses: {
    200: { description: 'catalogue', content: json(answered('/catalogue', object(['connectors'], { connectors: { type: 'array', items: object(['id', 'name', 'download', 'docs', 'may']) } }))) },
    401: refused('credentials were offered and are bad'),
    500: FAULT
  }
};
const DOWNLOAD_OPERATION = {
  summary: "A ZIP of the connector kit, connector.json filled in (the owner's download carries a key)",
  tags: ['integrations'],
  'x-no-keys-to-leak': true /* a zip file: no keys to allow-list (S34) */,
  parameters: [pathParam('id'), { name: 'adapter', in: 'query', required: false, schema: text }],
  responses: {
    200: { description: 'the kit', content: media('application/zip') },
    401: refused('credentials were offered and are bad'),
    404: refused('no such connector'),
    409: refused("not offered for this shop's country"),
    422: refused('the id is missing'),
    500: FAULT
  }
};
/**
 * S33-T: the heartbeat's `counters` is stored on the connector row, so it is bounded: at most COUNTER_KEYS_MAX keys, each a short snake_case name holding a whole number. The six the kit sends today
 * (tools/tally-connector/core.js counts) are named; a newer kit may add more up to the cap. Anything else is refused like any junk value.
 */
const COUNTER_KEYS_MAX = 20;
const COUNTER_NAMES = ['products_ok', 'orders_ok', 'stock_ok', 'receipts_ok', 'purchases_ok', 'failed'];
const COUNTERS = { type: 'object', maxProperties: COUNTER_KEYS_MAX, propertyNames: { pattern: '^[a-z][a-z0-9_]{0,39}$' }, properties: Object.fromEntries(COUNTER_NAMES.map((name) => [name, { type: 'integer', minimum: 0 }])), additionalProperties: { type: 'integer', minimum: 0 } };
const HEARTBEAT_OPERATION = {
  summary: 'A running connector checks in (key: connector)',
  tags: ['integrations'],
  security: [{ apiKey: [] }],
  requestBody: {
    content: json({
      type: 'object',
      properties: {
        id: { type: 'string', maxLength: 200 }, // API-18
        name: text,
        adapter: text,
        host: text,
        version: text,
        note: text,
        counters: COUNTERS,
        tally: { type: 'object' },
        source: { type: 'object' },
        streams: { type: 'array', items: text }
      }
    })
  },
  responses: {
    200: {
      description: 'seen',
      content: json(Object.assign(object(['ok', 'id', 'actor_id', 'created', 'seen', 'approved', 'reason', 'policy', 'owns', 'stream_owner'], { ok: { type: 'boolean' }, id: text, actor_id: text, created: {}, seen: text, approved: { type: 'boolean' }, reason: {}, policy: { type: 'object' }, owns: {}, stream_owner: { type: 'object' } }), CLOSED_KEYS))
    },
    400: refused('the check-in is not the shape a kit sends'),
    401: NO_SIGN_IN,
    403: refused('the key is not scoped for connector'),
    500: FAULT
  }
};
const APPROVE_OPERATION = {
  summary: "The owner approves a connector's PC (session only)",
  tags: ['integrations'],
  security: [{ bearer: [] }],
  parameters: [pathParam('actor_id')],
  requestBody: { content: json({ type: 'object', properties: {}, additionalProperties: false }) },
  responses: {
    200: { description: 'approved', content: json(Object.assign(object(['ok', 'enrol'], { ok: { type: 'boolean' }, enrol: { type: 'object' } }), CLOSED_KEYS)) },
    400: refused('the connector has no key to approve'),
    401: NO_SIGN_IN,
    403: refused('a key cannot approve itself'),
    404: refused('no such connector in this shop'),
    422: refused('the request is not valid'),
    500: FAULT
  }
};
const CHIT_ID = { type: 'string', pattern: '^[0-9a-f-]{36}$', examples: ['11111111-2222-3333-4444-555555555555'] };
/* S34: the answers are allow-lists; the record is exactly what the handler builds (routes/integrations.js POST /books: rec) */
const MAYBE_TEXT = { type: ['string', 'null'] };
const BOOKS_RECORD = Object.assign(object(['system', 'ref', 'outcome', 'why', 'at', 'host', 'actor_id'], { system: text, ref: MAYBE_TEXT, outcome: text, why: MAYBE_TEXT, at: text, host: MAYBE_TEXT, actor_id: {} }), CLOSED_KEYS);
/** CON-123: what the kit says about a voucher is one of the words it knows (the kit in tools/tally-connector writes exactly these) — a word it does not know was stored as a good answer before */
const BOOKS_KINDS = ['order', 'receipt', 'purchase'];
const BOOKS_OUTCOMES = ['ok', 'failed', 'dry', 'skipped'];
const BOOKS_BODY = {
  chit_id: CHIT_ID,
  kind: bounds.oneOf(BOOKS_KINDS),
  system: text,
  ref: bounds.orNull(Object.assign({}, bounds.text({ max: 120 }), { maxLength: undefined })), /* text or null; a long one is CUT to 120 by the handler and logged (the kit swallows a refusal, so the record would be lost in silence) */
  outcome: bounds.oneOf(BOOKS_OUTCOMES),
  why: text,
  at: text,
  host: text
};
const BOOKS_OPERATION = {
  summary: "The kit's write-back after a push: what the books answered for one order (key: connector)",
  tags: ['integrations'],
  security: [{ apiKey: [] }],
  requestBody: { content: json({ type: 'object', required: ['chit_id'], properties: BOOKS_BODY, additionalProperties: false }) },
  responses: {
    200: { description: 'recorded on the task', content: json(Object.assign(object(['ok', 'kind', 'books'], { ok: { type: 'boolean' }, kind: text, books: BOOKS_RECORD }), CLOSED_KEYS)) },
    400: refused('chit_id is missing or not an id, or kind, outcome or ref is not one the kit writes'),
    401: NO_SIGN_IN,
    403: refused('the key is not scoped for connector'),
    404: refused('no such order in this shop'),
    500: FAULT
  }
};
const STATUS_OPERATION = {
  summary: 'The connectors that have checked in: last seen, counters',
  tags: ['integrations'],
  security: SESSION_OR_KEY,
  parameters: PAGE_PARAMS,
  responses: {
    200: { description: 'connectors', content: json(answered('/status', object(['connectors', 'total', 'page', 'limit'], { connectors: { type: 'array' }, total: { type: 'integer' } }))) },
    401: NO_SIGN_IN,
    422: refused('a page argument is not valid'),
    500: FAULT
  }
};
const STREAMS_OPERATION = {
  summary: 'Who owns which stream, and the connectors that could carry each',
  tags: ['integrations'],
  security: SESSION_OR_KEY,
  responses: {
    200: { description: 'the map', content: json(answered('/streams', object(['streams', 'owner', 'connectors'], { streams: { type: 'array' }, owner: { type: 'object' }, connectors: { type: 'array' } }))) },
    401: NO_SIGN_IN,
    500: FAULT
  }
};
/** the stream ids PUT /streams takes (routes/integrations.js STREAM_LIST holds the same seven; tests/integrations-streams-strict.test.cjs compares them) */
const STREAM_IDS = ['products', 'stock', 'profile', 'order', 'purchase', 'receipt', 'party'];
/* CON-110: an owner is a kit id (a text a heartbeat could name: 120 at most, as the heartbeat cuts it), null or false to leave the stream unowned; that it IS a kit of this shop is the handler's (it reads the shop's connectors) */
const STREAM_OWNER = Object.assign({}, bounds.text({ max: 120 }), { type: ['string', 'null', 'boolean'] });
const STREAMS_SET_OPERATION = {
  summary: 'Give a stream to a connector, or leave it unowned (session only)',
  tags: ['integrations'],
  security: [{ bearer: [] }],
  requestBody: { content: json({ type: 'object', description: 'stream → kit id, or null to leave it unowned', properties: Object.fromEntries(STREAM_IDS.map((id) => [id, STREAM_OWNER])), additionalProperties: false }) },
  responses: {
    200: { description: 'the new map', content: json(Object.assign(object(['ok', 'owner'], { ok: { type: 'boolean' }, owner: { type: 'object' } }), CLOSED_KEYS)) },
    400: refused('no stream named, or the map was refused'),
    401: NO_SIGN_IN,
    403: refused('a connector cannot reassign its own streams'),
    422: refused('a stream was given something other than a kit id or null, or a kit id this shop does not hold (STREAM_OWNER_UNKNOWN)'),
    500: FAULT
  }
};
const SKIP_OPERATION = {
  summary: 'Set an order aside from the books, or lift that (session only)',
  tags: ['integrations'],
  security: [{ bearer: [] }],
  requestBody: { content: json({ type: 'object', required: ['chit_id'], properties: { chit_id: CHIT_ID, on: { type: 'boolean' }, why: text }, additionalProperties: false }) },
  responses: {
    200: { description: 'set aside or lifted', content: json(Object.assign(object(['ok', 'skipped'], { ok: { type: 'boolean' }, skipped: { type: 'boolean' } }), CLOSED_KEYS)) },
    400: refused('chit_id is missing or not an id'),
    401: NO_SIGN_IN,
    403: refused('a connector cannot decide this'),
    404: refused('no such order in this shop'),
    500: FAULT
  }
};
const RECONCILE_OPERATION = {
  summary: 'Did what left this account land in the books: one row per order, its state, the counts',
  tags: ['integrations'],
  security: SESSION_OR_KEY,
  parameters: [{ name: 'days', in: 'query', required: false, schema: text }],
  responses: {
    200: {
      description: 'the reconciliation',
      content: json(answered('/reconcile', object(['days', 'books_at', 'overdue_hours', 'connector_since', 'counts', 'by_system', 'rows'], { days: { type: 'integer' }, counts: { type: 'object' }, rows: { type: 'array' } })))
    },
    401: NO_SIGN_IN,
    422: refused('days is not valid'),
    500: FAULT
  }
};
const ASK_OPERATION = {
  summary: "Ask the store's connector for fresh stock (public; answered through the bell)",
  tags: ['integrations'],
  parameters: [pathParam('handle')],
  requestBody: { content: json({ type: 'object', properties: { codes: { type: 'array', maxItems: 500, items: text } }, additionalProperties: false }) } /* its one caller is the storefront page (shop.html), which sends {}: no tolerance needed (S33-T) */,
  responses: {
    200: { description: 'asked · listeners', content: json(Object.assign(object(['asked', 'listeners', 'ask_id', 'note'], { asked: { type: 'boolean' }, listeners: { type: 'integer' }, ask_id: { type: ['string', 'null'] } /* null when the shop's ask cap answered (ASK_PER_MINUTE): no ask was emitted */, note: text }), CLOSED_KEYS)) },
    404: refused('no open storefront by that handle'),
    422: refused('the request is not valid'),
    500: FAULT
  }
};
const STOCK_OPERATION = {
  summary: 'The stamped stock figures of a public storefront',
  tags: ['integrations'],
  parameters: [pathParam('handle')].concat(PAGE_PARAMS),
  responses: {
    200: { description: 'stock', content: json(answered('/stock/:handle', object(['stock', 'total', 'page', 'limit', 'at'], { stock: { type: 'array' }, total: { type: 'integer' }, at: text }))) },
    404: refused('no open storefront by that handle'),
    422: refused('the request is not valid'),
    500: FAULT
  }
};
const PROFILE_MAP_OPERATION = {
  summary: 'What we look for about the store, where it comes from, how trusted — with the current values',
  tags: ['integrations'],
  security: SESSION_OR_KEY,
  responses: {
    200: { description: 'the map', content: json(answered('/profile-map', object(['engine', 'version'], { engine: text, version: { type: 'integer' } }))) },
    401: NO_SIGN_IN,
    500: FAULT
  }
};
const PROFILE_OPERATION = {
  summary: "The connector writes the store's profile from its own system (rung copied; checks may raise it; never below a held rung)",
  tags: ['integrations'],
  security: [{ apiKey: [] }],
  requestBody: { content: json({ type: 'object', required: ['fields'], properties: { source: text, as_of: text, fields: { type: 'object' } } }) },
  responses: {
    200: { description: 'written · kept · the map', content: json(answered('/profile', Object.assign(object(['message', 'written', 'kept', 'rows', 'fields', 'order', 'issues', 'filled', 'total', 'rungs', 'state_name'], { message: text }), CLOSED_KEYS), 'POST')) },
    400: refused('no field the profile knows'),
    401: NO_SIGN_IN,
    403: refused('the key is not scoped for connector'),
    422: refused('a different business number: it is set in Country setup'),
    500: FAULT
  }
};

/* the answers these routes gave before the standard, kept beside the Problem fields (S2, S14) */
const FAILED_LEGACY = { error: 'Failed', message: SAFE_SENTENCE };
const NOT_FOUND_SAID = 'We could not find that.';
/* a connector kit in the field reads the old 400 body: its schema refusal stays 400 in those words until its next major (S2, S13) */
const KIT_REFUSAL = (message) => ({ status: 400, code: 'INTEGRATION_BAD_REQUEST', legacy: (failures) => ({ error: 'validation', message: message || failures[0].detail }) });
const CHIT_SAID = 'chit_id required';
/** CON-110: a NEW sentence (a new refusal, not a frozen old one, so it is not in SAID) */
const STREAM_OWNER_SAID = 'That is not a connector of this shop. Pick one from the list, or leave the stream unowned.';
/** the books door's schema refusal: the old 400 words for a missing chit_id, the failure's own sentence for the kind, outcome or ref (CON-123) */
const BOOKS_REFUSAL = Object.assign({}, KIT_REFUSAL(), {
  legacy: (failures) => ({ error: 'validation', message: failures[0].field === 'chit_id' ? CHIT_SAID : failures[0].detail })
});
const PROFILE_FIELDS_SAID = () => 'fields{} required — keys: ' + require('./profile-map').FIELDS.map((item) => item.key).join(', ');

/* the sentences of the refusals these routes keep, word for word (each is a frozen legacy message) */
const SAID = {
  approveKey: 'A key cannot approve itself — sign in.',
  noKey: 'This connector has no key to approve',
  streamsKey: 'a connector cannot reassign its own streams',
  noStream: 'name at least one stream',
  skipKey: 'a connector cannot decide this — sign in'
};

module.exports = { STREAM_IDS, BOOKS_OUTCOMES, filterFor, KIT_OPERATION, KIT_FILE_OPERATION, DOCS_OPERATION, CATALOGUE_OPERATION, DOWNLOAD_OPERATION, HEARTBEAT_OPERATION, APPROVE_OPERATION, BOOKS_OPERATION, STATUS_OPERATION, STREAMS_OPERATION, STREAMS_SET_OPERATION, SKIP_OPERATION, RECONCILE_OPERATION, ASK_OPERATION, STOCK_OPERATION, PROFILE_MAP_OPERATION, PROFILE_OPERATION, FAILED_LEGACY, NOT_FOUND_SAID, KIT_REFUSAL, BOOKS_REFUSAL, STREAM_OWNER_SAID, CHIT_SAID, PROFILE_FIELDS_SAID, SAID };
