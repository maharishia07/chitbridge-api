'use strict';
// routes/shop-days.js — the shop's own days: GET, POST, DELETE /api/shop-days (REQ-SHOP-HOLIDAYS).
// OWNER     cb-finance (the rule), cb-api (the contract)
// RISK      plain
// OWNS      the three doors of the shop's own list of holidays, closed, busy and special days.
// CALLED BY server.js (mounted at /api/shop-days), web public/app/shop-days-part.js.
// FLOW      auth → noKey → (writes) owner → schema check → lib/shop-days under the shop's RLS. A firm's or auditor's seat has no door here yet (cb-security first).
// CARD      16-finance/bank-reconciliation-and-bank-rail
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { withEntity } = require('../db');
const { problem } = require('../lib/problem');
const shopDays = require('../lib/shop-days');
const owner = require('../lib/owner');
const contract = require('../lib/shop-days-contract');
const { declaresStatuses } = require('../lib/contract-kit');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ownerGate = owner.gate('Only the owner may change the list of days.');

function noKey(req, res, next) {
  if (!req.api_key) return next();
  return problem(req, res, { status: 403, code: 'SIGN_IN_FOR_LEDGER', detail: 'Sign in to see the list of days.' });
}

function failed(req, res, err) {
  require('../lib/logger').error('shop days failed', { code: (err && err.code) || null });
  problem(req, res, { status: 500, code: 'INTERNAL', detail: 'Something went wrong on our side. Nothing was changed.' });
}

// @does The signed-in business -> we read its own list of days -> the entries, or that the list is not kept yet.
router.get('/', auth, noKey, ...contract.checked('GET /'), async (req, res) => {
  try {
    res.json(await shopDays.list(withEntity, auth.entityOf(req)));
  } catch (err) {
    failed(req, res, err);
  }
});

// @does A date, a name, a kind and every-year from the owner -> we clean and keep the day once -> the entry, and whether it was new.
router.post('/', auth, noKey, ownerGate, declaresStatuses([409, 503]), ...contract.checked('POST /'), async (req, res) => {
  try {
    const out = await shopDays.addDay(withEntity, auth.entityOf(req), req.body, req.identity.identity_id);
    if (out.refused) return problem(req, res, out.refused);
    res.json(out);
  } catch (err) {
    failed(req, res, err);
  }
});

// @does One entry of the owner's list -> we take it off -> removed, or that there is no such day.
router.delete('/:id', auth, noKey, ownerGate, ...contract.checked('DELETE /:id'), async (req, res) => {
  try {
    const id = String(req.params.id);
    const removed = UUID.test(id) && (await shopDays.remove(withEntity, auth.entityOf(req), id, req.identity.identity_id));
    if (!removed) return problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'No such day in your list.' });
    res.json({ removed: true });
  } catch (err) {
    failed(req, res, err);
  }
});

router.openapi = { paths: contract.pathsOf() };
module.exports = router;
