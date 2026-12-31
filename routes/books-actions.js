// OWNS      /api/books-actions: MAKER-CHECKER for an adviser firm acting in a store's books (ACC-176b) — the firm's team PREPARES, a colleague REVIEWS, the OWNER ACCEPTS and the existing writers post; the queue; every step stamped with the person, the firm, the role.
// CALLED BY server.js (mounted at /api/books-actions), the adviser's and the owner's action queues (cb-network, cb-reports).
// FLOW      the grant front (middleware/books-grant: X-Books-For + X-Books-Role: adviser → the live grant, the log row, the synthetic identity of the store) → auth → noKey → the ledger is on → the role gate → the store check (store_id = the grant's store)
//           → schema check (lib/books-actions-contract) → lib/books-action → the answer; a refusal → problem(req, res, refusal in words)
// CARD      04-network/ACC-176B-ADVISER-REQUIREMENT
// ⚠️ The adviser has NO direct write on the books: the doors that run under an adviser grant are the allow-list ADVISER_DOORS of the grant front, and this file's prepare, review and return are the only writes among them (each writes a STEP, never a book row).
// ⚠️ ACCEPT is the owner's own door: the owner signs in as himself (no X-Books-For), so no grant is involved and no firm person can reach it. Under adviser_posts the server accepts for the owner in the preparer's own transaction, stamped delegated.
const express = require('express');
const router = express.Router();
router.use(require('../middleware/books-grant'));
const auth = require('../middleware/auth');
const { withEntity } = require('../db');
const { problem } = require('../lib/problem');
const { declaresStatuses } = require('../lib/contract-kit'); /* a gate that refuses nothing and says which status the store under the handler can answer (a table not yet made: 503) */
const { refusalOf } = require('../lib/books-contract');
const { isOwner } = require('../lib/owner');
const ledger = require('../lib/books');
const countrySetup = require('../lib/country-setup');
const actions = require('../lib/books-action');
const contract = require('../lib/books-actions-contract');
const { forBooksDoor, blindOf } = require('../lib/seat-cut'); /* a person without cost sight reads the queue as they read the day book */
const storeRight = require('../lib/right-store'); /* the ONE stale-page test (also the front of every firm write in middleware/books-grant) */
const approval = require('../lib/books-approval'); /* SHOPBK-B: the shop's own Bookkeeper's held entries, the same queue */
/* S36: the accept POSTS to the ledger, so it is a money write: one Idempotency-Key per attempt, a replay answers the FIRST answer (never a 409 on a post that succeeded) */
const onceOnly = require('../middleware/idempotency').requireKey();

const storeOf = (req) => auth.entityOf(req);
/** a refusal of the action store is a typed answer in words; the books' own refusals go through the ledger's mapper */
function answer(req, res, err) {
  if (err && err.words) return problem(req, res, { status: err.status, code: err.code, detail: err.words, legacy: { error: err.words, message: err.words } });
  return problem(req, res, refusalOf(err, req));
}
/** a key is not a person: nothing here is done by a device key */
function noKey(req, res, next) {
  if (!req.api_key) return next();
  return problem(req, res, { status: 403, code: 'SIGN_IN_FOR_LEDGER', detail: 'Sign in to work on the books.', legacy: { error: 'Sign in to work on the books.', message: 'Sign in to work on the books.' } });
}
/** the ledger must be on and its country setup in order: the books router's own gate (country-setup.gate), so a shop that cannot post for itself cannot accept an adviser action either; the setting is read once for the composer */
async function ledgerOn(req, res, next) {
  try {
    const store = storeOf(req);
    const setting = await withEntity(store, async (handle) => {
      await countrySetup.gate(handle, store);
      return ledger.settingOf(handle, store);
    });
    if (!setting || !setting.enabled) return problem(req, res, { status: 404, code: 'LEDGER_OFF', detail: 'This shop has not switched the ledger on.', legacy: { error: 'This shop has not switched the ledger on.', message: 'This shop has not switched the ledger on.' } });
    req.books = setting;
    return next();
  } catch (err) {
    return answer(req, res, err);
  }
}
const ACTION_AUDITOR_WORDS = "An auditor proposes an adjusting journal. Everything else is the firm's or the owner's.";
const actingAuditor = (req) => !!req.acting_for_grant && req.identity && req.identity.acting_preset === 'auditor';
const actingAdviser = (req) => !!req.acting_for_grant && req.identity && req.identity.acting_preset === 'adviser';
/** the firm's team only (prepare, review): a person acting under a live ADVISER grant, never the owner and never an auditor */
function firmOnly(req, res, next) {
  if (actingAdviser(req)) return next();
  return problem(req, res, { status: 403, code: 'ACTION_FIRM_ONLY', detail: 'Only the adviser firm prepares and reviews. The owner accepts.', legacy: { error: 'Only the adviser firm prepares and reviews. The owner accepts.', message: 'Only the adviser firm prepares and reviews. The owner accepts.' } });
}
/**
 * prepare: the firm's team under a live adviser grant, OR (SHOPBK-B) the shop's own Bookkeeper seat when the owner asked to approve (policy_flags.books_owner_approves, read server-side). The Bookkeeper's own setting being off is a
 * business answer (409, in words), not a seat refusal: nothing is held, the entry is posted at POST /api/books/events as before.
 */
