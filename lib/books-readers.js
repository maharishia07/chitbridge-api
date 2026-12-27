'use strict';
/**
 * CARD 04-books/books-reads
 * books-readers.js — the two read gates of the Books page (SEC-161, BOOKS-GATE, STAFF-BOOKS), split out of routes/books.js so that file does not grow (rule: split, don't raise).
 *
 * OWNS      mayReadBooks(req, part) (the ONE test of who reads the books' money) · moneyReader / bankRecordReader / basReader (its gates) · periodsReader (the gate of /periods) · stripFigures
 * CALLED BY routes/books.js (readers(deps) once, at load; the route's own roleGate / problem / refusalOf are passed in, never copied) · lib/seat-abilities seatOf.money and lib/seat-cut noMoney (through the same answer)
 * FLOW      a request ──▶ mayReadBooks: never a key, then the owner · a live grant (middleware/books-grant stamps acting_for_grant only from the live grant row) · a person with the whole shop who is the in-house accountant, or the Auditor seat with cost sight ──▶ next, or OWNER_ONLY in words
 *
 * SEC-161 + BOOKS-GATE (OWASP API5:2023; ISO 27001 A.5.15, A.8.3): the ledger's MONEY reads are the owner's, the owner's own accountant's (RC-7, 19 Nov), a live grant's and the auditor's. A plain staff seat, and a key, are refused in words (the one OWNER_ONLY code, the one may/why shape).
 * It runs BEFORE the ledger switch, so a refusal never says whether the ledger is on.
 * STAFF-BOOKS: the months list (boundaries, locked yes/no, year labels) is not money, so every signed-in seat reads it (the Day book's period picker needs it); only a key-bearer is refused. periodsReader is therefore NOT a role gate
 * (no `roleGate` tag: it refuses no role, the route's role-matrix row is ANY_BOTH_READ); the figure on a month (sales_minor) stays for the money readers: req.reads_money says which reply this seat gets.
 */
const owner = require('./owner');
/** the parts of the books a seat may one day be given one by one (requirement 22); today one answer for all of them */
const PARTS = ['bank', 'owes', 'book', 'bas', 'reports'];

/** a person of the shop: the in-house accountant of the whole business, or the Auditor seat with the whole-business flag itself and cost sight */
function personMayRead(req, holder) {
  if (owner.isInHouseAccountant(req)) return true; /* the one who does the books keeps them in a business with no branch, flag or not (lib/owner wholeBusiness); nobody else gains by that */
  if (holder.whole_entity !== true || holder.can_see_costs !== true) return false;
  const access = require('./access');
  return (access.presetFor(access.levelOf(holder), true, true, false, holder.hat) || {}).key === 'auditor';
}
/**
 * isTheAccountant(req) → the owner, the shop's own in-house accountant, or the accountant of a firm the client gave adviser access: they read the bank record and its statements with or without sight of costs
 * (the owner, 27 Dec: "only owner, accountant and people the owner gave access"). An auditor's look and every other seat still need sight of costs for those doors.
 */
function isTheAccountant(req) {
  if (!req || req.api_key) return false;
  if (owner.isOwner(req)) return true;
  if (req.acting_for_grant) return !!req.identity && req.identity.acting_preset === 'adviser' && require('./access').canEdit(req.identity);
  return owner.isInHouseAccountant(req);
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
  if (owner.isOwner(req) || req.acting_for_grant) return true;
  const holder = req.identity;
  if (!holder) return false;
  return holder.identity_type !== 'actor' || personMayRead(req, holder);
}
/**
 * mayReadPartyMoney(req, entity) → may this request see the money on a page OUTSIDE the books (customer and supplier balances, the party timeline, customer risk, the figures on Home)? THE OLDER ANSWER, unchanged:
 * never a key; the owner, a manager who may edit, a live grant, or a person of the whole business with sight of costs. Two questions, two names: the books and the bank record ask mayReadBooks (the owner,
 * 27 Dec: "only owner, accountant and people the owner gave access"); nothing decided that anybody loses a page outside them. Whether those balances should follow the books is before the owner (cut 2).
 */
async function mayReadPartyMoney(req, entity) {
  if (!req || req.api_key) return false;
  if (owner.isOwner(req) || owner.isManagerWhoEdits(req) || req.acting_for_grant) return true;
  return require('./access').seesWholeEntity(req.identity) && (await require('./cost').canRead(req, entity));
}
const READ_MONEY_WORDS = "Only the owner, the shop's accountant or bookkeeper, or the shop's auditor may read these figures."; /* the ONE sentence: the same list mayReadMoney lets through (owner · in-house accountant · live grant · auditor); web's BK_READ_WORDS is its fallback twin */

/** readers(deps) → the Books page's read gates (moneyReader, bankRecordReader, basReader, periodsReader) and the figure stripper, built once from the route's own roleGate / problem / refusalOf */
function readers({ roleGate, problem, refusalOf }) {
  const mayReadMoney = async (req) => mayReadBooks(req, 'book');
  const refuse = (req, res) => {
    const words = owner.branchOnly(req) ? owner.BRANCH_ONLY_WORDS : READ_MONEY_WORDS;
    return problem(req, res, { status: 403, code: 'OWNER_ONLY', detail: words, legacy: { error: words, message: words, may: false, why: words } });
  };
  const gateOf = (part) =>
    roleGate('reader', async (req, res, next) => {
      try {
        if (mayReadBooks(req, part)) return next();
        return refuse(req, res);
      } catch (err) {
        problem(req, res, refusalOf(err, req));
      }
    });
  const moneyReader = gateOf('book'),
    bankRecordReader = gateOf('bank'),
    basReader = gateOf('bas');
  const periodsReader = async (req, res, next) => {
    try {
      if (req.api_key) return refuse(req, res);
      req.reads_money = await mayReadMoney(req);
      next();
    } catch (err) {
      problem(req, res, refusalOf(err, req));
    }
  };
  /** the months without their figures for a seat that may not read them (STAFF-BOOKS) */
  const stripFigures = (req, list) => (req.reads_money ? list : list.map((item) => { const { sales_minor, profit_minor, ...noFigures } = item; return noFigures; }));
  return { mayReadMoney, moneyReader, bankRecordReader, basReader, periodsReader, stripFigures };
}

module.exports = { readers, mayReadBooks, mayReadPartyMoney, isTheAccountant, PARTS, READ_MONEY_WORDS };
