// @stage tested
// @stage-note [BOOKS · PAY] The door that says whom money already paid on a pay run was for.
'use strict';
// CARD  17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
/**
 * routes/books-pay-runs.js - GET /api/books/pay-runs · POST /api/books/pay-runs/:run_id/money
 * OWNS      the two routes, their gates and their answers
 * CALLED BY server.js (mounted beside routes/books.js at /api/books)
 * FLOW      both ask the pay seat (else 403). GET: a page of past runs with each person's figures, never kept by a cache, the read logged without a name or a figure (lib/pay-run-list)
 *           POST: an unknown or foreign run is the same 404 · rows only, no entry (lib/pay-run-people name)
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
const noStore = require('../middleware/no-store-signed-in'); /* the pay of a person is never kept by a browser or a shared cache */
const pageLimit = require('../lib/page-limit');
const logger = require('../lib/logger');
const PayRuns = require('../lib/pay-run-list');
const { textOf, refusedText } = require('../lib/input-hygiene');
const PAGE_DEFAULT = 12, PAGE_MAX = 50; /* runs on a page */

/* two moneys on a run is answered as the code is registered (docs/error-codes.json, lib/money: 409); the books' general rule would say 422. Every other refusal is the books' own */
const refusalHere = (failure, req) => (failure && failure.code === 'MONEY_CURRENCY_MISMATCH' ? { status: 409, code: failure.code, detail: failure.message, legacy: { error: failure.message, message: failure.message } } : refusalOf(failure, req));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const paySeat = People.doorGate; /* the pay seat (lib/pay-details), held inside the business: named for the seat matrix */

// @does Which page, and if wanted which person in -> we read the past pay runs and what each person on them has been paid and is still to be paid -> the runs, newest first (owner or the shop's accountant).
router.get('/pay-runs', auth, noKey, on, paySeat, noStore, ...checked('GET /pay-runs'), async (req, res) => {
  try {
    const page = { limit: pageLimit.limitOf(req.query.limit, PAGE_DEFAULT, PAGE_MAX), page: pageLimit.pageOf(req.query.page) };
    const person = textOf(req.query.person, { field: 'person' }).toLowerCase(); /* one person's runs; none = everybody's. The pay seat decides who may ask at all */
    if (person && !UUID.test(person)) throw refusedText('Send person as the id of a person.', 'person');
    const out = await withEntity(ctx(req), (handle) => PayRuns.list(handle, ctx(req), req.books, { page: page.page, limit: page.limit, offset: (page.page - 1) * page.limit, person: person || null }));
    logger.info('pay runs read', { event: 'pay_runs_read', request_id: req.id || null, actor: (req.identity && req.identity.identity_id) || null, runs: out.runs.length }); /* who read, never whom or how much */
    res.json({ currency: BooksLib.curOf(req.books), runs: out.runs, total: out.total, page: page.page, limit: page.limit });
  } catch (failure) {
    problem(req, res, refusalHere(failure, req));
  }
});

// @does A pay run, a payment already made and who it paid in -> we keep the money against each person -> ok (owner or the shop's accountant).
router.post('/pay-runs/:run_id/money', auth, noKey, ownerOrAccountant, onceOnly, on, paySeat, ...checked('POST /pay-runs/:run_id/money'), async (req, res) => {
  try {
    const runId = String(req.params.run_id).toLowerCase();
    if (!UUID.test(runId)) throw People.notFound(); /* the same 404 as a run that is not there */
    const role = require('../lib/wages-owed').rolesOf(BooksLib.packOf(req.books)).wages_payable_minor;
    const out = await withEntity(ctx(req), (handle) => People.name(handle, ctx(req), runId, req.body || {}, { currency: BooksLib.curOf(req.books), role, key: req.headers['idempotency-key'] }));
    res.json({ ok: out.ok, duplicate: out.duplicate });
  } catch (failure) {
    problem(req, res, refusalHere(failure, req));
  }
});

module.exports = router;
