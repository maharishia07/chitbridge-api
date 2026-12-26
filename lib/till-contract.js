/*
 * OWNS      the contract of routes/till.js (the counter's 41 routes): each route's OpenAPI operation (S9) and the one way its refusals and faults are worded (said, badRequest, notFound, relayed, failed, refusalOf).
 * CALLED BY routes/till.js (schemaValidate on each route, router.openapi, problem(req, res, { status, ...badRequest(...) })) → tools/api-register.cjs · tools/api-contract-tests.cjs · /api/openapi.json · tests/api-problem-till.test.cjs.
 * FLOW      operation → schemaValidate(operation, schemaOptions) at the route → the register reads router.openapi → the contract cases run from the same schemas
 *           a refusal → problem(req, res, { status, ...said(code, error, message, extra) }) → the old { error, message, ... } beside the Problem fields
 *           a body a library made (a counter claim, the trend, a cost refusal) → relayed(body) keeps its code and words; a thrown error → failed(e, req) | refusalOf(e, req)
 * CARD      counter/till-routes
 * This file shapes NO answer: the snapshot, the bills, the rewards and every list are built in routes/till.js and the libraries it calls, as before.
 *
 * ⚠️ The till is OFFLINE-FIRST and its pages (tools/tally-connector/till.html, till.js and their vendored copies) read these answers: every key a refusal answered before is kept
 *    (docs/contracts/api-legacy.json, recorded from the code before the sweep) and the Problem fields ride beside them. A status never changes.
 * ⚠️ POST /api/chits/send answers 409 in THREE shapes under TWO codes; switch on `code` first, then on the key the answer carries. MONEY_UNBALANCED (CTR-211): `step` (+ unexplained_minor) = the bill's own steps did not add up,
 *    the owner MAY let it through with money_override { by, why }; `pair` (total | taxable | round_off, + bridge_minor, carried_minor) = the same figure was written two ways and they differ,
 *    a fault, NEVER overridable (a typed reason still gets 409), one service ticket already raised: the till shows `words`, offers no override, and lets the cashier make the bill again.
 *    `pair` is ALSO set when a figure is missing (the bill carries a bridge but lacks a step or its e-invoice figure): the answer then adds `missing: 'step' | 'figure'`. A till treats it like any pair refusal: show `words`, make the bill again, no override.
 *    The third shape is its own code, BRIDGE_MISSING { build, words } (CTR-246): the invoice carries no _cb.bridge although the bill's own `till.build` (written at finish, YYYY-MM-DD.tag) names a build that always sends one. A fault, NEVER overridable, one ticket raised; show `words`, red row, make the bill again. A bill with no `till.build` (an old build) is passed and counted, never refused.
 * ⚠️ The input schemas say what the handlers ALREADY take: names, nothing required, nothing narrowed. A handler answers a missing or odd value in its own sentence (item_id required ...),
 *    and those sentences are frozen. The one thing a schema refuses is a body that is not an object or a query value given twice: answered 400 in the old { error: 'validation', message } shape.
 */
'use strict';
const { problem, internalSpec, faultSpec, problemResponse } = require('./problem');
const bounds = require('./bounds');
const { SAFE_SENTENCE } = require('./respond');
const { schemaValidate } = require('../middleware/validate');
const { contractOf, object, array, text } = require('./contract-kit');

