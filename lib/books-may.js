'use strict';
/**
 * lib/books-may.js — WHAT A SEAT MAY DO ON THE FIVE CIRCLE SCREENS, as ONE predicate per action that the route's gate AND the screen's answer both call (REQ-ACTION-GRANT, docs PR #170).
 *
 * OWNER     cb-ux-locale (the rule) with cb-api (the contract); the grant text is cb-people's (lib/seat-abilities.js, a follow-up reads these predicates)
 * OWNS      FIELD-ACTION-MAY: `{ ok, why, show, depends? }` per action (assets, accruals, who can see my books, BAS and month lock, a new bank account: 22 keys) · ownerAct (the owner rule of the books `owner` gate) ·
 *           grantReadAct (who reads the grants list) · MEMBER_WORDS · mayMap · answer (the read GET /api/books/may, closed schema).
 * CALLED BY routes/books.js `owner` (ownerAct) · routes/books-grants.js (MEMBER_WORDS, grantReadAct) · routes/books-may.js · tests/books-may.test.cjs
 * FLOW      a request → seatOf (the acting header only ever REFUSES more: a firm seat that works in a client's books is never the owner) → the action's predicate → { ok, why, show }
 *           ok  may this seat call it now · why  the shopkeeper's sentence, the same one the gate refuses with · show  false only for the read-only auditor's writes and the owner's own acts (nobody else draws them) ·
 *           depends  true where the answer needs the call (cost flag, pay-out, opening, post verdict): ok is then false and the screen greys it with the sentence; none of the 22 depends today.
 * RISK      security
 * CARD      28-platform-and-operations/api-standard
 * ⚠️ The server still runs the gate on every call: this answer decides what a screen OFFERS, never what the server ACCEPTS. A forged header can only grey more, never widen.
 */
const { isOwner, isInHouseAccountant } = require('./owner');
const { SAID } = require('./books-contract');

const MEMBER_WORDS = 'Only the owner can change who reads these books.';
const OWNER_WORDS = SAID.ownerOnly;

/** the books `owner` gate: the owner · an acting adviser READING · the bank page's write under adviser_posts (stamped by the grant front from the live grant row). `method` is explicit so a POST is asked as a POST. */
/** the ONE firm-door input of the owner gate: what the grant front marked from the LIVE grant row (never a header or body): the bank page's write under adviser_posts, or the move-in DRY RUN (preflight, preview; nothing written) */
const firmDoor = (req) => req.acting_bank_write === true || req.acting_movein_dry === true;
const ownerAct = (req, method) => isOwner(req) || (method === 'GET' && !!req.identity && req.identity.acting_preset === 'adviser') || firmDoor(req);
/** the books `ownerOrAccountant` gate: the owner's own accountant, else the owner gate's answer (a firm's proposal is added at the gate itself) */
const ownerOrBookkeeperAct = (req, method) => isInHouseAccountant(req) || ownerAct(req, method);
/** who reads the grants list (ownerOrGrantUser): the owner, or a person who may use a grant (a firm's team member, the shop's accountant seat) */
const grantReadAct = (req) => {
  const front = require('../middleware/books-grant');
  return !req.api_key && (isOwner(req) || ['adviser', 'auditor'].some((role) => front.mayUseGrant(req, role)));
};

const verbOf = (key) => key.slice(0, key.indexOf(' '));
const bookOwned = (key) => ({ words: OWNER_WORDS, test: (seat) => ownerAct(seat, verbOf(key)), show: (seat) => !(seat.identity && seat.identity.acting_preset === 'auditor') });
/* a new bank account: the route's own `owner` gate decides; the button is drawn for the owner alone, so nobody else sees one */
const ownersOnly = (key) => ({ words: OWNER_WORDS, test: (seat) => ownerAct(seat, verbOf(key)), show: (seat) => isOwner(seat) });
/* `real`: the grants routes sit outside the grant front, so the server asks the REAL caller whatever X-Books-For says; the answer does the same (cb-api 7270567405 B) */
const memberOnly = { words: MEMBER_WORDS, test: (seat) => isOwner(seat), show: (seat) => isOwner(seat), real: true };

const ACTIONS = {};
[
  'GET /assets', 'POST /assets', 'POST /assets/:id/dispose', 'POST /assets/:id/method', 'GET /assets/:id/missed-years', 'POST /assets/:id/missed-years', 'POST /depreciation/run', 'GET /depreciation/schedule',
  'GET /recurring', 'POST /recurring', 'PATCH /recurring/:id', 'DELETE /recurring/:id', 'POST /recurring/:id/post', 'POST /recurring/:id/skip', 'POST /accruals', 'POST /accruals/:ref/reverse',
  'POST /gst/close', 'POST /gst/pay', 'POST /periods/:fy/:p/:act'
].forEach((key) => { ACTIONS[key] = bookOwned(key); });
ACTIONS['POST /accounts'] = ownersOnly('POST /accounts');
/* Bank settings: in the bank screen's answer only while CB_BANK_SETTINGS is on, which is how the page learns it is on; off, the 22 keys stand as they were */
const bankSettings = process.env.CB_BANK_SETTINGS === 'on';
if (bankSettings) ACTIONS['POST /bank-accounts'] = ownersOnly('POST /bank-accounts');
['POST /api/books-grants', 'PATCH /api/books-grants/:id', 'POST /api/books-grants/:id/revoke', 'GET /api/books-grants/log'].forEach((key) => { ACTIONS[key] = memberOnly; });
ACTIONS['GET /api/books-grants'] = { words: MEMBER_WORDS, test: grantReadAct, show: () => true, real: true };

