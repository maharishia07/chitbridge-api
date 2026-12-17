'use strict';
// CALLED BY routes/books.js (mounted on the books router, so the books-grant front, auth and the gates are the router's own)
// @stage-note [BOOKS · PAYEE MEMORY] GET and POST /api/books/bank/rules
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-rules-route.js - the doors of a book's payee rules (lib/bank-rules is the read and the write). Its own file because routes/books.js may not grow (filesize ratchet).
 * OWNS      GET /api/books/bank/rules[?page&limit] · POST /api/books/bank/rules { rules: [{ act, side, key, answer?, pack?, max_minor? }] }
 * FLOW      GET ──▶ the books router gates (auth · noKey · on · cost-blind stop) ──▶ Rules.read in the entity transaction ──▶ { kept, rules, total, page, limit }
 *           POST ──▶ the gates (auth · noKey · editor · bankWriter · on) ──▶ Rules.write in the entity transaction ──▶ 201 { rules, written }
 * WHO       the write is the bank page's own (bankWriter: the owner and the in-house accountant; an adviser firm only under a live posting grant, middleware/books-grant ADVISER_BANK_WRITES), the read is the owner and an adviser firm; an auditor reads no rules
 * RLS       every row carries the entity_id of the session: another book's rules never appear, for the same adviser on the same device either
 * OWNER     cb-finance (the routes are signed by cb-api)
 * RISK      money (the answer a later line is proposed with; nothing is posted by a rule)
 */
const Rules = require('./bank-rules');

/** mounts the two doors on the books router with the router's own gates (deps); the read and the write are lib/bank-rules */
module.exports = function mount(router, deps) {
  // @does A page and limit in -> we read this book's live payee rules, newest answer per payee -> the rules (a read; the device only caches them).
  router.get('/bank/rules', deps.auth, deps.noKey, deps.on, deps.declaresStatuses([422, 503]), ...deps.checked('GET /bank/rules'), async (req, res) => {
    try {
      const e = deps.ctx(req);
      if (await deps.costBlindStops(req, res, e)) return; // a seat that may not see costs does not see the ledgers a rule puts lines in
      res.json(await deps.withEntity(e, (handle) => Rules.read(handle, e, req.query)));
    } catch (err) {
      deps.problem(req, res, deps.refusalOf(err, req));
    }
  });
  // @does Rules (teach, off, on, forget) in -> we append them to this book's insert-only log, who and when set by the server -> the rules those payees now hold (editors).
  router.post('/bank/rules', deps.auth, deps.noKey, deps.editor, deps.bankWriter, deps.on, deps.declaresStatuses([503]), ...deps.checked('POST /bank/rules'), async (req, res) => {
    try {
      const e = deps.ctx(req);
      const done = await deps.withEntity(e, (handle) => Rules.write(handle, e, req.body, deps.byOf(req), deps.actingOf(req)));
      res.status(201).json(done);
    } catch (err) {
      if (err && err.code === 'BOOKS_NOT_MIGRATED') return deps.problem(req, res, { status: 503, code: err.code, detail: err.message, legacy: { code: err.code, error: err.message, message: err.message } });
      deps.problem(req, res, deps.refusalOf(err, req));
    }
  });
};
