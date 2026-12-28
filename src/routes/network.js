/*
 * OWNS      /api/network: the tree of businesses and the edges between them (register · look up · place · subtree · connections · claim · request · approve · decline · close · suspend · resume · disconnect).
 * CALLED BY server.js (app.use('/api/network', ...))
 * FLOW      auth → write switch (gateWrite) → schema check (lib/network-contract.js) → src/services/network.js → res.json | problem(req, res, netFault(e, req))
 *           (API-STANDARD S1: every refusal is a Problem that keeps the keys it always had, frozen in docs/contracts/api-legacy.json)
 * CARD      04-network/connections-and-invitations
 */
const router = require('express').Router();
const network = require('../services/network');
const auth = require('../../middleware/auth'); // require a valid JWT on every network route
const { problem, uuidParam } = require('../../lib/problem'); // API-STANDARD S1: the one error writer; each answer's old body is frozen in docs/contracts/api-legacy.json
const { schemaValidate } = require('../../middleware/validate'); // S9: the request is checked against the route's own schema
const { ownerOnly } = require('../../lib/owner'); // the ONE owner gate: a co-assist (staff, till, AI actor) or a key is refused
const { refuseUnlessPlatform } = require('../../lib/platformroot'); // the ONE platform role (W1-SET): the operator seat, never a new role
const contract = require('../../lib/network-contract'); // the contract (each route's operation) and the words of a refusal
// SECURITY (interim must-fix): cb_entity is DORMANT (2026-06-27 ruling) and these MUTATION routes still take
// authority from the request body (`actingEntityId`) — there is no cb_entity<->identities bridge yet to verify
// that the caller actually owns the entity/edge they are acting on. Until that bridge lands (Track B / ATH-86:
// derive actingEntityId from req.identity + check authority/cascade per op), writes are DISABLED unless
// NETWORK_WRITE_ENABLED=true (dev only). This removes the body-authority exposure in prod without shipping the
// half-built authority model. Reads stay available (auth still required). Full spec: docs/NETWORK-AUTHORITY.md.
/* ⭐ 2026-09-17: the authority half is built (src/services/network.js — the actor comes from the token, per-op rules), so writes
   are ON unless switched off. NETWORK_WRITE_ENABLED=false is the kill switch. */
