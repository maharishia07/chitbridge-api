// @guard
'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
/**
 * tests/error-tested-shared-1218.test.cjs — CODES RAISED IN SHARED HELPERS, EACH DRIVEN THROUGH ITS OWN FUNCTION (error capture, lane error-capture-1218b, whole-product cell; mark `tested` in docs/error-code-marks.json).
 *   DUES_UNKNOWN (crm mustHaveNoDues: the dues could not be read, so the party is not removed; HAS_DUES beside it)
 *   ACTION_REVIEWER_NOT_NAMED (books-action refuseUnlessNamedOfGrant: a firm's own sign-in cannot review) · BUSINESS_STATUS_UNREAD (business-status businessEnded: the status read fails, so no door opens and the fault is ours)
 * It goes red when: either check stops refusing, or its code or status changes.
 * CARD      28-platform-and-operations/api-standard
 */
const assert = require('assert');
let n = 0;
(async () => {
  const action = require('../lib/books-action');
  await assert.rejects(() => action.refuseUnlessNamedOfGrant({ grant_id: 'g1', named: false }, { grant_id: 'g1' }), (e) => e.code === 'ACTION_REVIEWER_NOT_NAMED' && e.status === 403); n++;
  await action.refuseUnlessNamedOfGrant({ grant_id: 'g1', named: true }, { grant_id: 'g1' }); n++;

  const status = require('../lib/business-status');
  await assert.rejects(() => status.businessEnded('00000000-0000-4000-8000-0000000000b1', async () => { throw new Error('db down'); }), (e) => e.code === 'BUSINESS_STATUS_UNREAD'); n++;
  const crm = require('../lib/crm');
  assert.throws(() => crm.mustHaveNoDues({ unknown: true }), (e) => e.code === 'DUES_UNKNOWN' && e.status === 409); n++;
  assert.throws(() => crm.mustHaveNoDues({ open_side: 'customer' }), (e) => e.code === 'HAS_DUES' && e.status === 409); n++;
  crm.mustHaveNoDues({}); crm.mustHaveNoDues(null); n++;
  console.log(n + ' passed, 0 failed');
})().catch((error) => { console.log('FAIL ' + (error && error.stack || error)); process.exitCode = 1; });
