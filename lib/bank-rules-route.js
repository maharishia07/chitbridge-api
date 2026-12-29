'use strict';
// CALLED BY routes/books.js (mounted on the books router, so the books-grant front, auth and the gates are the router's own)
// @stage-note [BOOKS · PAYEE MEMORY] GET /api/books/bank/rules
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules-route.js - the read door of a book's payee rules (lib/bank-rules is the read and the write). Its own file because routes/books.js may not grow (filesize ratchet).
 * OWNS      GET /api/books/bank/rules[?page&limit] (the write is lib/bank-rules-save-route)
 * FLOW      GET ──▶ the books router gates (auth · noKey · on · cost-blind stop) ──▶ Rules.read in the entity transaction ──▶ { kept, rules, total, page, limit }
 * WHO       the owner and an adviser firm read; staff behind the cost-blind stop; an auditor reads no rules
 * RLS       every row carries the entity_id of the session: another book's rules never appear, for the same adviser on the same device either
 * OWNER     cb-finance (the routes are signed by cb-api)
 * RISK      money (the answer a later line is proposed with; nothing is posted by a rule)
 */
const Rules = require('./bank-rules');
const General = require('./bank-rules-general');

/** mounts the two doors on the books router with the router's own gates (deps); the read and the write are lib/bank-rules */
module.exports = function mount(router, deps) {
  // @does A page and limit in -> we read this book's live payee rules, newest answer per payee -> the rules (a read; the device only caches them).
  router.get('/bank/rules', deps.auth, deps.noKey, deps.bankRecordReader, deps.on, deps.declaresStatuses([422, 503]), ...deps.checked('GET /bank/rules'), async (req, res) => {
    try {
      const e = deps.ctx(req);
      if (await deps.costBlindStops(req, res, e)) return; // a seat that may not see costs does not see the ledgers a rule puts lines in
      const kept = await deps.withEntity(e, (handle) => Rules.read(handle, e, req.query));
      const seat = General.seatOf(req);
      res.json(seat ? await General.addTo(kept, e, seat, String(require('./books').packOf(req.books).country || '').toUpperCase()) : kept);
    } catch (err) {
      deps.problem(req, res, deps.refusalOf(err, req));
    }
  });
};