async function firmOrBookkeeper(req, res, next) {
  if (actingAdviser(req)) return next();
  if (actingAuditor(req)) return auditorProposes(req, res, next);
  if (!approval.isBookkeeperSeat(req)) return firmOnly(req, res, next);
  try {
    if (await approval.approvalOn(storeOf(req))) return next();
  } catch (err) {
    return answer(req, res, err);
  }
  return problem(req, res, { status: 409, code: 'BOOKS_OWNER_APPROVES_OFF', detail: 'The owner has not asked to approve entries. Record it in the Day book and it posts.', legacy: { error: 'The owner has not asked to approve entries. Record it in the Day book and it posts.', message: 'The owner has not asked to approve entries. Record it in the Day book and it posts.' } });
}
/** ACC-375: an auditor under a live auditor grant PROPOSES an adjusting journal (nothing else, checked again in lib/books-action): the door is open for the journal kind only, the body is read once by the one journal reader */
function auditorProposes(req, res, next) {
  if (req.body && req.body.kind === 'journal') return next();
  return problem(req, res, { status: 422, code: 'ACTION_KIND_NOT_FOR_AUDITOR', detail: ACTION_AUDITOR_WORDS, legacy: { error: ACTION_AUDITOR_WORDS, message: ACTION_AUDITOR_WORDS } });
}
/** the preparer: the firm's person (an auditor is stamped the same way, with its own role), or the shop's own Bookkeeper (no firm, no grant) */
const preparerOf = (req) => (actingAdviser(req) ? firmActor(req) : actingAuditor(req) ? Object.assign(firmActor(req), { auditor: true }) : approval.makerOf(req));
/** the firm's team or the owner of the books (the queue, one action, a return) */
function firmOrOwner(req, res, next) {
  if (actingAdviser(req) || (!req.acting_for_grant && isOwner(req))) return next();
  return problem(req, res, { status: 403, code: 'ACTION_NOT_FOR_YOU', detail: 'Only the owner and the adviser firm work on these actions.', legacy: { error: 'Only the owner and the adviser firm work on these actions.', message: 'Only the owner and the adviser firm work on these actions.' } });
}
/** RC-11: the READ doors (the queue, one action) are also the auditor's, read only: the review and sign-off record is audit evidence (ISA 230) */
function firmOrOwnerOrAuditor(req, res, next) {
  return actingAuditor(req) ? next() : firmOrOwner(req, res, next);
}
/** 22 Dec 2026 (path check run 2, red E): the shop's own accountant seat (isBookkeeperSeat: the owner's staff who may already PREPARE into this queue) READS the queue, to see which of its lines wait for the owner; the list only, never one action, a review, a return or an accept */
function queueReaders(req, res, next) {
  return approval.isBookkeeperSeat(req) ? next() : firmOrOwnerOrAuditor(req, res, next);
}
/** accept: the store's owner, signed in as himself */
function ownerOnly(req, res, next) {
  if (!req.acting_for_grant && isOwner(req)) return next();
  return problem(req, res, { status: 403, code: 'OWNER_ONLY', detail: 'Only the owner accepts an action.', legacy: { error: 'Only the owner accepts an action.', message: 'Only the owner accepts an action.' } });
}
/** the open page's store must be the store the request is scoped to (the grant's, or the owner's own): a stale tab of another store is refused and nothing is stored */
function rightStore(req, res, next) {
  if (!storeRight.mismatch(req, storeOf(req), true)) return next();
  return problem(req, res, storeRight.refusal());
}
/** the firm's person: the real caller (never the store's synthetic identity), the firm and the grant from the live look; `named` = a person's own sign-in (an actor of the firm), not the firm's owner sign-in */
const firmActor = (req) => approval.firmActorOf(req); /* BB-P1-2: the ONE firm-person reader lives beside the proposing gate (lib/books-approval) */
/** the caller of a queue or a read: the firm's person (tied to its grant) or the owner */
const actorOf = (req) => (actingAdviser(req) ? firmActor(req) : Object.assign(ownerActor(req), { owner: !actingAuditor(req) && !approval.isBookkeeperSeat(req) }, actingAuditor(req) ? approval.ownOnly(req) : {})); /* PPL-68: only the owner seat (not an auditor, not the shop's accountant seat) reads a held pay run's body */ /* an auditor reads the whole store's record: no grant filter, as the owner */
const ownerActor = (req) => ({ identity_id: req.identity.identity_id, name: req.identity.display_name });
/** THE ONE PLACE an answer that carries an action is formed: a firm reader without cost sight gets somebody else's without its figures, whichever door answered */
function shown(req, answer) {
  if (!answer || !(answer.prepared || answer.action)) return answer;
  const actor = actorOf(req);
  return answer.action ? Object.assign({}, answer, { action: actions.figuresCut(answer.action, actor) }) : actions.figuresCut(answer, actor);
}
/** one handler: run `work`, answer its result (200), or the refusal in words */
const door = (work) => async (req, res) => {
  try {
    res.json(shown(req, await work(req)));
  } catch (err) {
    answer(req, res, err);
  }
};
/** the same for the one door that creates (201) */
const made = (work) => async (req, res) => {
  try {
    res.status(201).json(shown(req, await work(req)));
  } catch (err) {
    answer(req, res, err);
  }
};

