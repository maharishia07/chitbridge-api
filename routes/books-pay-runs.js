// @stage tested
// @stage-note [BOOKS · PAY] The door that says whom money already paid on a pay run was for.
'use strict';
// CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
/**
 * routes/books-pay-runs.js - POST /api/books/pay-runs/:run_id/money
 * OWNS      the route, its gates and its answer
 * CALLED BY server.js (mounted beside routes/books.js at /api/books)
 * FLOW      owner or the shop's accountant, with the pay seat (else 403) · an unknown or foreign run is the same 404 · rows only, no entry (lib/pay-run-people name)
 * OWNER     cb-people
 * RISK      money + access
 */
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { problem } = require('../lib/problem');
const { refusalOf } = require('../lib/books-contract');
const BooksLib = require('../lib/books');
const { withEntity } = require('../db');
const People = require('../lib/pay-run-people');
const { noKey, ownerOrAccountant, on, checked, ctx } = require('./books').gates;
const onceOnly = require('../middleware/idempotency').requireKey();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const paySeat = People.doorGate; /* the pay seat (lib/pay-details), held inside the business: named for the seat matrix */

// @does A pay run, a payment already made and who it paid in -> we keep the money against each person -> ok (owner or the shop's accountant).
router.post('/pay-runs/:run_id/money', auth, noKey, ownerOrAccountant, onceOnly, on, paySeat, ...checked('POST /pay-runs/:run_id/money'), async (req, res) => {
  try {
    const runId = String(req.params.run_id).toLowerCase();
    if (!UUID.test(runId)) throw People.notFound(); /* the same 404 as a run that is not there */
    const role = require('../lib/wages-owed').rolesOf(BooksLib.packOf(req.books)).wages_payable_minor;
    const out = await withEntity(ctx(req), (handle) => People.name(handle, ctx(req), runId, req.body || {}, { currency: BooksLib.curOf(req.books), role, key: req.headers['idempotency-key'] }));
    res.json({ ok: out.ok, duplicate: out.duplicate });
  } catch (failure) {
    problem(req, res, refusalOf(failure, req));
  }
});

module.exports = router;