/** the five screens and the actions each draws (the scope of GET /api/books/may?screen=) */
const SCREENS = {
  assets: ['GET /assets', 'POST /assets', 'POST /assets/:id/dispose', 'POST /assets/:id/method', 'GET /assets/:id/missed-years', 'POST /assets/:id/missed-years', 'POST /depreciation/run', 'GET /depreciation/schedule'],
  accruals: ['GET /recurring', 'POST /recurring', 'PATCH /recurring/:id', 'DELETE /recurring/:id', 'POST /recurring/:id/post', 'POST /recurring/:id/skip', 'POST /accruals', 'POST /accruals/:ref/reverse'],
  access: ['GET /api/books-grants', 'POST /api/books-grants', 'PATCH /api/books-grants/:id', 'POST /api/books-grants/:id/revoke', 'GET /api/books-grants/log'],
  bas: ['POST /gst/close', 'POST /gst/pay', 'POST /periods/:fy/:p/:act'],
  bank: bankSettings ? ['POST /accounts', 'POST /bank-accounts'] : ['POST /accounts']
};

/** the seat that is ASKING: a request that names a client's books (X-Books-For) is a firm seat working there, never the owner; the header only refuses more, the grant front still decides every real call */
function seatOf(req) {
  const headers = req.headers || {};
  if (!headers['x-books-for']) return req;
  const preset = String(headers['x-books-role'] || '').toLowerCase() === 'adviser' ? 'adviser' : 'auditor';
  return { api_key: null, identity: { identity_type: 'actor', parent_entity_id: 'client', acting_preset: preset, acting_for_grant: 'asked' } };
}

/** one action for this request: { ok, why, show, depends? } (why is null when ok) */
function mayOf(key, req) {
  const action = ACTIONS[key];
  if (!action) throw new Error('books-may: no such action ' + key);
  const seat = action.real ? req : seatOf(req);
  const ok = action.test(seat) === true;
  return { ok, why: ok ? null : action.words, show: ok ? true : action.show(seat) };
}
/** the map of the named actions for this request: every seat gets every key */
function mayMap(req, keys) {
  const map = {};
  (keys || Object.keys(ACTIONS)).forEach((key) => { map[key] = mayOf(key, req); });
  return map;
}

const refuse = (detail) => ({ status: 422, body: { code: 'INVALID_INPUT', detail } });
const hasKey = (table, name) => Object.prototype.hasOwnProperty.call(table, name);
/** the actions a query names: { keys } or { refusal } (a screen, or a comma list of known actions; nothing else) */
function scopeOf(query) {
  if (query.screen !== undefined) {
    if (typeof query.screen !== 'string' || !hasKey(SCREENS, query.screen)) return { refusal: refuse('Unknown screen. Use one of: ' + Object.keys(SCREENS).join(', ') + '.') };
    return { keys: SCREENS[query.screen] };
  }
  const named = typeof query.keys === 'string' ? query.keys.split(',').map((name) => name.trim()) : [];
  const unknown = named.find((name) => !hasKey(ACTIONS, name));
  if (!named.length || unknown !== undefined) return { refusal: refuse('Unknown key' + (unknown ? ': ' + unknown : '') + '.') };
  return { keys: named };
}
/** GET /api/books/may?screen=assets|accruals|access|bas|bank  or  ?keys=a,b — the closed schema: one scope, known values only, no other query key (strict_input) */
function answer(query, req) {
  const asked = query || {};
  const extra = Object.keys(asked).filter((name) => name !== 'screen' && name !== 'keys');
  if (extra.length) return refuse('Unknown query key: ' + extra[0] + '. Ask with screen or keys.');
  if ((asked.screen === undefined) === (asked.keys === undefined)) return refuse('Ask with one of screen (' + Object.keys(SCREENS).join(', ') + ') or keys.');
  const scope = scopeOf(asked);
  return scope.refusal || { status: 200, body: { may: mayMap(req, scope.keys) } };
}

module.exports = { ACTIONS, SCREENS, MEMBER_WORDS, OWNER_WORDS, ownerAct, ownerOrBookkeeperAct, firmDoor, grantReadAct, mayOf, mayMap, answer };
