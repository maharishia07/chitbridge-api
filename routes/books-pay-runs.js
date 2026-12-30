// @stage tested
// CALLED BY routes/books.js (one mount line)
// @stage-note [BOOKS · PAY] The door that says whom money already paid on a pay run was for.
'use strict';
// CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
/**
 * routes/books-pay-runs.js - POST /api/books/pay-runs/:run_id/money
 * OWNS      the route, its gates and its answer
 * CALLED BY routes/books.js (mounts it on its own router, so this file is a part of it)
 * FLOW      owner or the shop's accountant, with the pay seat (else 403) · an unknown or foreign run is the same 404 · rows only, no entry (lib/pay-run-people name)
 * OWNER     cb-people
 * RISK      money + access
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @param {object} router  routes/books.js's router  @param {object} deps  routes/books.js's own gates and helpers */
module.exports = function mountPayRuns(router, deps) {
  const People = require('../lib/pay-run-people');
  // @does A pay run, a payment already made and who it paid in -> we keep the money against each person -> ok (owner or the shop's accountant).
  router.post('/pay-runs/:run_id/money', deps.auth, deps.noKey, deps.ownerOrAccountant, deps.onceOnly, deps.on, People.doorGate, ...deps.checked('POST /pay-runs/:run_id/money'), async (req, res) => {
    try {
      const runId = String(req.params.run_id).toLowerCase();
      if (!UUID.test(runId)) return deps.problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'Not found' });
      const role = require('../lib/wages-owed').rolesOf(deps.packOf(req.books)).wages_payable_minor;
      const out = await deps.withEntity(deps.ctx(req), (handle) => People.name(handle, deps.ctx(req), runId, req.body || {}, { currency: deps.curOf(req), role, key: req.headers['idempotency-key'] }));
      res.json({ ok: out.ok, duplicate: out.duplicate });
    } catch (failure) {
      deps.problem(req, res, deps.refusalOf(failure, req));
    }
  });
};
