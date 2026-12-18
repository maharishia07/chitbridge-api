// @guard
'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
/**
 * tests/error-defence-proofs2-1218.test.cjs — MORE CODES NO ROUTE REACHES, EACH RAISED BY ITS OWN FUNCTION (error capture, lane error-capture-1218b; ATHI-DECISIONS item 8). Companion of error-defence-proofs-1218.test.cjs.
 *   ATTACHMENT_NOT_ENTRY_SEAT: lib/books-evidence-attach put() refuses a device key before it reads the file or the database (403, the code in the body).
 * It goes red when: the seat check stops refusing a key, or its code or status changes.
 * CARD      28-platform-and-operations/api-standard
 */
const assert = require('assert');
let n = 0;
(async () => {
  const attach = require('../lib/books-evidence-attach');
  const answer = await attach.put({ api_key: { jti: 'k' }, headers: {} }, '00000000-0000-4000-8000-000000000001', { entry_id: 'x' });
  assert.ok(answer && answer.refuse, 'a refusal came back'); n++;
  assert.strictEqual(answer.refuse.status, 403); n++;
  assert.ok(JSON.stringify(answer.refuse).includes('ATTACHMENT_NOT_ENTRY_SEAT'), 'the code is in the refusal: ' + JSON.stringify(answer.refuse)); n++;
  assert.strictEqual(attach.mayAttach({ api_key: {}, headers: {} }), false); n++;
  console.log(n + ' passed, 0 failed');
})().catch((error) => { console.log('FAIL ' + (error && error.stack || error)); process.exitCode = 1; });
