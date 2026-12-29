'use strict';
/**
 * lib/owner.js — IS THIS REQUEST THE BUSINESS'S OWNER? Not a key (a till or connector key lives on a shop PC), not a
 * co-assist (an actor has a parent entity). One test, read by every owner-only switch: the ledger's (routes/books.js)
 * and the folder inventory's (routes/folders.js).
 *
 * T3-SETTINGS (2026-10-14): the same test as ONE gate and ONE may/why. routes/counters.js had it inline on /assign only, so
 * every other counters write was open to a co-assist. `gate(message)` is the middleware; `may(req, message)` is what a screen
 * greys an action with ({ ok, code, why }) — the same sentence the gate refuses with, so the two cannot drift apart.
 
 * OWNS      the one owner test: isOwner(req), gate(message), may(req, message); mayReadBooks(req, part), the one test of who reads the books (handed on by lib/books-readers).
 * FLOW      request → isOwner → gate refuses with the may/why sentence (the refusal now answers through lib/problem.js, legacy keys frozen)
 * CARD      28-platform-and-operations/api-standard
 * CALLED BY lib/finance-terms.js, routes/books.js, routes/crm.js, routes/entities.js, routes/folders.js (+6 more)   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 */
const { problem } = require('./problem');
const isOwner = (req) => !req.api_key && !(req.identity && req.identity.parent_entity_id);

const OWNER_ONLY = 'OWNER_ONLY';
const OWNER_ONLY_WORDS = 'Only the owner may do this.';

/** a gate says which role it needs (tools/api-reported.cjs reads the tag: bfla_role_check applies to a route that carries one); the tag changes nothing at run time */
const roleGate = (role, gateFn) => Object.assign(gateFn, { roleGate: role });

/**
 * ownerOnly(why?) — THE ONE owner gate for a route (SEC2). Refuses with 403 in words: { code:'OWNER_ONLY', may:false, why, message }
 * so a screen greys the action WITH the sentence and never parses prose. routes/signin.js, every people write in routes/actors.js
 * and every counters write (T3-SETTINGS, as `gate`) use it; `why` defaults to the general sentence.
 */
const ownerOnly = (why) => roleGate('owner', (req, res, next) => {
  if (isOwner(req)) return next();
  const msg = why || OWNER_ONLY_WORDS;
  /* API-STANDARD S1/S2: the Problem body, with the keys this gate always answered frozen beside it (the screen greys the action from may/why/code) */
  return problem(req, res, { status: 403, code: 'OWNER_ONLY', detail: msg, legacy: { error: 'Forbidden', code: OWNER_ONLY, may: false, why: msg, message: msg } });
});
/** may(req, why?) — the SAME test and sentence as the gate, as a read answer: { ok, code, why } (GET /api/counters may.manage · GET /entities/policy may[flag]) */
const mayAnswer = (req, why) => (isOwner(req) ? { ok: true, code: null, why: null } : { ok: false, code: OWNER_ONLY, why: why || OWNER_ONLY_WORDS });
/* T3-SETTINGS named the gate `gate` — one function, two names (INT6c): a refusal and a grey state come from the same place */
const gate = ownerOnly;

/**
 * ASSIGN-1 (W3): who may assign a piece of work that carries a register level (lib/assign-register may_assign: any | manager | owner).
 * 'manager' = the owner (the partner) or an actor whose OWN row says hat manager: never a key, never a grant-synthetic identity (acting_for_grant), and the hat is
 * read from req.identity as auth loaded it this request, never from the body, a header or the query. Named mayAt because may() above already answers the owner-only grey state.
 */
const MANAGER_ONLY_WORDS = 'Only the partner or a manager can assign clients.';
/** a firm actor whose OWN row says hat manager: never a key, never a grant-synthetic identity (ASSIGN-1: the partner's firm-wide view of clients extends to this hat, decided 2026-11-17 by leader practice) */
const isManager = (req) => { const id = req && req.identity; return !!req && !req.api_key && !!id && id.identity_type === 'actor' && !!id.parent_entity_id && id.hat === 'manager' && !id.acting_for_grant; };
/**
 * isInHouseAccountant(req) — RC-7 (DECISIONS 19 Nov, "in-house accountant"): the owner's OWN staff in the accountant role reads and posts the owner's books, as Xero/MYOB's accountant seat does. The role is the one that already exists for "does the owner's work":
 * a manager (isManager, the actor's OWN row) of the whole business who can edit (lib/access.canEdit): the books are the whole business's. Never a key, never a grant-synthetic identity, never an OUTSIDE seat: SEC-161 stands for those.
 */
const isInHouseAccountant = (req) => isManagerWhoEdits(req) && wholeBusiness(req.identity);
/** the OLDER answer (RC-7), for what is NOT the books: pay details and attendance, and lib/books-readers mayReadPartyMoney. The owner's decision of 27 Dec was about the books and the bank record only */
const isManagerWhoEdits = (req) => isManager(req) && require('./access').canEdit(req.identity);
/**
 * THE ONE answer to "does this person hold the whole business" for the shop's own books: the flag, or a business with no branch under it (one branch is the whole business: the flag defaults to off and said
 * it changed nothing, so it carries no decision there). `no_branch` is read with the person's own row (BRANCH_UNDER_SQL, never the token); absent means not known, so the flag alone decides.
 */
