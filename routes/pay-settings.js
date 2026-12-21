'use strict';
/**
 * OWNER     cb-people
 * RISK      money
 * OWNS      GET /api/people/pay-settings: the owner's read of the payroll wiring (the pay-run approval setting, the accounts a pay run posts to, the pack version).
 * routes/pay-settings.js — PPL-59. Facts only, nothing written: the flag is changed through the one PATCH /api/entities/policy. A staff seat is refused 403 OWNER_ONLY.
 * FLOW   auth → ownerOnly → lib/pay-settings.read → JSON
 * CARD 17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * CALLED BY server.js (mounted at /api/people/pay-settings, before /api/people)
 */
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { ownerOnly } = require('../lib/owner');
const { problem } = require('../lib/problem');
const { failed, contract } = require('../lib/pay-settings-contract');

// @does Nothing in -> we read the shop's pay-run approval setting, payroll accounts and pack version -> those three facts, for the owner only.
router.get('/', auth, ownerOnly('Only the owner can see the payroll settings.'), ...contract.checked('GET /'), async (req, res) => {
  try {
    res.json(await require('../lib/pay-settings').read(auth.entityOf(req)));
  } catch (err) {
    problem(req, res, failed(err, req));
  }
});

router.openapi = { paths: contract.pathsOf(), schemas: {} }; // S9: the route (lib/pay-settings-contract.js)
module.exports = router;
