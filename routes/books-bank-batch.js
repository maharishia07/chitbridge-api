// @stage tested
// CALLED BY routes/books.js (one mount line)
// @stage-note [BOOKS · BANK] The doors of batch upload.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * routes/books-bank-batch.js - GET /api/books/bank/batches · POST /api/books/bank/batches · POST /api/books/bank/batches/:id/state
 * OWNS      the three routes, their gates and their answers
 * CALLED BY routes/books.js (mounts them on its own router, so this file is a part of it) · app/bank-batch-page.js
 * CALLED BY routes/books.js (mounts them on its own router, so this file is a part of it) · app/bank-batch-page.js
 * FLOW      see: who may read bank statements AND may see costs (else 403 and no number) · start, pause, go on: who may answer bank lines
 * OWNER     cb-finance
 * RISK      money + access
 */
const Batch = require('../lib/bank-batch');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** a batch refusal is answered in its own words; anything else as every books route answers it */
function fail(deps, req, res, failure) {
  if (failure && failure.batch) return deps.problem(req, res, { status: failure.status, code: failure.code, detail: failure.message });
  return deps.problem(req, res, deps.refusalOf(failure, req));
}

/** true when answered: a seat that may not see costs sees no batch, no count and no amount */
const blind = async (deps, req, res, entity) => !deps.isTheAccountant(req) && (await deps.costBlindStops(req, res, entity));

/** @param {object} router  routes/books.js's router  @param {object} deps  routes/books.js's own gates and helpers */
module.exports = function mountBankBatches(router, deps) {
  // @does Nothing in -> every unfinished batch and one page of the finished ones, with each file's five figures -> { on, rows, running }; { on: false } where batch upload is off.
  router.get('/bank/batches', deps.auth, deps.noKey, deps.bankRecordReader, deps.on, ...deps.checked('GET /bank/batches'), async (req, res) => {
    try {
      const entity = deps.ctx(req);
      if (await blind(deps, req, res, entity)) return;
      if (!(await Batch.isOn())) return res.json({ on: false, rows: [], running: 0 });
      res.json(Object.assign({ on: true }, await deps.withEntity(entity, (handle) => Batch.list(handle, entity, req.query))));
    } catch (failure) {
      fail(deps, req, res, failure);
    }
  });

  // @does A bank account and a kept statement file in -> the server reads the file and queues its lines; nothing is posted in this answer -> { id, total }.
  router.post('/bank/batches', deps.auth, deps.noKey, deps.editor, deps.bankWriter, deps.onceOnly, deps.on, deps.declaresStatuses([503]), ...deps.checked('POST /bank/batches'), async (req, res) => {
    try {
      const entity = deps.ctx(req);
      if (await deps.costBlindStops(req, res, entity)) return;
      if (!(await Batch.isOn())) throw Batch.refused('Batch upload is not switched on yet. Nothing was started.', 'BOOKS_NOT_MIGRATED', 503);
      res.status(201).json(await Batch.create(req, entity, req.body));
    } catch (failure) {
      fail(deps, req, res, failure);
    }
  });

  // @does A batch id and pause or go in -> the batch stops after the line in hand, or goes on -> { id, state }.
  router.post('/bank/batches/:id/state', deps.auth, deps.noKey, deps.editor, deps.bankWriter, deps.on, ...deps.checked('POST /bank/batches/:id/state'), async (req, res) => {
    try {
      const entity = deps.ctx(req), id = String(req.params.id);
      if (await deps.costBlindStops(req, res, entity)) return;
      if (!UUID.test(id) || !(await Batch.isOn())) return deps.problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'That upload was not found here. Nothing was changed.' });
      res.json(await deps.withEntity(entity, (handle) => Batch.setState(handle, entity, id.toLowerCase(), (req.body || {}).act)));
    } catch (failure) {
      fail(deps, req, res, failure);
    }
  });
};
