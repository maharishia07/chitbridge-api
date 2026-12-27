'use strict';
// OWNS      /api/client-drafts: the firm's side of "add a client" (NET-131): its own drafts, saved, sent and cancelled.
// CALLED BY server.js (mounted at /api/client-drafts), the firm's "Add a client" screen (cb-network).
// FLOW      auth → ownerOnly (the firm's own owner, never a key) → schema check (lib/client-draft-contract) → lib/client-draft → the answer
// CARD      04-network/connections-and-invitations
const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const { problem } = require('../lib/problem');
const { ownerOnly } = require('../lib/owner');
const drafts = require('../lib/client-draft');
const contract = require('../lib/client-draft-contract').firm;
const { answerRefusal } = require('../lib/client-draft-refusal');

const firmOf = (req) => auth.entityOf(req);
const owner = ownerOnly('Only the owner of the practice may add a client.');
function noKey(req, res, next) {
  if (!req.api_key) return next();
  const words = 'Sign in as the owner to add a client.';
  return problem(req, res, { status: 403, code: 'CLIENT_DRAFT_SIGN_IN', detail: words, legacy: { error: words, message: words } });
}
const answer = (work, ok) => async (req, res) => {
  try {
    res.status(ok || 200).json(await work(req));
  } catch (err) {
    answerRefusal(req, res, err);
  }
};

// @does Nothing in -> we list the firm's own drafts of new clients -> the drafts and whether this firm may send.
router.get('/', auth, noKey, owner, ...contract.checked('GET /'), answer((req) => drafts.list(firmOf(req))));
// @does A country in the query -> we list the accounts an opening balance may be typed against -> the accounts.
router.get('/ledgers', auth, noKey, owner, ...contract.checked('GET /ledgers'), answer((req) => drafts.ledgers(String(req.query.country || 'AU').toUpperCase())));
// @does A new client's details and the permission tick in the body -> we save a draft; no business is made and nothing is sent -> the draft.
router.post('/', auth, noKey, owner, ...contract.checked('POST /'), answer((req) => drafts.save(firmOf(req), req.identity.identity_id, req.body), 201));
// @does A draft id and its details -> we change the draft and end any letter already sent -> the draft.
router.put('/:id', auth, noKey, owner, ...contract.checked('PUT /:id'), answer((req) => drafts.save(firmOf(req), req.identity.identity_id, req.body, req.params.id)));
// @does A draft id and the version on screen -> we send the invitation, capped, for a firm that is switched on -> the draft as Sent.
router.post('/:id/send', auth, noKey, owner, ...contract.checked('POST /:id/send'), answer((req) => drafts.send(firmOf(req), req.params.id, { version: req.body.version })));
// @does A draft id -> we cancel it and its link -> the draft as cancelled.
router.post('/:id/cancel', auth, noKey, owner, ...contract.checked('POST /:id/cancel'), answer((req) => drafts.cancel(firmOf(req), req.params.id)));

router.openapi = { paths: contract.pathsOf() };
module.exports = router;