/** the old body of a refusal, as the spec parts problem() takes: { code, detail, legacy }. `message` is left out where the route never sent one; `extra` keys ride beside them. */
function said(code, error, message, extra) {
  const legacy = Object.assign({ error }, message === undefined ? {} : { message }, extra || {});
  return { code, detail: message === undefined ? error : message, legacy };
}
/** the counter's own 400: { error: 'validation', message } */
const badRequest = (message) => said('TILL_BAD_REQUEST', 'validation', message);
/** the bare 404 (or one with words) */
const notFound = (message) => said('NOT_FOUND', 'Not found', message);
/** a key that does not hold a counter is refused by the quick-keys routes in these words */
const noCounter = () => said('TILL_NO_COUNTER', 'Forbidden', 'This key is not holding a counter.');
/** the counter's own 400, answered: problem(req, res, { status: 400, ...badRequest(message) }) — the one shape 25 refusals of routes/till.js used to spell out */
const refuseBad = (req, res, message) => problem(req, res, { status: 400, ...badRequest(message) });
/** UX-226 A5: the Bookkeeper seat keeps the books and does not ring sales; the till's door says so in these words */
const notTillSeat = () => said('TILL_NOT_FOR_SEAT', 'Forbidden', 'This seat keeps the books and does not ring sales. Ask the owner to add you as counter staff to use the till.');
/** the quick-keys routes' 403 when the key holds no counter, answered */
const refuseNoCounter = (req, res) => problem(req, res, { status: 403, ...noCounter() });
/** UX-226 A5: the till's door — the Bookkeeper seat keeps the books and is refused here (no counter is minted for it); a shop screen and every other seat pass */
const refuseNotTillSeat = (req, res) => problem(req, res, { status: 403, ...notTillSeat() });
const sellsOnly = (req, res, next) => (require('./seat-abilities').maySell(req) ? next() : refuseNotTillSeat(req, res));
/** a fault of ours: the screen's old words, nothing of the cause (the real error is logged with the request id); a database connection lost under the request is 503 DB_CONNECTION_LOST (PLT-86c) */
/** CTR-169: a refusal a library wrote on purpose (an Error with status 400, a sentence, and no database code: itemstatus.stamp's "until" that is no day) is the counter's own 400 in its own words, not a 500 */
const writtenRefusal = (e) => !!e && e.status === 400 && !e.code && typeof e.message === 'string' && e.message !== '';
const failed = (e, req) => (writtenRefusal(e) ? { status: 400, ...badRequest(e.message) } : faultSpec(req, e, { error: 'Failed', message: SAFE_SENTENCE }));
/**
 * relayed(body) — the spec of a refusal body a library made ({ error, code?, message? }): its own code (else TILL_REFUSED) and its own words, the whole body kept as it was.
 * Used for the counter claim (routes/counters.js claim), the trend (lib/till-summary trend) and the cost refusal (lib/cost writeRefusal).
 */
function relayed(body) {
  const given = body || {};
  return { code: given.code || 'TILL_REFUSED', detail: given.message || given.error || 'Refused.', legacy: given };
}
/** what a thrown error of the enrol route says: a library refusal of 400 keeps its own words, anything else is a 500 that says nothing of its cause */
function refusalOf(e, req) {
  if (e && e.status === 400) return { status: 400, code: 'TILL_BAD_REQUEST', detail: String(e.message), legacy: { error: 'Failed', message: String(e.message) } };
  return failed(e, req);
}
/** the sentence the catalogue start gives when the shop's categories could not be set up (the cause is logged, not sent) */
const CATEGORIES_WORDS = 'Your categories could not be set up, so nothing was added.';
const categoriesFailed = (e, req) => internalSpec(req, e, { error: 'Failed', message: CATEGORIES_WORDS }, 'CATEGORIES_NOT_SET_UP');

/** a body or a query value the schema refuses is answered 400 in the old validation shape, naming the first thing at fault */
const schemaOptions = { status: 400, code: 'TILL_BAD_REQUEST', legacy: (failures) => ({ error: 'validation', message: failures[0].detail }) };

/* ── the shapes ─────────────────────────────────────────────────────────────────────────────────────────── */
const OK = object(['ok']);
const SNAPSHOT = object([], {
  at: text, version: text, entity_id: text, more: { type: 'boolean' }, delta: { type: 'boolean' }, since: text, shop: object(), items: array(), removed: array(), offers: array(), slabs: array(),
  categories: array(), category_master: array(), row_shape: { type: 'integer' }, face: object(), customers: array(), suppliers: array(), staff: array(), reward: {}, policy: object(), lot_fields: {}, till: object()
});
/* CTR-174: every shop field is text (or empty): a number was coerced to text and overwrote the shop's identity with "-1" / "1e+21" */
const SHOP_TEXT = bounds.orNull(bounds.text({ max: 300, lines: true }));
const SHOP_FIELDS = Object.fromEntries(['trade_name', 'legal_name', 'address', 'city', 'state', 'pincode', 'phone', 'email', 'gstin', 'currency', 'reg_type'].map((key) => [key, SHOP_TEXT]));
/**
 * CTR-212 S1 · the keys of ONE item in POST /recheck's answer, CLOSED (cb-counter owns the list; the counter's recheckRefresh / recheckLineChange read exactly these): who it is (item_id · name · unit),
 * whether it was found and checked (found · checked · why · active · stamp · changed_at), and the commercial facts a bill is priced from (price · mrp · hsn · tax_slab · tax_slab_name · gst_rate · cess_rate ·
 * categories · tax_kind · category · status · offers_excluded). Not the shelf's search words, picture, modifiers or tiers: a recheck refreshes what a BILL needs. routes/till.js picks from this one list.
 */