/** what THIS reader is shown of an action or the queue: one rule per reader. A firm's person is cut by the action store's own figuresCut (their own work stays whole); the store's own people by the books' cut */
const shownTo = async (req, view, kind = 'action') => (actingAdviser(req) ? view : forBooksDoor(req, storeOf(req), kind, view));
const HIDDEN_WORDS = 'This entry shows costs, and your sign-in does not. Somebody who sees costs has to review or approve it. Nothing was changed.';
/** nobody attests what they are not shown: review and approve ask first. An id the reader cannot open (an owner-written journal among them) is left to the door's own gates, which refuse a reader without sight themselves */
async function seenWhole(req, res, next) {
  try {
    const actor = firmActor(req);
    if (!actor.own_only && !(await blindOf(req, storeOf(req)))) return next(); /* a reader with sight is not read for here: the door reads once, its own way */
    const view = await actions.getAction(storeOf(req), req.params.id, actor).catch((failure) => {
      if (failure.status === 404) return null;
      throw failure;
    });
    if (!view || !(await forBooksDoor(req, storeOf(req), 'action', view)).cost_hidden) return next();
    actions.refuseNoSight(actor);
    return problem(req, res, { status: 403, code: 'ACTION_NOT_FOR_YOU', detail: HIDDEN_WORDS, legacy: { error: HIDDEN_WORDS, message: HIDDEN_WORDS } });
  } catch (err) {
    return answer(req, res, err);
  }
}

