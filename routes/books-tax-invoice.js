'use strict';
/**
 * routes/books-tax-invoice.js — POST /api/books/tax-invoice/confirm (FW5-02): "I hold the supplier's tax invoice" for purchases still not confirmed
 * OWNER     cb-accounting
 * RISK      money
 * OWNS      the door only: the gates and the answer. The picking of the flagged entries is lib/books-evidence (flaggedAmong / flaggedIds), the writing is lib/books-tax-invoice-mark.confirmHeld (the ONE writer).
 * CALLED BY server.js (mounted beside routes/books.js at /api/books); the BAS check's "Tax invoices not confirmed" line.
 * FLOW      auth → noKey → ownerOrAccountant → on → contract check → flagged entries → confirmHeld → { confirmed, skipped, said }
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { problem } = require('../lib/problem');
const { refusalOf } = require('../lib/books-contract');
const { noKey, ownerOrAccountant, on, checked, ctx, refuse } = require('./books').gates;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /tax-invoice/confirm { entry_ids: [uuid, …] } or { all: true, from, to } → { confirmed, skipped, said }: the owner (or the shop's own accountant, or the outside accountant who posts in these books) says they hold the tax invoice of purchases still flagged.
 * Only entries STILL flagged by the books' own evidence rule are marked, through recordHeld; the credit then claims in the pack's claimIn period (creditWaits, GST Act 1999 s.29-10(3)). Idempotent.
 */
// @does A list of entries (or a date range) in -> we keep the word that the tax invoice is held for those still flagged -> how many were confirmed.
router.post('/tax-invoice/confirm', auth, noKey, ownerOrAccountant, on, ...checked('POST /tax-invoice/confirm'), async (req, res) => {
  try {
    const out = await require('../lib/books-tax-invoice-mark').confirmFor(req, ctx(req), req.body || {});
    if (out.refused) return refuse(req, res, 404, 'NOT_FOUND', out.refused, out.refused); /* the books' one refusal: a body that names no row is a Problem, nothing marked */
    res.json(out);
  } catch (err) {
    problem(req, res, refusalOf(err, req));
  }
});

module.exports = router;
