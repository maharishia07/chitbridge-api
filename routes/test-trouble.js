/**
 * routes/test-trouble.js — the server's lock on the trouble maker (web app/trouble-maker.js): the page loads it only when this answers 200.
 * OWNER     cb-security
 * RISK      security
 * OWNS      GET /api/test/trouble → { ok: true } when lib/fault-switch postureIsTest() AND the signed-in shop is marked is_test (b246); else 404, the words of a door that is not there
 * CALLED BY server.js (app.use('/api/test')) · web app/trouble-door.js
 * FLOW      auth → live posture: 404 before any read → the shop's is_test → 200 | 404. It changes nothing and reads nothing else.
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const express = require('express');
const auth = require('../middleware/auth');
const { query } = require('../db');
const { problem } = require('../lib/problem');
const { postureIsTest } = require('../lib/fault-switch');
const { TEST_TROUBLE: contract } = require('../lib/test-trouble-contract');

const router = express.Router();
const notThere = (req, res) => problem(req, res, { status: 404, code: 'NOT_FOUND', detail: 'Not found.', legacy: { error: 'Not found' } });

async function troubleDoor(req, res, next) {
  try {
    if (!postureIsTest()) return notThere(req, res);
    const found = await query('SELECT is_test FROM identities WHERE identity_id = $1', [auth.entityOf(req)]);
    if (!(found.rows[0] && found.rows[0].is_test === true)) return notThere(req, res);
    return res.json({ ok: true });
  } catch (failure) {
    return next(failure);
  }
}

// @does Nothing in -> only on a test server, for a shop marked for tests -> ok true, else 404.
router.get('/trouble', auth, ...contract.checked('GET /trouble'), troubleDoor);

router.troubleDoor = troubleDoor;
router.openapi = { paths: contract.pathsOf(), schemas: {} };
module.exports = router;