// @does A state, mine, page in -> we list the adviser actions of this store (the firm's team and the owner) -> the page of actions with the total.
/** what this caller may be told of a supplier's open bill, carried on the actor (a clearing journal's warning); absent = nothing is said */
const withReader = async (req, actor) => Object.assign(actor, { reader: await require('../lib/books-suspense').readerOf(req, storeOf(req)) });
router.get('/', auth, noKey, queueReaders, ledgerOn, declaresStatuses([503]), ...contract.checked('GET /'), door(async (req) => shownTo(req, await actions.listActions(storeOf(req), req.query || {}, actorOf(req)), 'actions')));
/* ACC-676: unfinished journals and the second person, while CB_JOURNALS is on (lib/books-journal-draft, -approve). The writer of a draft is the firm's person or the client's owner; never an auditor. */
const journalWriter = (req) => (actingAdviser(req) ? firmActor(req) : Object.assign(ownerActor(req), { ownerWriter: true, owner: true }));
const drafts = () => require('../lib/books-journal-draft');
/** an acting firm always names the store (a stale tab is refused); the client's own page may leave it out: it works in the signed-in business only */
const rightStoreIfNamed = (req, res, next) => (actingAdviser(req) || (req.body && req.body.store_id) ? rightStore(req, res, next) : next());
// @does Optionally a page and limit in -> we list the unfinished journals this person may see in this client's books -> one page with the total.
router.get('/drafts', auth, noKey, firmOrOwner, ledgerOn, declaresStatuses([404, 503]), ...contract.checked('GET /drafts'), door((req) => drafts().list(storeOf(req), journalWriter(req), req.query || {}, req.books)));
// @does A store and what was typed of a journal in -> we keep it as a draft, once per attempt key; nothing is posted and no number is given -> the draft.
router.post('/drafts', auth, noKey, firmOrOwner, onceOnly, ledgerOn, declaresStatuses([404, 503]), ...contract.checked('POST /drafts'), rightStoreIfNamed, made((req) => drafts().create(storeOf(req), journalWriter(req), req.body, req.books)));
// @does A draft id, the words typed and the updated_at that was read in -> we save the draft unless somebody saved it since -> the draft.
router.put('/drafts/:id', auth, noKey, firmOrOwner, ledgerOn, declaresStatuses([404, 503]), ...contract.checked('PUT /drafts/:id'), rightStoreIfNamed, door((req) => drafts().update(storeOf(req), journalWriter(req), req.params.id, req.body, req.books)));
// @does A draft id in -> we delete that draft; the books were never touched -> ok.
router.delete('/drafts/:id', auth, noKey, firmOrOwner, ledgerOn, declaresStatuses([404, 503]), ...contract.checked('DELETE /drafts/:id'), rightStoreIfNamed, door((req) => drafts().remove(storeOf(req), journalWriter(req), req.params.id)));
// @does A draft id in -> we prepare it as a journal waiting for a second person, and the draft goes with it -> the waiting action.
router.post('/drafts/:id/send', auth, noKey, firmOrOwner, onceOnly, ledgerOn, declaresStatuses([404, 503]), ...contract.checked('POST /drafts/:id/send'), rightStoreIfNamed, made(async (req) => drafts().send(storeOf(req), await withReader(req, journalWriter(req)), req.params.id, req.books)));
// @does A waiting journal, the body hash and the total shown in -> a second named person of the firm posts it where the client lets the firm post -> the action and the entry numbered.
router.post('/:id/approve', auth, noKey, firmOnly, onceOnly, ledgerOn, declaresStatuses([404, 503]), ...contract.checked('POST /:id/approve'), rightStore, seenWhole, door((req) => require('../lib/books-journal-approve').approveByFirm(storeOf(req), firmActor(req), req.params.id, req.body)));
// @does An action id in -> we read the action with every step (who, role, when, why returned) -> the action (the firm's team or the owner).
router.get('/:id', auth, noKey, firmOrOwnerOrAuditor, ledgerOn, declaresStatuses([503]), ...contract.checked('GET /:id'), door(async (req) => shownTo(req, await actions.getAction(storeOf(req), req.params.id, await withReader(req, actorOf(req))))));
// @does A store, a kind, a body and a reference in -> we PREPARE the action, nothing is posted (the firm's team, or the shop's own Bookkeeper when the owner approves) -> the action waiting for review or for the owner's OK.
router.post('/', auth, noKey, firmOrBookkeeper, ledgerOn, declaresStatuses([503]), ...contract.checked('POST /'), require('../lib/pay-run-people').seatGate(require('../lib/owner').isOwner), rightStore, made(async (req) => shownTo(req, await actions.prepareAction(storeOf(req), await withReader(req, preparerOf(req)), Object.assign({}, req.body, { draft: undefined }), req.books)))); /* a draft is named by its own door only */
// @does An action id and the body hash shown in -> a DIFFERENT person of the firm reviews that very body -> the action waiting for the owner to accept.
router.post('/:id/review', auth, noKey, firmOnly, ledgerOn, declaresStatuses([503]), ...contract.checked('POST /:id/review'), rightStore, seenWhole, door((req) => actions.reviewAction(storeOf(req), firmActor(req), req.params.id, req.body)));
// @does An action id, the body hash and a reason in -> we end the round, nothing is posted (a colleague of the firm or the owner) -> the action returned.
router.post('/:id/return', auth, noKey, firmOrOwner, ledgerOn, declaresStatuses([503]), ...contract.checked('POST /:id/return'), rightStore, door(async (req) => {
  const byFirm = actingAdviser(req);
  return shownTo(req, await actions.returnAction(storeOf(req), byFirm ? firmActor(req) : ownerActor(req), req.params.id, req.body, !byFirm));
}));
/** FW4-01: accepting a held Day book event that said tax_invoice 'held' keeps that word as the OWNER's (the same helper POST /events uses; the owner accepted the body that carries it) */
// @does An action id, the body hash and the confirmed total in -> the owner accepts the held action and its tax invoice word is kept -> the action and the entry numbered.
async function acceptedWithWord(req) {
  const out = await actions.acceptAction(storeOf(req), ownerActor(req), req.params.id, req.body);
  const word = out.action && out.action.kind === 'event' && out.action.body ? out.action.body.tax_invoice : undefined;
  await require('../lib/books-tax-invoice-mark').recordHeld(req, [{ word, out: { ok: true, entry_id: out.entry && out.entry.entry_id } }]);
  return out;
}
router.post('/:id/accept', auth, noKey, ownerOnly, onceOnly, ledgerOn, declaresStatuses([503]), ...contract.checked('POST /:id/accept'), rightStore, door(acceptedWithWord));

router.openapi = { paths: contract.pathsOf() };
module.exports = router;
