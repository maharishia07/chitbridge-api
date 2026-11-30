'use strict';
// routes/books-may.js — what a seat may do on a screen of the books: GET /api/books/may (REQ-ACTION-GRANT).
// OWNER     cb-ux-locale (the rule), cb-api (the contract)
// RISK      security
// OWNS      GET /api/books/may — what the signed-in seat may do on a screen of the circle (assets, accruals, who can see my books, BAS), REQ-ACTION-GRANT (docs PR #170).
// CALLED BY server.js (mounted at /api/books), web public/app/cb-may.js.
// FLOW      auth → noKey → schema check (lib/books-may-contract) → lib/books-may.answer: in-memory predicates, the same functions the route gates call. No database read and no grant look: the router is not behind the grant front (middleware/books-grant), so a firm seat asking what it may do leaves no look row.
// CARD      28-platform-and-operations/api-standard
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { problem } = require('../lib/problem');
const booksMay = require('../lib/books-may');
const contract = require('../lib/books-may-contract');
const { declaresStatuses } = require('../lib/contract-kit');

/** a key is not a person: a till or connector key has no seat to answer for (the ledger's second fence) */
function noKey(req, res, next) {
  if (!req.api_key) return next();
  const words = 'Sign in to see what you may do.';
  return problem(req, res, { status: 403, code: 'SIGN_IN_FOR_LEDGER', detail: words });
}
// @does A screen name (or a list of actions) in -> we answer, for the signed-in seat, whether each action is allowed, why not in the shopkeeper's words, and whether to draw it -> the may map (every seat gets every key).
router.get('/may', auth, noKey, declaresStatuses([422]), ...contract.checked('GET /may'), (req, res) => {
  try {
    const out = booksMay.answer(req.query, req);
    if (out.status !== 200) return problem(req, res, { status: out.status, code: out.body.code, detail: out.body.detail });
    res.json(out.body);
  } catch (err) {
    require('../lib/logger').error('books may failed', { code: (err && err.code) || null });
    problem(req, res, { status: 500, code: 'INTERNAL', detail: 'Something went wrong on our side. Nothing was changed.' });
  }
});
router.openapi = { paths: contract.pathsOf() };
module.exports = router;
