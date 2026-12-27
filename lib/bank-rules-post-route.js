// @stage tested
// CALLED BY routes/books.js — require('../lib/bank-rules-post-route')(router, deps), beside the save route.
// @stage-note [BOOKS · BANK] The door the Bank page calls when a statement is opened: rules switched on post their lines.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules-post-route.js - requirement 7 (FIN-266).
 * OWNS      POST /api/books/bank/rules/post { account, currency, lines, statement_refs } → { posted, waits }
 * FLOW      auth · no API key · editor · bankWriter (never a propose seat) · books on · may see costs → lib/bank-rules-post
 * OWNER     cb-finance
 * RISK      money (the door through which entries are posted with no press)
 */
const Post = require('./bank-rules-post');

/** @param {object} router  @param {object} deps  routes/books.js's own gates and helpers */
module.exports = function mountBankRulesPost(router, deps) {
  router.post('/bank/rules/post', deps.auth, deps.noKey, deps.editor, deps.bankWriter, deps.on, deps.declaresStatuses([403, 422, 503]), ...deps.checked('POST /bank/rules/post'), async (req, res) => {
    try {
      if (await deps.costBlindStops(req, res, deps.ctx(req))) return; // a seat that may not see costs does not write the ledgers a rule puts lines in
      res.json(await Post.postLines(req, req.body, deps));
    } catch (err) {
      if (err && err.code === 'RULES_MAY_NOT_POST') return deps.problem(req, res, { status: 403, code: 'RULES_MAY_NOT_POST', detail: err.message });
      const { legacy, ...spec } = deps.refusalOf(err, req); // a new door: the Problem body alone
      deps.problem(req, res, spec);
    }
  });
};