const RECHECK_ITEM_KEYS = ['item_id', 'found', 'checked', 'why', 'active', 'stamp', 'changed_at', 'name', 'unit', 'price', 'mrp', 'hsn', 'tax_slab', 'tax_slab_name', 'gst_rate', 'cess_rate', 'categories', 'tax_kind', 'category', 'status', 'offers_excluded'];
const RECHECK_ITEM = object(['item_id', 'found', 'checked'], Object.fromEntries(RECHECK_ITEM_KEYS.map((key) => [key, {}])), true);
/* F5 A1 · the rate door's 200, CLOSED (S34): a new route, so its answer lists every key and refuses any other; `rate` is null when the slab names none */
/* GET /tasks, both forms. With ?id= (one order, billed or not) it adds state and bills, and each task line says delivered · billed · unbilled · billed_over · billed_other. `closed` comes only
   beside state closed (ORD-107) and is optional; so is a line's `to_bill`, how many may be billed now */
const QUANTITY = { type: 'number' };
const TASK_LINE = object([], { delivered: QUANTITY, billed: QUANTITY, unbilled: QUANTITY, billed_over: QUANTITY, to_bill: QUANTITY, billed_other: array(object(['quantity', 'unit'], { quantity: QUANTITY, unit: text }, true)) });
const CLOSED = object(['why', 'side', 'by_name', 'at'], { why: { type: 'string', enum: ['cancelled', 'rejected'] }, side: { type: ['string', 'null'], enum: ['buyer', 'seller', null] }, by_name: { type: ['string', 'null'] }, at: { type: ['string', 'null'] } }, true);
const TASKS_ANSWER = object(['kind', 'count', 'tasks'], {
  tasks: array(object([], { lines: array(TASK_LINE), closed: CLOSED })), /* kind=to_bill says `closed` on each task */
  state: { type: 'string', enum: ['open', 'nothing_left', 'closed', 'not_found'] },
  bills: array(object(['chit_id', 'no', 'credited'], { chit_id: text, no: { type: ['string', 'null'] }, credited: { type: 'boolean' } }, true)),
  closed: CLOSED
});

