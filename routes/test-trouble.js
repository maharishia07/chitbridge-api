/**
 * routes/test-trouble.js — the server's lock on the trouble maker (web app/trouble-maker.js): the page loads it only when this answers 200.
 * OWNER     cb-security
 * RISK      security
 * OWNS      POST /api/test/trouble/count { refs, at most 5000 } → { books, twice } (read from the books; changes nothing; 30 a minute a business) · GET /api/test/trouble → { ok: true } when lib/fault-switch postureIsTest() AND the signed-in shop is marked is_test (b246); else 404, the words of a door that is not there
 * CALLED BY server.js (app.use('/api/test')) · web app/trouble-door.js
 * FLOW      auth → live posture: 404 before any read → the shop's is_test → 200 | 404. It changes nothing and reads nothing else.
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const express = require('express');
const auth = require('../middleware/auth');
const { query, withEntity } = require('../db');
const { bankRefIn } = require('../lib/bank-source-ref');
const { problem } = require('../lib/problem');
const { namedLimiter } = require('../lib/rate-limit');
const { postureIsTest } = require('../lib/fault-switch');
const { boundRead } = require('../lib/bound-read');
const { TEST_TROUBLE: contract } = require('../lib/test-trouble-contract');

const router = express.Router();
const MAX_REFS = 5000; /* one count takes at most as many lines as the books give marks for in one ask (lib/bank-rec-log MAX_LOG) */
const countLimiter = namedLimiter({ name: 'test-trouble-count', perMin: 30, env: 'TEST_TROUBLE_PER_MIN', by: 'business', message: 'Count again in a minute.' });
const notThere = (req, res) => problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'Not found.', legacy: { error: 'Not found' } });

/** true only on a test server, for a shop marked for tests; the live posture reads nothing */
async function open(req) {
  if (!postureIsTest()) return false;
  const shop = auth.entityOf(req);
  const found = await boundRead(query, shop, 'SELECT is_test FROM identities WHERE identity_id = $1', [shop]); /* SEC-185: read under the shop's own binding */
  return !!(found.rows[0] && found.rows[0].is_test === true);
}

/** the lock, before any check of the input: a locked door answers one thing, whatever is sent */
async function lock(req, res, next) {
  try {
    return (await open(req)) ? next() : notThere(req, res);
  } catch (failure) {
    return next(failure);
  }
}

const troubleDoor = (req, res) => res.json({ ok: true });

/** the live entries (not reversed, not reversals) that came from a bank line, with the three places the line's ref is kept */
const FROM_BANK = `SELECT je.source_ref, bp.client_ref AS pay_ref, ch.business_json ->> 'bank_line' AS chit_ref
  FROM journal_entry je
  LEFT JOIN books_payment bp ON bp.entity_id = je.entity_id AND je.source_ref = 'pay:' || bp.payment_id::text
  LEFT JOIN chit_header ch ON ch.entity_id = je.entity_id AND je.source_ref = 'chit:' || ch.chit_id::text
 WHERE je.entity_id = $1 AND je.reverses_entry_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.entity_id = je.entity_id AND r.reverses_entry_id = je.entry_id)
   AND (je.source_ref LIKE '%bank:%' OR bp.client_ref LIKE 'bank:%' OR ch.business_json ->> 'bank_line' IS NOT NULL)`;

/** of the asked refs: how many have an entry, how many have more than one */
function countRefs(rows, refs) {
  const asked = new Set((Array.isArray(refs) ? refs : []).map(String));
  const seen = new Map();
  for (const row of rows) {
    const ref = row.chit_ref || bankRefIn(row.source_ref, row.pay_ref);
    if (asked.has(ref)) seen.set(ref, (seen.get(ref) || 0) + 1);
  }
  return { books: seen.size, twice: [...seen.values()].filter((n) => n > 1).length };
}

/** how many of the sent bank line refs this shop has in its books, and how many of them more than once */
async function troubleCount(req, res, next) {
  try {
    const refs = req.body && req.body.refs;
    if (Array.isArray(refs) && refs.length > MAX_REFS) return problem(req, res, { status: 422, code: 'INVALID_INPUT', detail: 'At most ' + MAX_REFS + ' bank lines can be counted at once. Count a smaller run.' });
    const entity = auth.entityOf(req);
    const found = await withEntity(entity, (db) => db.query(FROM_BANK, [entity]));
    return res.json(countRefs(found.rows, refs));
  } catch (failure) {
    return next(failure);
  }
}

// @does Nothing in -> only on a test server, for a shop marked for tests -> ok true, else 404.
router.get('/trouble', auth, lock, ...contract.checked('GET /trouble'), troubleDoor);
// @does A list of bank line refs in -> the same lock -> how many of them are in the books and how many twice.
router.post('/trouble/count', auth, lock, ...contract.checked('POST /trouble/count'), countLimiter, troubleCount);

router.openapi = { paths: contract.pathsOf(), schemas: {} };
module.exports = router;
