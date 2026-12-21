/*
 * lib/pay-settings-contract.js — the contract of GET /api/people/pay-settings (PPL-59).
 * OWNS      the contract of routes/pay-settings.js (GET /api/people/pay-settings, 1 route): its OpenAPI operation (S9) and the one way its fault is worded (failed).
 * CALLED BY routes/pay-settings.js (contract.checked on the route, router.openapi, problem(req, res, failed(e, req))) → tools/api-register.cjs · /api/openapi.json
 * FLOW      operation → schemaValidate(operation) at the route → the register reads router.openapi
 * CARD      17-people-employees-hr-and-payroll/payroll-wage-advances-payslip-pay
 * OWNER     cb-people
 * RISK      money
 */
'use strict';
const { contractOf, object } = require('./contract-kit');
const { internalSpec } = require('./problem');
const { SAFE_SENTENCE } = require('./respond');

/** a fault of ours: the screen's words, nothing of the cause */
const failed = (e, req) => internalSpec(req, e, { error: 'Failed to read the payroll settings', message: SAFE_SENTENCE });

const ROUTES = {
  'GET /': {
    summary: "The owner's payroll wiring: the pay-run approval setting, the accounts a pay run posts to, the pack version",
    gates: ['owner'],
    out: object(['pay_run_owner_approves', 'accounts', 'pack_version'])
  }
};
const contract = contractOf({ mount: '/api/people/pay-settings', routes: ROUTES, gateStatus: { owner: 403 } });

module.exports = { failed, contract, ROUTES };