const RATE_SET = Object.assign(
  object(['ok', 'item_id', 'slab_id', 'rate', 'changed', 'words'], { ok: { type: 'boolean' }, item_id: text, slab_id: { type: ['string', 'null'] }, kind: text, rate: { type: ['number', 'null'] }, changed: { type: 'boolean' }, words: text }),
  { additionalProperties: false }
);
/** CTR-213: the block a lease answers, and the refusals the lease library relays (status and words are its own: lib/invoice-lease; not literals in the handler, so declared here and checked by the test) */
const LEASE_BLOCK_KEYS = { lease_id: text, till_id: text, first_no: { type: 'integer' }, last_no: { type: 'integer' }, size: { type: 'integer' }, expires_at: text, reused: { type: 'boolean' } };
/** the three 200s, CLOSED (S34): every key listed, any other refused; the report's lists are typed one level down only where a counter reads them */
const LEASE_BLOCK = object(['ok'].concat(Object.keys(LEASE_BLOCK_KEYS)), Object.assign({ ok: { type: 'boolean' } }, LEASE_BLOCK_KEYS), true);
const LEASE_REPORT = object(['leases', 'outside', 'total', 'page', 'limit'], { leases: { type: 'array' }, outside: { type: 'object' }, total: { type: 'integer' }, page: { type: 'integer' }, limit: { type: 'integer' } }, true);
const LEASE_CLOSED = object(['ok', 'lease_id', 'closed', 'unused'], { ok: { type: 'boolean' }, lease_id: text, closed: { type: 'boolean' }, unused: { type: 'array' } }, true);
/** what POST /invoice-lease may relay from the library (status and words are its own) */
const LEASE_ASK_REFUSALS = [
  { status: 400, code: 'LEASE_WANT_INVALID', detail: 'the number of invoice numbers asked for is not a whole number from 1 to 200' },
  { status: 404, code: 'LEASE_TILL_UNKNOWN', detail: "that counter is not one of the shop's counters" },
  { status: 409, code: 'LEASE_NOT_FOR_COUNTRY', detail: "this shop's invoice numbers are not issued by blocks" },
  { status: 503, code: 'LEASE_COUNTER_BUSY', detail: 'the invoice numbers are busy for a moment; nothing was taken' }
];
/** what POST /invoice-lease/close may relay */
const LEASE_CLOSE_REFUSALS = [
  { status: 400, code: 'LEASE_REASON_INVALID', detail: 'a reason must be void, unused or retired' },
  { status: 404, code: 'LEASE_NOT_FOUND', detail: "that block is not one of the shop's" },
  { status: 409, code: 'LEASE_NUMBER_NOT_IN_LEASE', detail: 'a number named as unused is not in the block' },
  { status: 409, code: 'LEASE_NUMBER_WAS_USED', detail: 'a number on an invoice cannot be called unused' }
];
/** the statuses a counter claim may relay (routes/counters.js claim): not literals in the handler, so declared here and checked by the test */
const CLAIM_REFUSALS = [
  { status: 404, code: 'NOT_FOUND', detail: 'there is no such counter in this shop' },
  { status: 409, code: 'COUNTER_HELD', detail: 'the counter is open on another PC (takeover asks first)' }
];

/* ── S33-T · THE QUEUED DOORS' KEYS, TYPED (tolerant by design: Athi 11 Nov 2026) ──────────────────────────────────────────────────────
 * flags · stock · stock/bulk · reward · reward/claim · quick-keys/hide · quick-keys/unhide can wait in the counter's offline queue, so a body written by an OLDER counter
 * (or the desktop agent, tools/tally-connector/till.js) may reach a newer server. These rows therefore (1) IGNORE a key they do not know and (2) refuse only a value of
 * the wrong KIND. Each key holds the kind EVERY counter version has sent (git history of tools/tally-connector/till.html and till.js, 11 Nov): text for ids and words, true/false for
 * flags, a number for points, an object for a holder, a list for ids, and null for "none" (the counter sends by: null · shift_id: null). The generated wrong-kind case
 * (tools/api-contract-tests.cjs) takes a union's FIRST kind, so a key never lists both text and number. */
/* a null id stays the handler's own "item_id required" (frozen sentence), so null is a kind the schema lets through */
const ID_LIKE = { type: ['string', 'null'] };
const TEXT_OR_NULL = { type: ['string', 'null'] };
/** POST /rate as the document says it: the product, and the shop's slab OR a 0% reason (the check that runs stays the looser one in the row) */
const RATE_BODY_SAID = { type: 'object', additionalProperties: false, properties: { item_id: ID_LIKE, slab_id: ID_LIKE, kind: TEXT_OR_NULL }, required: ['item_id'], anyOf: [{ required: ['slab_id'] }, { required: ['kind'] }] };
const FLAG_LIKE = { type: ['boolean', 'null'] };
const NUMBER_LIKE = { type: ['number', 'null'] };
const OBJECT_OR_NULL = { type: ['object', 'null'] };
const LIST_OR_NULL = { type: ['array', 'null'] };

