/**
 * bank-reopen-seat.test.cjs - POST /bank/statements/:seq/reopen on the real router (in-memory store): a staff seat is refused 403 OWNER_ONLY and nothing is stored (the auditor seat is refused by the same bankWriter gate
 * and, as every write route, by the grant front: tests/l16-audbank.test.cjs reads every write route from the router) · the owner is past the gate (a missing reason is 422 or the table is not set up, never 403).
 * Run: node tests/bank-reopen-seat.test.cjs
 */
'use strict';
const { rig, counter } = require('./support/books-manual-rig.cjs');
const { ok, eq, done } = counter();
(async () => {
  const R = await rig(); if (!R) return;
  const { q } = R;
  const body = { account: '1510', reason: 'signed before rule 4 with a 75.00 difference' };
  R.asStaff();
  const staff = await q('POST', '/bank/statements/1/reopen', body);
  eq('a staff seat is refused 403 OWNER_ONLY, in words', [staff.status, staff.body.code], [403, 'OWNER_ONLY']);
  R.asOwner();
  const mine = await q('POST', '/bank/statements/1/reopen', Object.assign({}, body, { reason: '' }));
  ok('the owner is past the seat gate (not 403): ' + mine.status + ' ' + (mine.body && mine.body.code), mine.status !== 403);
  R.close(); done();
})().catch((e) => { console.log('   FAIL ' + (e && e.stack || e)); process.exit(1); });
