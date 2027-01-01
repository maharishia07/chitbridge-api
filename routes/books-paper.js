'use strict';
/**
 * routes/books-paper.js — GET /api/books/entries/:id/paper (ACC-598): the paper of one keyed sale invoice, as it was saved
 * OWNER     cb-accounting
 * RISK      a tax document with the buyer's name and address
 * OWNS      the door only: the gates and the answer. The paper is lib/books-paper.read.
 * CALLED BY server.js (mounted beside routes/books.js at /api/books); the Print of an invoice in Accounts and on the bill page.
 * FLOW      auth → moneyReader → on → the id is an entry id → books-paper.read → the kept paper (a firm's grant seat: without the customer's phone or e-mail), the honest older record, or 404
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { withEntity } = require('../db');
const { problem } = require('../lib/problem');
const { refusalOf } = require('../lib/books-contract');
const { moneyReader, on, checked, ctx, refuse } = require('./books').gates;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_PAPER = 'No invoice of these books has that id.';

/** GET /entries/:id/paper → { kept: true, title, missing, invoice, reversed_on } | { kept: false, entry_no, date, total_minor, currency, reversed_on } | 404 */
// @does An entry id in -> we read the invoice kept with it -> the paper as saved, or what an older entry holds.
router.get('/entries/:id/paper', auth, moneyReader, on, ...checked('GET /entries/:id/paper'), async (req, res) => {
  try {
    const entryId = String(req.params.id);
    const entity = ctx(req);
    const paper = UUID.test(entryId) ? await withEntity(entity, (handle) => require('../lib/books-paper').read(handle, entity, entryId)) : null;
    if (!paper) return refuse(req, res, 404, 'NOT_FOUND', NO_PAPER, NO_PAPER);
    res.json(req.acting_for_grant ? require('../lib/books-paper').forGrantSeat(paper) : paper);
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

module.exports = router;
