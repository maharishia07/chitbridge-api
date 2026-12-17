'use strict';
// CALLED BY routes/books.js (mounted on the books router, so the books-grant front, auth and the gates are the router's own)
// @stage-note [BOOKS · ANSWERS] GET /api/books/bank/answers
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-answers-route.js - the door that reads the answers the books hold for a bank account (lib/bank-answers is the read). Its own file because routes/books.js may not grow (filesize ratchet).
 * OWNS      GET /api/books/bank/answers?account=<code>
 * FLOW      query account ──▶ the books router gates (auth · noKey · on) ──▶ bankAccountOf (this shop's bank ledger) ──▶ answersRead in the entity transaction ──▶ { account, answers: [{ narration, account_code, account_name, side, n, last_date }] }
 * RLS       every read carries entity_id from the session; another shop's entries never appear (the books tables are row-level secured on entity_id as well)
 * OWNER     cb-finance (the route is signed by cb-api)
 * RISK      money (a read)
 */
const Answers = require('./bank-answers');

/** mounts GET /bank/answers on the books router with the router's own gates (deps), the read being lib/bank-answers */
module.exports = function mount(router, deps) {
  // @does A bank account in -> the cost and income ledgers this shop's bank-posted entries were put in, counted by their statement words -> the answers (a read; the device matches its own lines).
  router.get('/bank/answers', deps.auth, deps.noKey, deps.on, ...deps.checked('GET /bank/answers'), async (req, res) => {
    try {
      // the schema check in front of this handler answers status: 422 for a malformed query (declared in the contract; the register reads the statuses written here)
      const e = deps.ctx(req);
      if (await deps.costBlindStops(req, res, e)) return; // the same cost-blind stop as GET /bank/log: a seat that may not see costs does not see the ledgers the lines were put in
      const out = await deps.withEntity(e, async (handle) => {
        const account = await deps.bankAccountOf(handle, e, req.query.account, true);
        return { account: { account_id: account.account_id, code: account.code, name: account.name }, answers: await Answers.answersRead(handle, e, account) };
      });
      res.json(out);
    } catch (err) {
      if (err && err.code === 'BOOKS_NOT_MIGRATED') return deps.problem(req, res, { status: 503, code: err.code, detail: err.message, legacy: { code: err.code, error: err.message, message: err.message } }); // before the books tables exist: in words, as GET /bank/log answers
      if (err && err.code === 'BOOKS_NOT_FOUND') return deps.problem(req, res, Object.assign(deps.refusalOf(err, req), { status: 404 })); // a bank account this shop does not have: the books' own 404 (spelled out here so the register sees the status the route answers)
      deps.problem(req, res, deps.refusalOf(err, req));
    }
  });
};
