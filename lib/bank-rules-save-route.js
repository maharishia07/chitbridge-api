'use strict';
// CALLED BY routes/books.js (mounted on the books router, so the books-grant front, auth and the gates are the router's own)
// @stage-note [BOOKS · PAYEE MEMORY] POST /api/books/bank/rules
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules-save-route.js - the write door of a book's payee rules (lib/bank-rules is the write). Its own file: the register reads one route per mount line.
 * OWNS      POST /api/books/bank/rules { rules: [{ act, side, key, answer?, pack?, max_minor? }] } | { conditions: [...] } (share / unshare: lib/bank-rules-general · post_on / post_off, one at a time: lib/bank-rules-post)
 * FLOW      POST ──▶ the books router gates (auth · noKey · editor · bankWriter · on) ──▶ Rules.write in the entity transaction ──▶ 201 { rules, written }
 * WHO       bankWriter: the owner and the in-house accountant; an adviser firm only under a live posting grant (middleware/books-grant ADVISER_BANK_WRITES)
 * RLS       every row carries the entity_id of the session
 * OWNER     cb-finance (the route is signed by cb-api)
 * RISK      money (the answer a later line is proposed with; nothing is posted by a rule)
 */
const Rules = require('./bank-rules');
const General = require('./bank-rules-general');
const Post = require('./bank-rules-post');
const MayPost = require('./bank-rules-may-post');

/** the country whose pack this book is kept under */
const countryOf = (req) => String(require('./books').packOf(req.books).country || '').toUpperCase();

/** one switch alone: no rules beside it */
const isSwitchAlone = (list, body) => Array.isArray(list) && list.length === 1 && /^post_/.test(String(list[0] && list[0].act)) && body.rules === undefined;
/** does the save carry "post by itself, up to", or switch a rule on again? */
const touchesPosting = (list) => Array.isArray(list) && list.some((item) => item && (item.post_limit_minor !== undefined || item.act === 'on'));
/** share and unshare go to the firm's side; every other body is the book's own → the 201 answer */
async function written(req, deps) {
  const e = deps.ctx(req), list = req.body && req.body.conditions;
  if (isSwitchAlone(list, req.body)) return Object.assign({ rules: [] }, await Post.switchRule(e, list[0], req));
  MayPost.mustKnowTaxKinds(list, require('./books').packOf(req.books), require('./shop-clock').today(req.books));
  if (General.isShareList(list) && req.body.rules === undefined) return Object.assign({ rules: [] }, await General.write(e, list, General.seatOf(req), countryOf(req)));
  if (touchesPosting(list)) return Object.assign({ rules: [] }, await Post.saveAndSwitch(e, list, req, deps));
  return deps.withEntity(e, async (handle) => {
    const saved = await Rules.write(handle, e, req.body, deps.byOf(req), deps.actingOf(req));
    await Post.mustHoldLimits(handle, e, list, require('./books').curOf(req.books)); // a change with no new limit keeps the rule posting: the same check as at the switch
    return saved;
  });
}

/** mounts POST /bank/rules on the books router with the router's own gates (deps) */
module.exports = function mount(router, deps) {
  // @does Rules (teach, off, on, forget) in -> we append them to this book's insert-only log, who and when set by the server -> the rules those payees now hold (editors).
  router.post('/bank/rules', deps.auth, deps.noKey, deps.editor, deps.bankWriter, deps.on, deps.declaresStatuses([503]), ...deps.checked('POST /bank/rules'), async (req, res) => {
    try {
      if (await deps.costBlindStops(req, res, deps.ctx(req))) return; // a seat that may not see costs does not write the ledgers a rule puts lines in
      res.status(201).json(await written(req, deps));
    } catch (err) {
      if (err && err.code === 'GENERAL_NOT_LEAD') return deps.problem(req, res, { status: 403, code: 'GENERAL_NOT_LEAD', detail: err.message, legacy: { error: err.message, message: err.message } });
      if (err && err.code === 'RULES_MAY_NOT_POST') return deps.problem(req, res, { status: 403, code: err.code, detail: err.message, legacy: { error: err.message, message: err.message } }); // this door's pages read the old keys too
      if (err && err.code === 'BOOKS_NOT_MIGRATED') return deps.problem(req, res, { status: 503, code: err.code, detail: err.message, legacy: { code: err.code, error: err.message, message: err.message } });
      deps.problem(req, res, deps.refusalOf(err, req));
    }
  });
};
