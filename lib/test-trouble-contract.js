/*
 * lib/test-trouble-contract.js — what the trouble maker's two doors take and answer
 * OWNER     cb-security
 * RISK      security
 * OWNS      the contract of GET /api/test/trouble (routes/test-trouble.js): may the page load the trouble maker?
 * CALLED BY routes/test-trouble.js → tools/api-register.cjs · tools/api-contract-tests.cjs.
 * FLOW      routes/test-trouble checked(route) ──▶ contractOf ──▶ the input read before the handler, the answer closed; the published operation
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const { contractOf, object } = require('./contract-kit');

const TEST_TROUBLE = contractOf({
  mount: '/api/test',
  routes: {
    'GET /trouble': {
      summary: 'May this page try trouble on purpose? Yes only on a test server, in a shop marked for tests; everywhere else the door is not there (404)',
      inline: [404],
      says: 'a test server and a test shop',
      out: object(['ok'], { ok: { type: 'boolean' } }, true)
    },
    'POST /trouble/count': {
      summary: 'After a run with trouble: of these bank lines, how many are in the books, and how many twice (the same lock as GET /trouble)',
      body: ['refs'],
      required: ['refs'],
      rules: { additionalProperties: false },
      inline: [404, 422, 429],
      says: 'the count read from the books',
      out: object(['books', 'twice'], { books: { type: 'integer' }, twice: { type: 'integer' } }, true)
    }
  },
  gateStatus: {}
});

module.exports = { TEST_TROUBLE };
