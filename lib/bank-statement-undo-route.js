'use strict';
// CALLED BY routes/books.js (one mount line) · tests/bank-statement-undo test file
// @stage-note [BOOKS · BANK · UNDO] POST /bank/statements/:file_id/undo: the one door of lib/bank-statement-undo.undo, in one withEntity transaction (a refusal in the middle rolls every reversal back).
// CARD  16-finance/bank-reconciliation-and-bank-rail
const Undo = require('./bank-statement-undo');
const File = require('./bank-statement-file');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /bank/statements/:file_id/undo { entry_ids: [the entries the person saw], reason } → 200 { ok, file_id, reversed: [{ entry_no, reversed_by }], words } (owner or accountant, as a sign-off re-open; never an adviser or the auditor) */
module.exports = function mount(router, deps) {
  // @does A kept statement's id, the list of its entries the person saw and a reason in -> we reverse exactly those entries in one go (nothing deleted) and record who undid it -> the reversals.
  router.post('/bank/statements/:file_id/undo', deps.auth, deps.noKey, deps.editor, deps.bankWriter, deps.on, deps.declaresStatuses([503]), ...deps.checked('POST /bank/statements/:file_id/undo'), async (req, res) => {
    try {
      const e = deps.ctx(req), body = req.body || {}, fileId = String(req.params.file_id);
      if (!UUID.test(fileId)) return deps.problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'No such statement.' });
      const acting = deps.actingOf(req);
      const who = Object.assign({ user: deps.byOf(req), name: (req.identity && req.identity.display_name) || null, firm: null, grant_id: null }, acting ? { firm: acting.firm, grant_id: acting.grant_id } : {});
      const out = await deps.withEntity(e, (handle) => Undo.undo(handle, e, fileId.toLowerCase(), body, deps.byOf(req), who));
      res.json(out);
    } catch (err) {
      const box = File.verdictOf(err);
      if (box) return deps.problem(req, res, { status: box.status, code: box.code, detail: box.line, legacy: { code: box.code, error: box.line, message: box.line } });
      deps.problem(req, res, deps.refusalOf(err, req));
    }
  });
};
