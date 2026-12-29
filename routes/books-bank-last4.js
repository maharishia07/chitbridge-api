'use strict';
/**
 * routes/books-bank-last4.js — POST /api/books/bank/last4 (b985): keep the last four digits of a bank account's number.
 * OWNS      the one door that writes them (the account is named in the body, so the adviser's exact-path list holds it) (lib/bank-last4.setLast4); GET /bank/statement-files returns them per account as last4
 * CALLED BY server.js (mounted beside routes/books.js at /api/books); the Bank page (web public/app/bank-hub-add.js)
 * FLOW      auth → noKey → editor → bankWriter (the owner, the in-house accountant, a posting adviser under a live grant) → on → setLast4 → { account_id, last4, saved }
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * OWNER     cb-accounting
 * RISK      personal-data
 */
const express = require('express');
const router = express.Router();
router.use(require('../middleware/books-grant')); /* ACC-176: a request that names a member's books is read-only for a live grant */
const auth = require('../middleware/auth');
const { withEntity } = require('../db'); const { declaresStatuses } = require('../lib/contract-kit'); /* the 503 BANK_LAST4_NOT_READY is raised in lib/bank-last4, not in this file: declared for the register */
const { problem } = require('../lib/problem');
const bankLast4 = require('../lib/bank-last4');
const { UUID } = require('../lib/books-daybook');
const { noKey, editor, on, checked, bankWriter, statementFail, stampOfReq, ctx } = require('./books').gates;

// @does A bank account and four digits in -> we keep them against the account (only where none are kept, when the caller says so) -> what is now kept.
router.post('/bank/last4', auth, noKey, editor, bankWriter, on, declaresStatuses([503]), ...checked('POST /bank/last4'), async (req, res) => {
  try {
    const body = req.body || {}, id = String(body.account_id || '');
    if (!UUID.test(id)) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'No such account.' });
    const out = await bankLast4.setLast4(withEntity, ctx(req), { account_id: id, last4: body.last4, onlyIfEmpty: body.only_if_empty === true, by: stampOfReq(req).user });
    if (!out) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'No such account in this shop.' });
    res.json(out);
  } catch (err) {
    statementFail(req, res, err);
  }
});
module.exports = router;