const wholeBusiness = (holder) => !!holder && (holder.whole_entity === true || holder.no_branch === true);
/** SQL: is there a branch under this business (a place under its own on the network tree)? `bridge` is the column that holds the business's bridge id, taken from its own identities row */
const BRANCH_UNDER_SQL = (bridge) => `EXISTS (SELECT 1 FROM cb_entity c JOIN cb_entity k ON k.path <@ c.path AND k.path <> c.path WHERE c.bridge_id = ${bridge})`;
/** a person who would be the accountant but for the reach: their refusal tells the way */
/** noBranch(business, query, boundRead) → true only where the business's own row is SEEN, bound to that business, and no branch is under it; anything unknown is false (row security hides the row from anybody else). A business never placed in a network has no cb_entity row and no branch (lib/network-build-run is the one maker of both). */
async function noBranch(businessId, query, boundRead) {
  if (typeof query !== 'function' || typeof boundRead !== 'function') throw new TypeError('owner.noBranch: pass the query and the bound reader; without them it would answer false for every business');
  if (!businessId) return false;
  try {
    const found = await boundRead(query, businessId, `SELECT NOT ${BRANCH_UNDER_SQL('b.bridge_id')} AS no_branch FROM identities b WHERE b.identity_id = $1::uuid`, [businessId]);
    return !!(found.rows[0] && found.rows[0].no_branch === true);
  } catch (e) {
    require('./logger').warn('owner: whether a branch is under the business could not be read; the flag alone decides', { business: businessId, code: (e && e.code) || '' });
    return false;
  }
}
/** asksNoBranch(row) → only a manager who may edit and has no flag can be let in by "no branch", so only that row is worth the second read */
const asksNoBranch = (row) => !!row && row.whole_entity !== true && row.hat === 'manager' && require('./access').canEdit(Object.assign({}, row, { identity_type: 'actor' }));
const branchOnly = (req) => isManager(req) && !wholeBusiness(req.identity) && require('./access').canEdit(req.identity);
const BRANCH_ONLY_WORDS = 'You work in one branch, and these books are the whole business. The owner can give you this under People.';
const LEVELS = ['any', 'manager', 'owner'];
function mayAt(req, level) {
  if (level === 'any' || !LEVELS.includes(level)) return level === 'any' ? { ok: true, code: null, why: null } : { ok: false, code: 'CHIT_NOT_PERMITTED', why: MANAGER_ONLY_WORDS };
  const id = req && req.identity;
  const owner = isOwner(req);
  const manager = isManager(req);
  const ok = level === 'owner' ? owner : owner || manager;
  return ok ? { ok: true, code: null, why: null } : { ok: false, code: 'CHIT_NOT_PERMITTED', why: MANAGER_ONLY_WORDS };
}
/** the route gate for work that needs the partner or a manager: 403 CHIT_NOT_PERMITTED in the Problem shape, nothing else read first */
const managerGate = () => roleGate('manager', (req, res, next) => {
  const verdict = mayAt(req, 'manager');
  if (verdict.ok) return next();
  return problem(req, res, { status: 403, code: 'CHIT_NOT_PERMITTED', detail: verdict.why });
});

/** SEC-219 · THE ONE "may this person see costs, of those their business may see": the owner always; a person of the business only with their own right. Unknown = no. Asked inside a client's books
 * (middleware/books-grant syntheticOf) and on the firm's client list, so one grant never shows a person what their seat hides. */
const personSeesCosts = (who) => !!who && (!who.parent_entity_id || who.can_see_costs === true);

/** the parts of the books a seat may one day be given one by one (requirement 22); today one answer for all of them */
const PARTS = ['bank', 'owes', 'book', 'bas', 'reports'];

/** a person of the shop: the in-house accountant of the whole business, or the Auditor seat with the whole-business flag itself and cost sight */
function personMayRead(req, holder) {
  if (isInHouseAccountant(req)) return true; /* the one who does the books keeps them in a business with no branch, flag or not (lib/owner wholeBusiness); nobody else gains by that */
  if (holder.whole_entity !== true || holder.can_see_costs !== true) return false;
  const access = require('./access');
  return (access.presetFor(access.levelOf(holder), true, true, false, holder.hat) || {}).key === 'auditor';
}
/**
 * mayReadBooks(req, part) → may this request read that part of the books? THE ONE answer (requirement 21; the owner, 27 Dec: "only owner, accountant and people the owner gave access"),
 * asked by the gates, by the response cut (seat-cut.noMoney) and by the menu (GET /me seat.money). Never a key; then the owner, a live grant; for a person of the shop only with the whole shop
 * AND either the in-house accountant (manager mark, can edit: they post, so they read; the cost stop on single pages stays) or the Auditor seat, which needs sight of costs. A branch or other business login that is not a person reads as before. Fails closed.
 * lib/delegation.seatKindOf answers for GRANTS only and is not asked here.
 */
function mayReadBooks(req, part) {
  if (!PARTS.includes(part)) throw new Error('books-readers: unknown part ' + part);
  if (!req || req.api_key) return false;
  if (isOwner(req) || req.acting_for_grant) return true;
  const holder = req.identity;
  if (!holder) return false;
  return holder.identity_type !== 'actor' || personMayRead(req, holder);
}
module.exports = { mayReadBooks, PARTS, personSeesCosts, isOwner, isManager, isInHouseAccountant, isManagerWhoEdits, wholeBusiness, BRANCH_UNDER_SQL, noBranch, asksNoBranch, branchOnly, BRANCH_ONLY_WORDS, ownerOnly, roleGate, gate, may: mayAnswer, mayAt, managerGate, MANAGER_ONLY_WORDS, OWNER_ONLY, OWNER_ONLY_WORDS };
