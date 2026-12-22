'use strict';
/**
 * routes/books-statement-count.js — POST /api/books/bank/statement-files/:id/count (FW4-04, b963): the Bank page says how many lines of a kept file still need an answer.
 * OWNS      the one door that keeps the count (lib/bank-statement-file.noteLines: insert-only, the newest wins); GET /bank/statement-files returns it per file as open_lines
 * CALLED BY server.js (mounted beside routes/books.js at /api/books); the Bank page (web public/app/cap-bank-statements.js bkstKeepCount)
 * FLOW      auth → noKey → editor → bankWriter (the owner, the in-house accountant, an adviser under a live grant) → on → noteLines → { id, open_lines }; a refusal → the statement box's own problem()
 * CARD      16-finance/bank-reconciliation-and-bank-rail
 * OWNER     cb-finance
 * RISK      money (it writes a count only; no figure of the books)
 * Its own file because routes/books.js may not grow past its baseline; it keeps the ledger's gates through `require('./books').gates`.
 */
const express = require('express');
const router = express.Router();
router.use(require('../middleware/books-grant')); /* ACC-176: a request that names a member's books is read-only for a live grant */
const auth = require('../middleware/auth');
const { withEntity } = require('../db'); const { declaresStatuses } = require('../lib/contract-kit'); /* the 503 STATEMENT_NOT_READY is raised in lib/bank-statement-file.noteLines, not in this file: declared for the register */
const { problem } = require('../lib/problem');
const bankStatementFile = require('../lib/bank-statement-file');
const { UUID } = require('../lib/books-daybook');
const { noKey, editor, on, checked, bankWriter, statementFail, stampOfReq, ctx } = require('./books').gates;

// @does A kept statement's id and how many of its lines still need an answer in -> we keep the count against the file (newest wins) -> the id and the count.
router.post('/bank/statement-files/:id/count', auth, noKey, editor, bankWriter, on, declaresStatuses([503]), ...checked('POST /bank/statement-files/:id/count'), async (req, res) => {
  try {
    const entity = ctx(req), id = String(req.params.id);
    if (!UUID.test(id)) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'No such statement.' });
    const out = await bankStatementFile.noteLines(withEntity, entity, id, (req.body || {}).open_lines, stampOfReq(req));
    if (!out) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'No such statement in this shop.' });
    res.json(out);
  } catch (err) {
    statementFail(req, res, err);
  }
});
module.exports = router;