const ROUTES = {
  'GET /snapshot': { summary: "Everything a counter needs to bill offline, in one call (a shop screen is sent the allow-listed view)", keyed: true, query: ['since', 'till', 'issued', 'eng'], inline: [403], out: SNAPSHOT },
  'GET /bills': { summary: "This shop's earlier counter bills, newest first, with their lines (optionally one counter's, one person's or one bill by its chit id)", keyed: true, query: ['days', 'limit', 'by', 'till', 'chit'], out: object(['days', 'count', 'bills', 'withdrawn']) },
  'GET /catalogue/blueprints': { summary: 'The trades a counter may start a catalogue from, and what the axiom is', keyed: true, gates: ['scope'], out: object(['version', 'axiom', 'blueprints']) },
  'GET /counters': { summary: "The shop's other counters (id and name) and which one this key is", keyed: true, gates: ['scope'], out: object(['counters', 'me']) },
  'GET /engine/:name': { summary: 'One engine file the counter keeps a copy of (JavaScript, never cached)', keyed: true, media: 'application/javascript', noKeys: true },
  'GET /match': { summary: 'The three-way match: each purchase order beside what was received and what was invoiced', keyed: true, query: ['days', 'page', 'limit'], out: object(['days', 'count', 'orders']) },
  'GET /quick-keys/groups': { summary: "The quick-key groups a counter can choose from", keyed: true, gates: ['scope'], out: object(['groups']) },
  'GET /quick-keys/hidden': { summary: "The products this counter has marked sold out (none for a login that holds no counter)", keyed: true, gates: ['scope'], out: object(['hidden']) },
  'GET /quick-keys/screen-config': { summary: "This counter's quick-key screen style", keyed: true, gates: ['scope'] },
  'GET /quick-keys/state': { summary: "The quick-key groups this counter has active on one business day", keyed: true, gates: ['scope'], query: ['business_date'], inline: [400, 403] },
  'GET /reward': { summary: 'What one customer holds in points, and what it is worth (the holder is a phone number or an identity)', keyed: true, gates: ['scope'], query: ['scheme', 'value'], inline: [400], out: object(['ok', 'holder', 'points', 'entries']) },
  'GET /screens': { summary: 'The shop screens (TVs) this shop has paired, with when each last showed the sign', keyed: true, gates: ['scope'], out: object(['screens', 'count', 'limit', 'keys_used']) },
  'GET /stock': { summary: 'Quantity on hand and average cost per product (cost only for a login that may see costs; ?detail=1 adds names and batches)', keyed: true, gates: ['scope'], query: ['detail'], out: object(['balances']) },
  'GET /summary': { summary: "The shop's day, week or month rollup across every counter (?compare=1 gives the Reports trend instead)", keyed: true, query: ['compare', 'period', 'n', 'limit'], inline: [400, 422], out: object([], { period: text, rows: array(), counters: array() }) },
  'GET /tasks': { summary: 'What is still owed: orders to receive or to despatch, with what has already moved; kind=to_bill: cancelled sale orders that still have something to bill, last 120 days', keyed: true, query: ['kind', 'limit', 'id'], out: TASKS_ANSWER },
  'GET /verify': { summary: 'A cheap second opinion on the counter\'s copy: how many sellable products, and a spread sample of real rows', keyed: true, gates: ['scope'], out: object(['total', 'at', 'shop', 'sample']) },
  'GET /worth-an-offer': { summary: 'Products worth an offer today: expiring soon or not moving, each with its reason', keyed: true, gates: ['scope'], query: ['days', 'quiet'], out: object(['ok', 'items', 'basis']) },
  'POST /alias': { summary: 'Remember what a supplier calls a product (and the pack conversion)', keyed: true, body: ['item_id', 'by', 'text', 'unit', 'factor'], rules: { additionalProperties: false }, inline: [400, 404], out: object(['ok', 'aliases']) },
  'POST /catalogue': { summary: "Start a shop's catalogue from a trade's starter list or from rows a person approved", keyed: true, gates: ['scope'], body: { blueprint: { type: ['string', 'null'], maxLength: 200 }, products: { type: ['array', 'null'] }, replace: { type: ['boolean', 'null'] } }, rules: { additionalProperties: false }, inline: [400, 409, 422], out: object(['ok', 'added', 'refused', 'message']) },
  'POST /close': { summary: 'A counter finishes: its key is closed (never deleted) and a named counter is let go', keyed: true, gates: ['scope'], body: ['last_no', 'bills', 'next', 'period'], rules: { additionalProperties: false }, inline: [400, 404], out: object(['ok', 'closed_at']) },
  'POST /diagnostic': { summary: "A counter reports its own state (counts and reasons, never a customer's details)", keyed: true, gates: ['scope'], body: ['code', 'verdict', 'till_id', 'online', 'storage', 'queued', 'foreign', 'bills', 'last_why', 'waiting'], rules: { additionalProperties: false }, inline: [400, 404], out: object(['ok', 'code', 'at']) },
  'POST /enrol': { summary: 'Trade a signed-in owner session, once, for a counter key (claims the counter)', keyed: true, gates: ['owner'], body: ['name', 'counter', 'takeover'], rules: { additionalProperties: false }, inline: [400, 403], relayed: CLAIM_REFUSALS, out: object(['key', 'counter', 'took_over', 'shop']) },
  'POST /flags': { summary: 'Put a product on the shop screen, or take it in or out of one offer', keyed: true, gates: ['scope'], body: { item_id: ID_LIKE, screen: FLAG_LIKE, offer_id: TEXT_OR_NULL, excluded: FLAG_LIKE }, inline: [400, 404], out: object(['ok', 'item_id']) },
  'POST /listen': { summary: 'Words from a short recording (audio is never stored); a failure is ok:false in words, never an error status', keyed: true, body: { audio: { type: ['string', 'null'] }, mime: { type: ['string', 'null'], maxLength: 200 }, format: { type: ['string', 'null'], maxLength: 200 }, lang: { type: ['string', 'null'], maxLength: 200 }, hint: { type: ['string', 'null'], maxLength: 200 } }, rules: { additionalProperties: false }, out: object(['ok']) },
  'POST /offer-item': { summary: 'Move one product in or out of one live offer (appends an offer version)', keyed: true, gates: ['scope'], body: { offer_id: ID_LIKE, item_id: ID_LIKE, on: FLAG_LIKE, by: TEXT_OR_NULL }, rules: { additionalProperties: false }, inline: [400, 404, 409], out: object(['ok', 'offer_id', 'item_id', 'on']) },
  'POST /pair': { summary: 'The shop (or a counter) asks for a six-character code to pair one screen', keyed: true, body: [], rules: { additionalProperties: false }, inline: [403], out: object(['code', 'expires_at', 'minutes']) },
  'POST /pair/claim': { summary: 'A screen swaps its code, once, for a screen key (no sign-in: the screen has none yet)', public: true, body: ['code'], rules: { additionalProperties: false }, inline: [404, 429], out: object(['key', 'shop']) },
  'POST /price': { summary: 'Change one product\'s price from the counter (the old price is kept)', keyed: true, gates: ['scope'], body: ['item_id', 'price', 'by'], rules: { additionalProperties: false }, inline: [400, 403, 404, 422], out: object(['ok', 'item_id', 'now', 'currency']) },
  'POST /quick-keys/hide': { summary: 'Mark a product sold out on this counter (and on others when asked); saying it twice is no change', keyed: true, gates: ['scope'], body: { product_id: ID_LIKE, shift_id: TEXT_OR_NULL, by: TEXT_OR_NULL, also_counters: LIST_OR_NULL }, inline: [400, 403], out: object(['hidden']) },
  /* CTR-212 S1 — a NEW door, so its body is STRICT (S33): the ids are required, nothing else accepted; it only reads */
  'POST /recheck': { summary: "Read these products' CURRENT rows (price, rate, status, whether still there) before a bill is finished; a product deleted since is answered found:false", keyed: true, gates: ['scope'], body: ['item_ids'], required: ['item_ids'], rules: { additionalProperties: false }, inline: [400, 503], out: object(['at', 'items', 'slabs', 'categories', 'face'], { at: text, items: array(RECHECK_ITEM), slabs: array(), categories: array(), face: object() }, true) },
  /* F5 A1 — a NEW door, so its body is STRICT (S33): both ids required, nothing else accepted; no old caller to keep */
  'POST /invoice-lease': { summary: 'Ask the server for a block of invoice numbers to print from (CTR-213): the counter keeps the block it holds until 20 percent is left, then asks again; only a shop whose invoices are numbered by the server is given one', keyed: true, gates: ['scope'], body: ['till_id', 'want', 'remaining'], required: ['till_id'], rules: { additionalProperties: false }, inline: [400, 403, 409], relayed: LEASE_ASK_REFUSALS, out: LEASE_BLOCK },
  'GET /invoice-lease/report': { summary: 'The day close of the invoice number blocks (CTR-213): for each block the numbers recorded, unused (with the reason), the gaps and the numbers still ahead, and every counter number that lies outside every block', keyed: true, gates: ['scope'], query: ['till_id', 'limit', 'page'], queryBounds: { limit: Object.assign({}, bounds.limit(), { 'x-words': 'limit must be a whole number from 1.' }) } /* the released sentence of this route stays */, inline: [409], out: LEASE_REPORT },
  'POST /invoice-lease/close': { summary: 'Say why some numbers of a block were not printed (void, unused, retired) and close the block; a number on an invoice can never be called unused', keyed: true, gates: ['scope'], body: ['lease_id', 'unused'], required: ['lease_id'], rules: { additionalProperties: false }, inline: [400, 409], relayed: LEASE_CLOSE_REFUSALS, out: LEASE_CLOSED },
  'POST /rate': { summary: "Set one product's tax rate from the counter, once: an owner or manager picks one of the shop's slabs, or a 0% reason of the country's pack (sent as kind in place of the slab) (a till key or a cashier is told to ask the owner); saying it twice changes nothing", body: ['item_id', 'slab_id', 'kind'], required: ['item_id', 'slab_id'], rules: { additionalProperties: false }, inline: [400, 403, 404, 409], out: RATE_SET, published: { body: RATE_BODY_SAID, bodyRequired: true } },
  'POST /quick-keys/screen-config': { summary: "Set this counter's quick-key screen style", keyed: true, gates: ['scope'], rules: { additionalProperties: false }, body: { config: { type: 'object' } }, inline: [403] },
  'POST /quick-keys/state': { summary: 'Set the quick-key groups this counter has active on one business day', keyed: true, gates: ['scope'], rules: { additionalProperties: false }, body: ['business_date', 'shift_id', 'active_group_ids'], inline: [400, 403] },
  'POST /quick-keys/unhide': { summary: 'Put a sold-out product back on this counter (and on others when asked)', keyed: true, gates: ['scope'], body: { product_id: ID_LIKE, also_counters: LIST_OR_NULL }, inline: [400, 403] },
  'POST /reconcile': { summary: 'Did the chit the counter was given record its bill? (read-only: ok, absorbed, missing or unknown for each)', keyed: true, gates: ['scope'], body: { bills: { type: ['array', 'null'] } }, rules: { additionalProperties: false }, out: object(['checked', 'bills']) },
  'POST /reward': { summary: 'Award and encash points on one bill (the server reads its own copy of the bill; a replay writes nothing)', keyed: true, gates: ['scope'], body: { ref: ID_LIKE, holder: OBJECT_OR_NULL, customer: OBJECT_OR_NULL, spend: NUMBER_LIKE, at: TEXT_OR_NULL, net: NUMBER_LIKE, gross: NUMBER_LIKE, count: NUMBER_LIKE, lines: LIST_OR_NULL }, inline: [400, 409], out: object(['ok']) },
  'POST /reward/claim': { summary: 'Move a walk-in\'s phone-held points onto an account (all or nothing)', keyed: true, gates: ['scope'], body: { from: OBJECT_OR_NULL, to: OBJECT_OR_NULL, ref: TEXT_OR_NULL }, inline: [400, 409], out: object(['ok', 'moved', 'from', 'to']) },
  'POST /screens/rename': { summary: 'Give a paired shop screen its own name (screen keys only)', keyed: true, gates: ['scope'], body: ['jti', 'name'], rules: { additionalProperties: false }, inline: [400, 403, 404], out: object(['ok', 'jti', 'name']) },
  'POST /screens/revoke': { summary: 'Switch off a paired shop screen (screen keys only)', keyed: true, gates: ['scope'], body: ['jti'], rules: { additionalProperties: false }, inline: [400, 403, 404], out: object(['ok', 'jti', 'message']) },
  'POST /shop': { summary: "The counter fills in the shop's header and tax number (never its currency or registration type)", keyed: true, gates: ['scope'], body: SHOP_FIELDS, rules: { additionalProperties: false }, inline: [400, 422], out: object(['ok', 'changed', 'refused', 'shop']) },
  'POST /state': { summary: 'The counter says it is on a break or billing (best effort)', keyed: true, gates: ['scope'], body: { state: TEXT_OR_NULL, since: { type: ['null', 'string', 'number', 'boolean'] }, by: TEXT_OR_NULL }, rules: { additionalProperties: false }, out: object(['ok', 'recorded']) },
  'POST /stock': { summary: 'Mark one product available or unavailable from the counter', keyed: true, gates: ['scope'], body: { item_id: ID_LIKE, status: TEXT_OR_NULL, until: TEXT_OR_NULL, note: TEXT_OR_NULL, by: TEXT_OR_NULL }, inline: [400, 404], out: object(['ok', 'item_id', 'status']) },
  'POST /stock/bulk': { summary: 'Mark up to 500 products available or unavailable in one change (says how many actually moved)', keyed: true, gates: ['scope'], body: { item_ids: LIST_OR_NULL, status: TEXT_OR_NULL, note: TEXT_OR_NULL, by: TEXT_OR_NULL }, inline: [400], out: object(['ok', 'moved', 'asked', 'status', 'message']) }
};
/** every row that takes input is refused at 400 by its schema (the old status), not the standard 422 */
Object.keys(ROUTES).forEach((route) => {
  ROUTES[route].invalid = 400;
});
/** PLT-86c: failed() answers a database connection lost under the request as 503 DB_CONNECTION_LOST, so every counter row DOCUMENTS it (row.published: in the OpenAPI document, not a status the handler
 *  writes as a literal, so the register does not count it as the route's own; tests/api-problem-till.test.cjs plays it in the world db-lost) */
