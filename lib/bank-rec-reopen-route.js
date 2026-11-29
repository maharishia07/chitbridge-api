'use strict';
// CALLED BY routes/books.js (mounted on the books router, so the books-grant front, auth and the gates are the router's own)
// @stage-note [BOOKS · REOPEN] POST /api/books/bank/statements/:seq/reopen
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rec-reopen-route.js - the door that re-opens a bank sign-off (lib/bank-rec-reopen is the write). Its own file because routes/books.js may not grow (filesize ratchet).
 * OWNER     cb-finance (the route is signed by cb-api)
 * WHO       bankWriter, the same gate as the sign-off itself: the owner and the in-house accountant. The auditor (and any staff seat) is refused 403 OWNER_ONLY. An adviser firm reaches the door only if middleware/books-grant
 *           lists it in ADVISER_DOORS (a grants decision, not made here): until then the grant front refuses it, the record would still carry grant_id / by_firm.
 * RISK      money + access
 */
const Reopen = require('./bank-rec-reopen');

/** POST /bank/statements/:seq/reopen { account, reason } → 201 { reopened: { seq, period_from, period_to, reopened: { by, by_name, by_firm, at, why } } } */
module.exports = function mount(router, d) {
  // @does A bank account, a sign-off number and a reason in -> we record that the sign-off was re-opened (who, when, why), the sign-off itself kept -> the re-open.
  router.post('/bank/statements/:seq/reopen', d.auth, d.noKey, d.editor, d.bankWriter, d.on, d.declaresStatuses([503]), ...d.checked('POST /bank/statements/:seq/reopen'), async (req, res) => {
    try {
      const e = d.ctx(req), body = req.body || {};
      const reopened = await d.withEntity(e, async (handle) => Reopen.reopen(handle, e, await d.bankAccountOf(handle, e, body.account, true), req.params.seq, body.reason, d.byOf(req), d.actingOf(req)));
      res.status(201).json({ reopened });
    } catch (err) {
      if (err && err.code === 'BOOKS_NOT_MIGRATED') return d.problem(req, res, { status: 503, code: err.code, detail: err.message, legacy: { code: err.code, error: err.message, message: err.message } });
      d.problem(req, res, d.refusalOf(err, req));
    }
  });
};
