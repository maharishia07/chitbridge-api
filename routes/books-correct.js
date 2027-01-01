'use strict';
/**
 * routes/books-correct.js — THE TWO CORRECTIONS OF THE DAY BOOK AND LEDGERS PAGES
 * OWNS      POST /api/books/entries/:id/correct · POST /api/books/accounts/:id/rename · POST /api/books/party/:id/bills/both-real (a supplier's bill entered twice)
 * OWNER     cb-accounting
 * RISK      money (a correction posts two entries; a rename changes the name a ledger is read by)
 * CALLED BY server.js (mounted beside routes/books.js at /api/books)
 * FLOW      auth → owner or the shop's accountant → (correct: one key per attempt) → on → schemaValidate → live-bill guard → a held seat is refused in words → lib/books-correct (ONE transaction) → the answer
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 * Its own file so routes/books.js gains nothing. The seats and guards are those of POST /entries/:id/reverse; a firm's grant is refused by the grant front, as it is for a reversal.
 */
const express = require('express');
const router = express.Router();
router.use(require('../middleware/books-grant'));
const auth = require('../middleware/auth');
const { withEntity } = require('../db');
const { problem } = require('../lib/problem');
const { schemaValidate } = require('../middleware/validate');
const { refusalOf, operationFor, pathsOf } = require('../lib/books-contract');
const { owner, ownerOrAccountant, on } = require('./books').gates;
const LiveBill = require('../lib/books-live-bill');
const Correct = require('../lib/books-correct');
const Rename = require('../lib/books-account-rename');
const ROUTES = ['POST /entries/:id/correct', 'POST /accounts/:id/rename', 'POST /party/:id/bills/both-real'];
/* correct posts: one Idempotency-Key per attempt (the web sends a new one each press); client_ref still names the correction itself */
const onceOnly = require('../middleware/idempotency').requireKey();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HELD_WORDS = 'The owner approves entries in this shop, and a correction is two entries that must stand together. Ask the owner to make this correction, or reverse the entry and write the new one: each then waits for the owner.';

/** the door's refusals: one that carries its own status and words answers as it is, the rest go through the books' one mapper */
function answerRefusal(req, res, err) {
  return err && err.words ? problem(req, res, { status: err.status, code: err.code, detail: err.words }) : problem(req, res, refusalOf(err, req));
}

/** the request as the writer takes it: the lines read and checked as POST /entries reads them, before the transaction */
async function askFrom(req, entity) {
  const body = req.body || {}, currency = require('../lib/books').curOf(req.books), Manual = require('../lib/books-manual');
  return Object.assign(Correct.askOf(body), {
    entryId: String(req.params.id), currency, settings: req.books, by: (req.identity && req.identity.identity_id) || null,
    date: body.date ? require('../lib/books-period').dateGiven(body.date, null, null) : null,
    lines: await require('../lib/books-manual-tax-ledger').checkedLines(entity, req.books, Manual.givenLines(body.lines, currency))
  });
}

// @does An entry id, a reason and the right lines in -> we post the new journal and reverse the old entry in one transaction, or neither -> both numbers (the owner and the shop's accountant).
router.post('/entries/:id/correct', auth, ownerOrAccountant, onceOnly, on, schemaValidate(operationFor(ROUTES[0])), LiveBill.refuseLiveBill, async (req, res) => {
  try {
    if (!UUID.test(String(req.params.id))) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'Not found' });
    const entity = auth.entityOf(req);
    if (await Correct.heldSeat(req, entity, req.params.id, req.body)) return problem(req, res, { status: 403, code: 'OWNER_ONLY', detail: HELD_WORDS });
    const asked = await askFrom(req, entity);
    const out = await withEntity(entity, (handle) => Correct.correct(handle, entity, asked));
    res.json({ ok: out.ok, duplicate: out.duplicate, reversal_no: out.reversal_no, reversal_id: out.reversal_id, entry_no: out.entry_no, entry_id: out.entry_id, posting_date: out.posting_date, reopened: out.reopened, words: out.words || undefined });
  } catch (err) {
    answerRefusal(req, res, err);
  }
});

// @does A ledger and a new name in -> we change the name only, keep the old one and refuse a name another ledger has -> the ledger (owner only).
router.post('/accounts/:id/rename', auth, owner, on, schemaValidate(operationFor(ROUTES[1])), async (req, res) => {
  try {
    if (!UUID.test(String(req.params.id))) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'Not found' });
    const entity = auth.entityOf(req);
    res.json(await withEntity(entity, (handle) => Rename.rename(handle, entity, { accountId: req.params.id, name: (req.body || {}).name, by: (req.identity && req.identity.identity_id) || null })));
  } catch (err) {
    answerRefusal(req, res, err);
  }
});

// @does A supplier and one of two look-alike bills in -> we keep who said both are real (a reason when a paper is lost) and stop asking -> the words (the owner and the shop's accountant).
router.post('/party/:id/bills/both-real', auth, ownerOrAccountant, on, schemaValidate(operationFor(ROUTES[2])), async (req, res) => {
  try {
    if (!UUID.test(String(req.params.id))) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'Not found' });
    const entity = auth.entityOf(req), body = req.body || {};
    const who = req.identity || {};
    res.json(await withEntity(entity, (handle) => require('../lib/books-bill-twins').bothReal(handle, entity, { party: req.params.id, ref: String(body.against_ref), reason: body.reason, by: who.identity_id || null, name: who.display_name || null })));
  } catch (err) {
    answerRefusal(req, res, err.status && !err.words ? Object.assign(err, { words: err.message }) : err);
  }
});

router.openapi = { paths: pathsOf(ROUTES) };
module.exports = router;