const LOST_503 = problemResponse('The connection to the database was lost while this was being done; nothing was saved (DB_CONNECTION_LOST)');
Object.keys(ROUTES).forEach((route) => {
  if ((ROUTES[route].inline || []).includes(503)) return; /* CTR-212: a route that answers its own 503 (TILL_RECHECK_UNAVAILABLE) declares it inline; the lost-connection 503 is the same status, so it is not published twice */
  const published = ROUTES[route].published || {};
  ROUTES[route].published = Object.assign({}, published, { responses: Object.assign({ 503: LOST_503 }, published.responses || {}) });
});

const GATE_STATUS = { scope: 403, owner: 403 };
const contract = contractOf({ mount: '/api/till', routes: ROUTES, gateStatus: GATE_STATUS });
/** the schema check of one route (its own operation above), as a list to spread after the gates: a route that takes no input has none */
function checked(route) {
  const operation = contract.operationFor(route);
  return operation.parameters || operation.requestBody ? [schemaValidate(operation, schemaOptions)] : [];
}
/* the refusals a library relays (not a status literal of the handler): declared as an extension of the operation, and allowed to the test */
Object.keys(ROUTES).forEach((route) => {
  if (ROUTES[route].relayed) contract.OPERATIONS['POST /api/till' + route.split(' ')[1]]['x-relayed-refusals'] = ROUTES[route].relayed;
});
const allowedStatuses = () => (key) => contract.allowedStatuses()(key).concat(((contract.OPERATIONS[key] || {})['x-relayed-refusals'] || []).map((item) => item.status), contract.OPERATIONS[key] ? [503] : []);

module.exports = { RECHECK_ITEM_KEYS, said, badRequest, notFound, noCounter, refuseBad, refuseNoCounter, refuseNotTillSeat, sellsOnly, failed, relayed, refusalOf, categoriesFailed, schemaOptions, checked, ROUTES, contract: Object.assign({}, contract, { allowedStatuses }), operationFor: contract.operationFor, pathsOf: contract.pathsOf };
