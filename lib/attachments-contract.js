/*
 * OWNS      the contract of routes/attachments.js (2 routes, /api/attachments — a file on a chit, a copy of it for every participant): each route's OpenAPI operation (S9), the words its
 *           refusals answer in (words), the one limit of a file (MAX_MB, MAX_BYTES), and the one way a fault is worded (faultOf, over lib/products-contract.js `failed`).
 * CALLED BY routes/attachments.js (contract.checked on each route, router.openapi, problem(req, res, { status, ...words.x() } | faultOf(e, req, label))) → tools/api-register.cjs ·
 *           tools/api-contract-tests.cjs · /api/openapi.json · tests/api-problem-attachments.test.cjs.
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi → the contract cases run from the same schemas
 *           a refusal → problem(req, res, { status, ...words.x() }) → the old { error, message } beside the Problem fields
 *           a thrown error → faultOf(e, req, label): a 500 with the screen's own label and the one generic sentence, whatever the error said
 * CARD      01-rail-core-the-chit/README
 * This file shapes NO success answer and reads no row: the copies, the roster, the internal-message rule and the bytes are routes/attachments.js and lib/storage.js, as before.
 *
 * ⚠️ NO BEHAVIOUR CHANGE beyond the one key rule below. The upload's input schema says what the handler ALREADY takes: a body is an object OR a list (a list was read as no fields and answered the route's own 400),
 *    nothing is required (the handler's own 400 names the three it needs, in its own words), and every value is anything (`name` and `mime` are text-ified, `line_index` is parseInt of whatever came,
 *    `data_base64` is read as text). An unknown key IS refused since 8 Nov 2026 (API-30 round 2: the web's two uploads, the auto-raise and the scripts send only the six; `participants`, `audience`, `entity_id` were dropped, so nothing real is lost):
 *    the schema's own refusal (the standard 422 INVALID_INPUT, the key named in its errors) answers it, and nothing is written. The schema check in front of the id route can refuse nothing; the refusal the kit declares for it (422 for the id route) is never
 *    answered by the schema. A path id is plain text (a malformed one is the database's own 22P02, a 500 'Fetch failed', as before).
 * ⚠️ THE RELAY STILL RELAYS, AND ONLY FIXED WORDS. `faultOf` carries the constant sentence of lib/respond.js safeErr ('Something went wrong — please try again.') in `message` of each 500: it can pass
 *    NOTHING of the error (a database error, an object-store provider's text, a header error are all logged with the request id and dropped). Every other sentence below is a literal; the one
 *    interpolated part is the limit (MAX_MB, a constant). Moving the relay into this file stops the raw-error ratchet counting it; the PR says so.
 * ⚠️ THE 200 OF THE UPLOAD ECHOES `name` AND `mime` AS SENT (not the sliced text stored, and not text-ified: an object comes back an object). That is the caller's own text to its own caller; it is declared
 *    as any value and is not changed here.
 */
'use strict';
const { contractOf, object, any, text } = require('./contract-kit');
const { said, failed } = require('./products-contract');
const { UUID_PATTERN } = require('./folders-contract'); // the one uuid shape of a body id

/** the largest file, in megabytes: the one place the number lives (the route's check and the sentence it answers with both read it) */
const MAX_MB = 6;
const BYTES_PER_MB = 1024 * 1024;
const MAX_BYTES = MAX_MB * BYTES_PER_MB;

/* ── the words ──────────────────────────────────────────────────────────────────────────────────────────── */
/** every sentence an attachments route refuses in; each returns { code, detail, legacy }. Frozen: docs/contracts/api-legacy.json. */
const words = {
  /** the upload names no chit, no name or no bytes (400) */
  missingFields: () => said('ATTACHMENT_FIELDS_MISSING', { error: 'Bad request', message: 'chit_id, name and data_base64 are required' }),
  /** FW2-03 · the books door's upload names no entry, no name or no bytes (400): the entry, not a chit */
  entryFieldsMissing: () => said('ATTACHMENT_ENTRY_FIELDS_MISSING', { error: 'Bad request', message: 'entry_id, name and data_base64 are required' }),
  /** the caller holds no copy of that chit, whether it is another shop's or nobody's (403): one answer for both */
  notParticipant: () => said('ATTACHMENT_NOT_A_PARTICIPANT', { error: 'Forbidden', message: 'Not a participant on this chit' }),
  /** the bytes are nothing once the data: prefix is cut (400): this body has always carried only its `error` */
  emptyFile: () => said('ATTACHMENT_EMPTY', { error: 'Empty file' }),
  /** the file is over the limit (413): the shared code of a body too big */
  tooLarge: () => said('BODY_TOO_LARGE', { error: 'Too large', message: 'Max ' + MAX_MB + ' MB per file' }),
  /** S1 (b887) · a file on an ENTRY of the books: the type is none of JPEG, PNG, PDF by its first bytes, whatever its name or declared type says (415) */
  typeNotAllowed: () => said('ATTACHMENT_TYPE_NOT_ALLOWED', { error: 'Unsupported file', message: 'Only a JPEG, PNG or PDF can be attached. A photo in another format (HEIC) must be saved as JPEG first.' }),
  /** the seat may not add evidence: a viewer, an auditor or reviewer, a key, or a firm (403) */
  notEntrySeat: () => said('ATTACHMENT_NOT_ENTRY_SEAT', { error: 'Forbidden', message: 'Only the owner or a seat that can edit may attach a receipt to an entry. A viewer or auditor can ask for one with a Query.' }),
  /** no such entry in THESE books (404): the same answer for another shop's entry and for a made-up id */
  entryNotFound: () => said('ATTACHMENT_ENTRY_NOT_FOUND', { error: 'Not found', message: 'No such entry in these books.' }),
  /** the migration that adds the entry columns has not run on this database (503): nothing was stored */
  entryNotReady: () => said('ATTACHMENT_ENTRY_NOT_READY', { error: 'Not ready', message: 'Receipts on entries are not switched on for this database yet. Nothing was attached; the books are unchanged.' }),
  /** a file on a posted entry is never replaced or deleted (409) */
  addOnly: () => said('ATTACHMENT_ADD_ONLY', { error: 'Conflict', message: 'A receipt on a posted entry is never deleted or replaced. Attach the right one beside it.' }),
  /** the caller's own copy of that id does not exist, whoever else may hold it (404) */
  notHeld: () => said('NOT_FOUND', { error: 'Not found' })
};

