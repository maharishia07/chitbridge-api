'use strict';
// CALLED BY routes/books.js (mounted on the books router, so the books-grant front, auth and the gates are the router's own)
// @stage-note [BOOKS · REOPEN] POST /api/books/bank/statements/:seq/reopen
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rec-reopen-route.js - the door that re-opens a bank sign-off (lib/bank-rec-reopen is the write). Its own file because routes/books.js may not grow (filesize ratchet).
 * OWNS      the door POST /api/books/bank/statements/:seq/reopen (the write is lib/bank-rec-reopen)
 * FLOW      POST body { account, reason } ──▶ the books router gates (auth · noKey · editor · bankWriter) ──▶ Reopen.reopen in the entity transaction ──▶ { statement, reopened } or the refusal as a problem detail
 * OWNER     cb-finance (the route is signed by cb-api)
 * WHO       bankWriter, the same gate as the sign-off itself: the owner and the in-house accountant. The auditor (and any staff seat) is refused 403 OWNER_ONLY. An adviser firm reaches the door only if middleware/books-grant
 *           lists it in ADVISER_DOORS (a grants decision, not made here): until then the grant front refuses it, the record would still carry grant_id / by_firm.
 * RISK      money + access
 */
const Reopen = require('./bank-rec-reopen');
const mountAnswers = require('./bank-answers-route'); /* GET /bank/answers rides on this mount: routes/books.js may not be touched or grown, and both doors are the bank page's (the router's own gates apply) */

/** POST /bank/statements/:seq/reopen { account, reason } → 201 { reopened: { seq, period_from, period_to, reopened: { by, by_name, by_firm, at, why } } } */
module.exports = function mount(router, deps) {
  mountAnswers(router, { auth: deps.auth, noKey: deps.noKey, on: deps.on, checked: deps.checked, ctx: deps.ctx, withEntity: deps.withEntity, bankAccountOf: deps.bankAccountOf, refusalOf: deps.refusalOf, problem: deps.problem });
  // @does A bank account, a sign-off number and a reason in -> we record that the sign-off was re-opened (who, when, why), the sign-off itself kept -> the re-open.
  router.post('/bank/statements/:seq/reopen', deps.auth, deps.noKey, deps.editor, deps.bankWriter, deps.on, deps.declaresStatuses([503]), ...deps.checked('POST /bank/statements/:seq/reopen'), async (req, res) => {
    try {
      const e = deps.ctx(req), body = req.body || {};
      const reopened = await deps.withEntity(e, async (handle) => Reopen.reopen(handle, e, await deps.bankAccountOf(handle, e, body.account, true), req.params.seq, body.reason, deps.byOf(req), deps.actingOf(req)));
      res.status(201).json({ reopened });
    } catch (err) {
      if (err && err.code === 'BOOKS_NOT_MIGRATED') return deps.problem(req, res, { status: 503, code: err.code, detail: err.message, legacy: { code: err.code, error: err.message, message: err.message } });
      deps.problem(req, res, deps.refusalOf(err, req));
    }
  });
};
