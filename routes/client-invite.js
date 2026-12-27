'use strict';
// OWNS      /api/client-invite: the client's side of "add a client" (NET-131), with no sign-in: open, ask for a code, look, yes, "I did not ask for this".
// CALLED BY server.js (mounted at /api/client-invite, behind its own per-address limit), the public page the letter's link opens.
// FLOW      POST only, the token in the body → schema check → lib/client-draft-client → the answer; only this feature's own refusals are repeated, anything else is one plain sentence
// CARD      04-network/connections-and-invitations
const express = require('express');
const router = express.Router();
const client = require('../lib/client-draft-client');
const contract = require('../lib/client-draft-contract').client;
const { answerRefusal } = require('../lib/client-draft-refusal');

const answer = (work) => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await work(req.body || {}, req));
  } catch (err) {
    answerRefusal(req, res, err);
  }
};
const contextOf = (req) => ({ ip: req.ip, user_agent: req.get('user-agent') || null, locale: null });

// @does The link's token -> we read the draft it names; nothing is written -> the two names.
router.post('/open', ...contract.checked('POST /open'), answer((body) => client.open(body.token)));
// @does The link's token -> we make a code and send it to the invitation's own address -> that a code is on its way.
router.post('/code', ...contract.checked('POST /code'), answer((body) => client.askCode(body.token)));
// @does Token and code -> we count the try, then show what was prepared -> the details and the version the yes agrees to.
router.post('/look', ...contract.checked('POST /look'), answer((body) => client.look(body.token, body.code)));
// @does Token, code and the client's choices -> one transaction makes sign-in, business, opening, connection and access -> the new business's id and user id.
router.post('/yes', ...contract.checked('POST /yes'), answer((body, req) => client.yes(body.token, body.code, body, contextOf(req))));
// @does The link's token -> we delete the details, keep the mark that this address said no -> that it is done.
router.post('/no', ...contract.checked('POST /no'), answer((body) => client.no(body.token)));

router.openapi = { paths: contract.pathsOf() };
module.exports = router;