const WRITES_ENABLED = process.env.NETWORK_WRITE_ENABLED !== 'false';
/** the signed-in business's node — made a root the first time it takes part */
const actorOf = (req) => network.nodeOf(auth.entityOf(req), { ensure: true });
const gateWrite = (req, res, next) => (WRITES_ENABLED ? next() : problem(req, res, { status: 503, ...contract.words.writesOff() }));
/** the schema check of one route (its own operation in lib/network-contract.js) */
const checked = (route) => schemaValidate(contract.network.operationFor(route), contract.schemaOptions.network);
/** NET-48: a connection that names someone who cannot exist is answered "not found" before the database is asked */
const namesOne = (req, res, next) => {
  const refusal = contract.unknownSide(req.body || {});
  return refusal ? problem(req, res, refusal) : next();
};
/** K-1 (API-10, S41): an id in the address that is not a uuid names no row — answered exactly as an unknown uuid: an edge says EDGE_NOT_FOUND, a business says NOT_FOUND (the service's own words), before the database is asked */
router.param(
  'id',
  uuidParam((req) =>
    req.path.startsWith('/connections/') ? { detail: 'edge not found', legacy: { error: 'edge not found', code: 'EDGE_NOT_FOUND' }, code: 'EDGE_NOT_FOUND' } : { detail: 'not found', legacy: { error: 'not found', code: 'NOT_FOUND' } }
  )
);
/** NET-55: deciding on a connection is the business's own act — never a co-assist's or a key's (build and reissue already say the same in network-design) */
const ownerDecides = ownerOnly('Only the business owner can decide on a connection. Sign in as the business itself.');
/** asking to connect is the business's own act too (a firm's staff or a key must not ask 150 shops in the firm's name) */
const ownerAsks = ownerOnly('Only the business owner can ask to connect. Sign in as the business itself.');
/** answer(work) → the route handler: the work's result as JSON, or its refusal as a Problem */
const answer = (work) => async (req, res) => {
  try {
    res.json(await work(req));
  } catch (e) {
    // C3: deliberate service errors (err(status,msg,code)) carry a safe message and keep it; anything else is unexpected —
    // logged server-side with the request id, and the caller gets the generic sentence, never err.message (netFault).
    problem(req, res, contract.netFault(e, req));
  }
};
/** SEC-117 (OWASP API3/API5): a business owned by the PLATFORM may only be registered by the platform seat; any other caller names its own entity or network scope */
const platformScopeOnly = (req, res, next) => ((req.body || {}).ownerScope === 'platform' ? (refuseUnlessPlatform(req, res) ? next() : undefined) : next());
// @does The details of a business to add to the network (signed-in) -> we register it as a node, and a platform-owned one only for the platform seat -> the new network entity, or 403 NOT_PLATFORM.
router.post(
  '/entities',
  auth,
  gateWrite,
  checked('POST /entities'),
  platformScopeOnly,
  answer((req) => network.register(req.body))
);
// @does A bridge id in the query (signed-in) -> we look up that business in the network -> found with its card, or not found.
router.get(
  '/entities/lookup',
  auth,
  checked('GET /entities/lookup'),
  answer(async (req) => {
    const c = await network.lookup(req.query.bridgeId || '');
    return c ? { found: true, entity: c } : { found: false };
  })
);
// @does A network business id in the address (signed-in) -> we mark that listed, still unclaimed business as claimed, only when the caller is the business whose bridge id it carries -> the claimed entity, or the one not-found answer.
router.post(
  '/entities/:id/claim',
  auth,
  gateWrite,
  checked('POST /entities/:id/claim'),
  answer((req) => network.claim(req.params.id, auth.entityOf(req)))
);
/**
 * ⭐⭐ GET /network/place?bridgeId=… — "where do I sit, and what is the whole network?", in ONE round trip.
 *
 * ⚠️ THE CLIENT WAS DOING THIS AS A SEQUENTIAL CHAIN OF FOUR DEPENDENT CALLS: lookup(me) → subtree(me) → read
 * the root out of the path → lookup(root) → subtree(root). Each step needs the previous one's answer, so they
 * cannot be parallelised on the client — and each is a full HTTP round trip.
 *
 * ⚠️ MEASURED 2026-08-18 against production, which is what makes this worth doing rather than tidy:
 *     entities/me                 3986 ms
 *     network-design              1578 ms
 *     network/entities/lookup     2373 ms
 * At those latencies a four-hop chain is 6–10 SECONDS of a screen with nothing on it. Server-side the same work
 * is two cheap queries on one pool with no network in between.
 *
 * ⚠️ IT DISCLOSES NOTHING NEW. Every field here is already reachable by the caller through the exact calls it
 * replaces — this removes trips, not permission checks. `auth` still applies, as on every route in this file.
 */
// @does A bridge id in the query (signed-in) -> we find where the business sits and the whole network above it in one call -> the business, its root and all nodes.
router.get(
  '/place',
  auth,
  checked('GET /place'),
  answer(async (req) => {
    const card = await network.lookup(req.query.bridgeId || '');
    if (!card) return { found: false };
    const business = card.entity || card;
    if (!business || !business.id) return { found: false };

    const actor = await actorOf(req);
    const mine = await network.subtree(business.id, actor);
    const nodes0 = Array.isArray(mine) ? mine : (mine && mine.nodes) || [];

    /* WALK UP. subtree(me) is me AND MY DESCENDANTS, so a leaf gets back only itself — the one view that cannot
     answer "where do I sit?". The path names the root, so resolve that and take ITS subtree: the whole network,
     me included. Exactly the walk the client was making, minus three round trips. */
    const path = (nodes0[0] && nodes0[0].path) || '';
    const rootLabel = path ? String(path).split('.')[0] : '';
    const rootBridge = rootLabel ? rootLabel.replace(/_/g, '-') : '';

    let nodes = nodes0,
      refused = null;
    if (rootBridge && rootBridge !== String(business.bridgeId || business.bridge_id || '')) {
      const rootCard = await network.lookup(rootBridge);
      const root = rootCard && (rootCard.entity || rootCard);
      if (root && root.id) {
        /* ⭐ TOP-CORRECT: a SUSPENDED member is refused the network's tree (network.subtree, NOT_ALLOWED) — its own subtree still answers,
         with the refusal as a code + sentence the screen can branch on, never a 403 that reads like an outage */
        let whole = null;
        try {
          whole = await network.subtree(root.id, actor);
        } catch (e) {
          if (e.code !== 'NOT_ALLOWED') throw e;
          refused = { code: e.code, message: e.message };
        }
        const wholeNodes = Array.isArray(whole) ? whole : (whole && whole.nodes) || null;
        if (wholeNodes && wholeNodes.length) nodes = wholeNodes;
      }
    }
    return Object.assign({ found: true, entity: business, rootBridge, nodes }, refused ? { refused } : {});
  })
);