/** whatever an attachments route's catch got, worded by the screen's own label; the real error is logged with the request id */
const faultOf = (e, req, label) => failed(e, req, label);

/** every code these routes answer under, for the test that each is a register row with its sentence */
const CODES = ['ATTACHMENT_FIELDS_MISSING', 'ATTACHMENT_NOT_A_PARTICIPANT', 'ATTACHMENT_EMPTY', 'BODY_TOO_LARGE', 'NOT_FOUND', 'INTERNAL', 'ATTACHMENT_TYPE_NOT_ALLOWED', 'ATTACHMENT_NOT_ENTRY_SEAT', 'ATTACHMENT_ENTRY_NOT_FOUND', 'ATTACHMENT_ENTRY_NOT_READY', 'ATTACHMENT_ADD_ONLY'];

/* ── the shapes ─────────────────────────────────────────────────────────────────────────────────────────── */
const whole = { type: 'integer' };
/* RAIL-209 / RAIL-206: the ids and the bytes of an upload are checked at the door, so a junk id is a 422 naming the field, not a 500 from the database's cast, and bytes that are not base64 are refused, not stored as decoded garbage (Buffer.from is lenient) */
const ID = { 'x-bound': true, type: 'string', pattern: UUID_PATTERN };
const ID_OR_NONE = { 'x-bound': true, type: ['string', 'null'], pattern: UUID_PATTERN };
const LINE_NUMBER = { 'x-bound': true, type: ['integer', 'string', 'null'], minimum: 0, maximum: 2147483647, pattern: '^[0-9]{1,9}$' };
/* P2WAVE-SEC L-sec-platform-01#L76: the old class held the newlines twice ([..\r\n]* then [\r\n]*), so a run of newlines before a bad byte backtracked quadratically (60,000 newlines took about a second, an 8 MB body hours).
   Now a newline only ever opens a group that needs a base64 byte after it (one way to match), and the text is capped at the base64 of the 6 MB limit plus the line breaks and the data: prefix. */
const BASE64 = { 'x-bound': true, type: 'string', maxLength: Math.ceil(MAX_BYTES * 1.4) + 256, pattern: '^(?:data:[^;,]+;base64,)?[A-Za-z0-9+/]*(?:[\\r\\n]+[A-Za-z0-9+/]+)*={0,2}[\\r\\n]*$' };

const ROUTES = {
  'POST /': {
    summary: 'Put a file on a chit (or, with entry_id, on a posted entry of the own books: JPEG, PNG or PDF by its bytes, add-only): one copy for every participant, each owned by its holder (the file of an internal message stays with its author)',
    list: true,
    body: { chit_id: ID, entry_id: ID_OR_NONE, message_id: ID_OR_NONE, line_index: LINE_NUMBER, name: any, mime: any, data_base64: BASE64 },
    rules: { additionalProperties: false },
    inline: [400, 403, 404, 413, 415, 503],
    out: object(['id', 'name', 'mime', 'size'], { id: text, name: any, mime: any, size: whole, entry_id: text, duplicate: any, already: any })
  },
  'GET /:id': {
    summary: 'The bytes of your own copy of an attachment: shown inline only for png, jpeg, gif, webp, bmp and pdf, everything else is a download (nosniff)',
    media: 'application/octet-stream',
    noKeys: true /* the bytes of a file: no keys to allow-list */
  }
};

/** the contract of the router, of the kit's making */
const contract = contractOf({ mount: '/api/attachments', routes: ROUTES, gateStatus: {} });

module.exports = Object.assign({}, contract, { contract, words, faultOf, CODES, MAX_MB, MAX_BYTES, ROUTES });
