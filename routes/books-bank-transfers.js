'use strict';
/**
 * routes/books-bank-transfers.js — GET /api/books/bank/transfers and POST /api/books/bank/transfers/accept (requirement 5 step 1).
 * OWNS      the two doors of moves between the shop's own bank accounts; the rule is lib/bank-transfers
 * CALLED BY server.js (mounted beside routes/books.js at /api/books); the Bank page's transfers view
 * FLOW      read: auth → noKey → the bank record's readers → on → may see costs → lib/bank-transfers.list
 *           accept: auth → noKey → editor → bankWriter → on → may see costs → lib/bank-transfers.accept
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * OWNER     cb-accounting
 * RISK      money (a second entry for one movement of money)
 */
const express = require('express');
const router = express.Router();
router.use(require('../middleware/books-grant')); /* ACC-176: a request that names a member's books is read-only for a live grant */
const auth = require('../middleware/auth');
const { withEntity } = require('../db');
const { declaresStatuses } = require('../lib/contract-kit');
const transfers = require('../lib/bank-transfers');
const { noKey, editor, on, checked, bankWriter, bankRecordReader, costBlindStops, statementFail, ctx } = require('./books').gates;

/** what the writer needs of the books' own helpers */
const DEPS = { ctx, byOf: (req) => (req.identity && req.identity.identity_id) || null, curOf: (req) => require('../lib/books').curOf(req.books) };

// @does A from and a to day in -> we read the moves between this shop's own bank accounts and which side a statement line has shown -> the accounts and the moves.
router.get('/bank/transfers', auth, noKey, bankRecordReader, on, declaresStatuses([503]), ...checked('GET /bank/transfers'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req))) return; // the books' balances are not shown to a seat that may not see costs
    res.json(await withEntity(ctx(req), (handle) => transfers.list(handle, ctx(req), req.query.from, req.query.to, DEPS.curOf(req))));
  } catch (err) {
    statementFail(req, res, err);
  }
});

// @does Pairs of statement lines a person ticked in -> each pair posts one move between the two accounts, or claims the one already there -> what was done and what was refused, in words.
router.post('/bank/transfers/accept', auth, noKey, editor, bankWriter, on, declaresStatuses([403, 503]), ...checked('POST /bank/transfers/accept'), async (req, res) => {
  try {
    if (await costBlindStops(req, res, ctx(req))) return;
    res.json(await transfers.accept(req, req.body, DEPS));
  } catch (err) {
    statementFail(req, res, err);
  }
});
module.exports = router;