/* ⚠️ every write and scoped read acts AS the signed-in business — anything in the body that claims to be the actor is ignored */
// @does A business id in the address (signed-in) -> we read that business and the ones below it, as the caller may see them -> the branch of the network.
router.get(
  '/entities/:id/subtree',
  auth,
  checked('GET /entities/:id/subtree'),
  answer(async (req) => network.subtree(req.params.id, await actorOf(req)))
);
// @does A business id in the address (signed-in) -> we read its connections as the caller may see them -> the connections.
router.get(
  '/entities/:id/connections',
  auth,
  checked('GET /entities/:id/connections'),
  answer(async (req) => network.connections(req.params.id, await actorOf(req)))
);
// @does Two sides of a connection (signed-in) -> we raise a connection request between those businesses -> the new connection.
router.post(
  '/connections',
  auth,
  ownerAsks,
  ...require('../../lib/own-limiters').askLimiters(),
  gateWrite,
  checked('POST /connections'),
  namesOne,
  answer(async (req) => {
    const b = req.body || {};
    const out = await network.requestConnect(
      { parentId: b.parentId, parentHandle: b.parentHandle, childId: b.childId, childBridgeId: b.childBridgeId, childHandle: b.childHandle, type: b.type, access: b.access },
      await actorOf(req)
    );
    return network.edgeView(shownTo(_told(out)), network.EDGE_ASKED_KEYS);
  })
);
// @does Nothing in (business owner only) -> we read the requests to connect that wait for this business and the ones it asked, a firm always the parent -> { to_me, by_me }.
router.get(
  '/asks',
  auth,
  ownerDecides,
  answer((req) => require('../../lib/connect-asks').asksOf(auth.entityOf(req)))
);
// @does A business address in the body (business owner only) -> we send ONE fixed e-mail inviting a firm that is not on ChitBridge, capped, and say whether it was delivered -> { sent, delivered, message }, nothing connects.
router.post(
  '/firm-invites',
  auth,
  ownerAsks,
  gateWrite,
  checked('POST /firm-invites'),
  answer((req) => require('../../lib/firm-invite').sendFirmInvite({ entityId: auth.entityOf(req), email: req.body.email }))
);
// @does Nothing in (business owner only) -> we list the e-mail invitations this business sent that still wait (delivered, not cancelled, under 7 days), the address only as a masked hint -> { invites: [{ invite_id, hint, sent_at }] }.
router.get(
  '/firm-invites',
  auth,
  ownerDecides,
  checked('GET /firm-invites'),
  answer((req) => require('../../lib/firm-invite').waitingInvites(auth.entityOf(req)))
);
// @does An invitation id in the address (business owner only) -> we take that invitation off this business's list (the row stays and still counts toward the caps; the e-mail is not recalled) -> { cancelled, message }; another business's id answers 404.
router.post(
  '/firm-invites/:id/cancel',
  auth,
  ownerAsks,
  gateWrite,
  checked('POST /firm-invites/:id/cancel'),
  answer((req) => require('../../lib/firm-invite').cancelInvite({ entityId: auth.entityOf(req), inviteId: req.params.id }))
);
/* column rate_limited: the five decisions on a connection share ONE budget per business (a firm approving its 150 clients takes three minutes at most); it stands after the gates and the schema, so a refused call spends nothing */
const decisionLimiter = require('../../lib/rate-limit').namedLimiter({ name: 'network-connection-decisions', perMin: 60, env: 'NETWORK_DECIDE_PER_MIN', by: 'business', message: 'Too many changes to connections in a short time. Try again in a minute.' });
// @does A connection id in the address (business owner only) -> we approve that requested connection -> the connection now live.
router.post(
  '/connections/:id/approve',
  auth,
  ownerDecides,
  gateWrite,
  checked('POST /connections/:id/approve'),
  decisionLimiter,
  answer(async (req) => _answer(await network.approve({ edgeId: req.params.id }, await actorOf(req))))
);
// @does A connection id in the address (business owner only) -> we decline that requested connection -> the connection as declined.
router.post(
  '/connections/:id/decline',
  auth,
  ownerDecides,
  gateWrite,
  checked('POST /connections/:id/decline'),
  decisionLimiter,
  answer(async (req) => {
    const edge = await network.decline({ edgeId: req.params.id }, await actorOf(req));
    /* the firm taking its own access ask back (the one who asked is the one who said no) is told no more than before */
    return _answer(String(edge.requested_by) === String(edge.approved_by) ? shownTo(edge) : edge);
  })
);
// @does A connection id in the address (the firm that asked, its owner only) -> we take its refused access request off its list -> the request, still declined.
router.post(
  '/connections/:id/close',
  auth,
  ownerDecides,
  gateWrite,
  checked('POST /connections/:id/close'),
  answer(async (req) => _answer(shownTo(await network.close({ edgeId: req.params.id }, await actorOf(req)))))
);
// @does A connection id in the address (business owner only) -> we pause that connection without ending it -> the connection as suspended.
router.post(
  '/connections/:id/suspend',
  auth,
  ownerDecides,
  gateWrite,
  checked('POST /connections/:id/suspend'),
  decisionLimiter,
  answer(async (req) => _answer(await network.suspend(req.params.id, await actorOf(req))))
);
// @does A connection id in the address (business owner only) -> we turn a suspended connection back on -> the connection as active.
router.post(
  '/connections/:id/resume',
  auth,
  ownerDecides,
  gateWrite,
  checked('POST /connections/:id/resume'),
  decisionLimiter,
  answer(async (req) => _answer(await network.resume(req.params.id, await actorOf(req))))
);
// @does A connection id in the address (business owner only) -> we end that connection -> the connection as ended.
router.post(
  '/connections/:id/disconnect',
  auth,
  ownerDecides,
  gateWrite,
  checked('POST /connections/:id/disconnect'),
  decisionLimiter,
  answer(async (req) => _answer(await network.disconnect({ edgeId: req.params.id, settle: !!(req.body || {}).settle, by: auth.entityOf(req) }, await actorOf(req))))
);
/** the answer of an edge route: both sides told, then the named keys only (network.edgeView) */
const _answer = (edge) => network.edgeView(_told(edge));
const { shownTo } = require('../../lib/client-access');
/** ⭐ both businesses on an edge hear that it moved — a store's counters re-read when it joins, is suspended or removed */
function _told(edge) {
  if (!edge || !edge.parent_id) return edge;
  require('../../db')
    .query("select i.identity_id from cb_entity c join identities i on i.bridge_id = c.bridge_id and i.identity_type = 'entity' where c.id = any($1::uuid[])", [
      [edge.parent_id, edge.child_id]
    ])
    .then((reply) =>
      reply.rows.forEach((x) => {
        try {
          require('../../lib/shopchanged').shopChanged(x.identity_id, 'network membership');
        } catch (signalError) {
          require('../../lib/logger').fellBack('network: the shop-changed signal was not sent — the shop sees the change on its next read', signalError);
        }
      })
    )
    .catch((err) => require('../../lib/logger').fellBack('network: the shop-changed read failed — the shop sees the change on its next read', err));
  return edge;
}
router.openapi = { paths: contract.network.pathsOf(), schemas: {} };

module.exports = router;
