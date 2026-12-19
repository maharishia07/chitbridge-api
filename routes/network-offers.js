/**
 * /api/network-offers — A BRAND RELEASES OFFERS TO ITS STORES; A STORE TAKES THEM OR NOT (2026-09-17).
 * The rules and the reasons live in lib/network-offers.js; this file is only the doors.
 *
 *   GET  /api/network-offers                  → { brand: {policy, stores, offers[]}, store: { networks[] } }
 *   PUT  /api/network-offers/policy           { policy: 'opt_in' | 'opt_out' }              (brand)
 *   POST /api/network-offers/:id/release      { at?: iso | 'now', until?: iso }             (brand)
 *   POST /api/network-offers/:id/withdraw     { at?: iso | 'now' }                          (brand)
 *   POST /api/network-offers/:id/choice       { choice: 'in' | 'out' | null }               (store; 404 unless the offer is one GET lists as open to this shop, a clear of an existing record excepted)
 *   POST /api/network-offers/catalogue/publish { source_key, at?: iso | 'now', add?: [item ids], withdraw?: [names], withdraw_at?/restore_at?: { name: [store ids] } } (brand)
 *   POST /api/network-offers/catalogue/cancel  { source_key }                               (brand)
 *   POST /api/network-offers/catalogue/price   { source_key, name, key, choice: use|keep|ok } (store)
 *   The catalogue half lives in lib/network-catalogue.js — a brand SUGGESTS prices, it never sets a store's.
 *
 * ⚠️ SESSION ONLY — a counter key never releases, withdraws or chooses. Those are decisions people take.
 * ⚠️ A release with no time takes effect at the NEXT OPENING. the owner: *"not to change in the middle of the day."* Releasing
 * now is possible, and has to be asked for in so many words.
 */
/* OWNS a brand's network offers: release to the stores, withdraw, what each store holds
 * CALLED BY server.js (mounted under /api/network-offers); the web Offers screens
 * FLOW auth -> session only -> the schema check (lib/network-offers-contract.js) -> the brand's own offer -> release / withdraw at the brand's next opening (its own zone) -> pushToNetwork
 * CARD network-and-trade/network-offers */
'use strict';
const express = require('express');
const log = require('../lib/logger');
const router = express.Router();
const auth = require('../middleware/auth');
const { withEntity, readBatch } = require('../db');
const net = require('../lib/network-offers');
const ncat = require('../lib/network-catalogue');
const membership = require('../lib/network-membership');
const { problem } = require('../lib/problem'); // API-STANDARD S1: the one error writer; each answer's old body is frozen in docs/contracts/api-legacy.json
const { SAID, refusalOf, faultOf, contract } = require('../lib/network-offers-contract'); // the contract (each route's operation) and the words of a refusal
/** every door's catch: a member read that failed answers in its own words (503 + code); anything else a 500 that says nothing of its cause */
const failed = (res, e) => problem(res.req, res, faultOf(e, res.req, membership.READ_FAILED));
/** one refusal in the door's words: the Problem fields beside the old { error, message } */
const refuse = (req, res, refusal) =>
  problem(req, res, { status: refusal.status, code: refusal.code, detail: refusal.message, legacy: { error: refusal.error, message: refusal.message } });

const sessionOnly = (req, res, next) => {
  if (req.api_key)
    return problem(req, res, { status: 403, code: 'SESSION_ONLY', detail: SAID.sessionOnly, legacy: { error: SAID.forbidden, message: SAID.sessionOnly } });
  next();
};

/** NET-91: the brand's policy, release, withdraw and catalogue publish, cancel and price push to or answer every store, so only the brand's owner does them — the one owner gate (lib/owner), never a staff login */
const brandOwnerOnly = require('../lib/owner').ownerOnly('Only the business owner may change network offers and catalogue prices.');

/** the brand's own live offer, or null — nobody releases an offer that is not theirs */
/** the shape of an offer id (36 hex and dashes); the database still has the last word on whether it is a uuid */
const OFFER_ID_SHAPE = /^[0-9a-f-]{36}$/i;
async function ownOffer(entity_id, id) {
  if (!OFFER_ID_SHAPE.test(String(id || ''))) return null;
  const r = await withEntity(entity_id, (db) =>
    db.query(`SELECT definition_id, name, status, current_version FROM definition WHERE entity_id = $1 AND definition_id = $2 AND kind = 'offer'`, [
      entity_id,
      id
    ])
  ).catch(log.orElse('network-offers ownOffer: the read failed — answered with none', { rows: [] }));
  return r.rows[0] || null;
}

/**
 * ⭐ EFF-TRIPS (2026-10-15): THREE TRIPS, NOT 3 + 3 PER BRAND + 2 PER MEMBER. Every read this screen needs is batched (db readBatch):
 *   trip 1 — everything keyed by ME: my identities row (name · flags — read ONCE, it was read three times) · my own offers · my place on the
 *            tree · my roster · my adoptions WITH their source's owner and items (one join) · the brands I have an edge with · my own sources
 *            · my products (only when I author a source — an EXISTS in the statement)
 *   trip 2 — everything keyed by the brands and members found: their identities rows · the brands' catalogue titles · my standing with each
 *            brand · which brands I am IN (membership.isMemberSql)
 *   trip 3 — each brand's released offers, under THAT brand's binding (readBatch's per-statement entity — FORCE RLS on definition)
 * The answer is the same shape, row for row (tests/network-offers-shape.test.cjs). ⚠️ A batch that fails answers membership's 503 + code
 * (the reads used to degrade one by one to "none"; a half-read network is not an answer).
 */
/** trip 1 — everything keyed by ME, in one batch (see the GET's note) */
async function readOwn(batch, me) {
  const [meRow, ownOffers, ownPlace, roster, ado, edged, ownSources, products] = await batch('network offers (own)', [
    { text: 'SELECT display_name, policy_flags FROM identities WHERE identity_id = $1', params: [me] },
    { text: net.OWN_OFFERS_SQL, params: [me] },
    { text: net.OWN_PLACE_SQL, params: [me] },
    { text: membership.ROSTER_SQL, params: [me] },
    /* the networks THIS shop belongs to, read from its own adoptions — with each source's owner and items in the same statement */
    {
      text: `SELECT a.source_key, a.commercials, s.owner_entity_id, s.items FROM catalogue_adoption a LEFT JOIN catalogue_source s ON s.source_key = a.source_key
              WHERE a.entity_id = $1 AND a.visible = true`,
      params: [me]
    },
    /* ⭐ every brand this store has a commercial edge with — invited, ASKED (NET-SRV1 G1: a store sees the request it sent even to a
       brand whose catalogue it does not sell yet), in or suspended — so standing() below is asked about all of them, never guessed */
    {
      text: `SELECT DISTINCT i.identity_id::text AS brand_id
               FROM identities mi JOIN cb_entity mc ON mc.bridge_id = mi.bridge_id
               JOIN cb_edge e ON e.child_id = mc.id AND e.type = 'commercial' AND e.state IN ('requested', 'active', 'suspended')
               JOIN cb_entity bc ON bc.id = e.parent_id JOIN identities i ON i.bridge_id = bc.bridge_id AND i.identity_type = 'entity'
              WHERE mi.identity_id = $1`,
      params: [me]
    },
    { text: ncat.OWN_SOURCES_SQL, params: [me] },
    /* my products — only when I author a source (the EXISTS keeps a plain store's batch to no rows) */
    {
      text: ncat.BRAND_PRODUCTS_SQL.replace(
        ' ORDER BY',
        ' AND EXISTS (SELECT 1 FROM catalogue_source WHERE owner_entity_id = $1::uuid AND active = true) ORDER BY'
      ),
      params: [me]
    }
  ]);
  const my = meRow.rows[0] || {};
  const owners = [];
  ado.rows.forEach((item) => {
    if (item.owner_entity_id && String(item.owner_entity_id) !== String(me)) owners.push(String(item.owner_entity_id));
  });
  return {
    myFlags: my.policy_flags || {},
    ownOffers: ownOffers.rows,
    ownPlace: ownPlace.rows,
    roster: roster.rows,
    ado: ado.rows,
    ownSources: ownSources.rows,
    products: products.rows,
    brandIds: [...new Set(owners.concat(edged.rows.map((x) => x.brand_id)))],
    memberIds: roster.rows.map((item) => String(item.id))
  };
}

/** trip 2 — everything keyed by the brands and members found: their identities rows · the brands' titles · my standing · which brands I am IN */
async function readPeople(batch, me, brandIds, memberIds) {
  const people = new Map(); /* id → { name, flags, title } — one identities row and one catalogue title per brand or member */
  let standing = {},
    inNetwork = new Set();
  const peopleIds = [...new Set(brandIds.concat(memberIds))];
  if (peopleIds.length) {
    const stmts = [
      { text: 'SELECT identity_id::text AS id, display_name, policy_flags FROM identities WHERE identity_id = ANY($1::uuid[])', params: [peopleIds] }
    ];
    if (brandIds.length)
      stmts.push(
        {
          text: `SELECT DISTINCT ON (owner_entity_id) owner_entity_id::text AS id, title FROM catalogue_source
                WHERE owner_entity_id = ANY($1::uuid[]) AND COALESCE(title, '') <> '' ORDER BY owner_entity_id, source_key`,
          params: [brandIds]
        },
        { text: membership.STANDING_SQL, params: [me, brandIds] },
        { text: `SELECT b FROM unnest($1::text[]) AS b WHERE ${membership.isMemberSql('b', '$2')}`, params: [brandIds, String(me)] }
      );
    const [idRows, titles, standRows, inRows] = await batch('network offers (brands)', stmts);
    idRows.rows.forEach((item) => people.set(String(item.id), { name: item.display_name || null, flags: item.policy_flags || {}, title: null }));
    if (titles)
      titles.rows.forEach((item) => {
        const p = people.get(String(item.id));
        if (p) p.title = item.title ? String(item.title) : null;
      });
    if (standRows) standing = membership.standingOf(standRows.rows);
    if (inRows) inNetwork = new Set(inRows.rows.map((x) => String(x.b)));
  }
  const of = (id) => people.get(String(id)) || { name: null, flags: {}, title: null };
  return { of, standing, inNetwork };
}

/** trip 3 — each brand's released offers, read under THAT brand (readBatch's per-statement entity); only a store INSIDE the network is told */
async function readReleased(batch, brandIds, standing, of) {
  const want = brandIds.filter((item) => (standing[item] || {}).state === 'active' && Object.keys((of(item).flags.network_offers || {}).released || {}).length);
  const offerRows = {};
  if (!want.length) return offerRows;
  const got = await batch(
    'network offers (released)',
    want.map((item) => ({
      entity: item,
      params: [item, Object.keys(of(item).flags.network_offers.released)],
      text: `SELECT definition_id, name, sub_kind, status FROM definition
            WHERE entity_id = $1 AND kind = 'offer' AND definition_id::text = ANY($2::text[])`
    }))
  );
  want.forEach((item, index) => {
    offerRows[item] = got[index].rows;
  });
  return offerRows;
}

/** one network row of the store half: the brand, where this store stands with it, what it may do, and the offers it is handed */
function networkRow(me, brand_id, st, nestedWho, rows, choices) {
  const inside = st.state === 'active';
  const no = nestedWho.flags.network_offers || {};
  const policy = net.POLICIES.indexOf(no.policy) >= 0 ? no.policy : 'opt_in';
  const rel = no.released || {};
  return {
    brand_id,
    brand_name: nestedWho.title || nestedWho.name || null,
    policy,
    /* ⭐ G3: the brand's bridge id, and the network ROOT's — the network store reads by the root (GET /api/catalogue/network/:bridge_id) */
    brand_bridge_id: st.brand_bridge_id || null,
    root_bridge_id: st.root_bridge_id || null,
    /* in | requested (asked_by says who must answer) | suspended | none — the store half of lib/network-membership */
    membership: {
      state: st.state === 'requested' ? (st.asked_by === 'brand' ? 'invited' : 'asked') : st.state,
      via: st.via,
      edge_id: st.edge_id || null,
      brand_node: st.brand_node || null
    },
    /* ⭐ G2: what THIS store may do on the row — the server's rule (mayAct), never re-derived on a screen */
    may: membership.mayOn(st, st.store_node || me),
    /* a store outside the network is told nothing of its offers */
    offers: (inside ? rows : []).map((item) => {
      const c = choices[item.definition_id] || null;
      return {
        id: item.definition_id,
        name: item.name,
        kind: item.sub_kind,
        live: item.status === 'live',
        at: rel[item.definition_id].at || null,
        until: rel[item.definition_id].until || null,
        choice: c,
        applies: policy === 'opt_in' ? c === 'in' : c !== 'out'
      };
    })
  };
}

/** the store half of the screen in its three trips: what this store holds, the people it touches, and its networks with the offers each hands it — the ONE reading of "the offers a store may see" (GET / and POST /:id/choice) */
async function readStoreSide(batch, shopId) {
  const holdings = await readOwn(batch, shopId);
  const people = await readPeople(batch, shopId, holdings.brandIds, holdings.memberIds);
  const offerRows = await readReleased(batch, holdings.brandIds, people.standing, people.of);
  const choices = holdings.myFlags.network_choices || {};
  const networks = holdings.brandIds.map((item) =>
    networkRow(
      shopId,
      item,
      people.standing[item] || { state: 'none', via: null, edge_id: null, asked_by: null },
      people.of(item),
      offerRows[item] || [],
      choices
    )
  );
  return { own: holdings, people, offerRows, networks };
}

/** the store half's reader, by name, so a sweep over a stand-in database can hand a route its answer */
const reads = { storeSide: readStoreSide };
router.reads = reads;

/** GET / — the three trips of the note above readOwn (readOwn · readPeople · readReleased), then the brand's and the store's halves of the screen */
// @does Signed-in session (not a key) -> we read the offers the brand made, the ones its stores received and what was released -> both halves of the offers screen.
router.get('/', auth, sessionOnly, ...contract.checked('GET /'), async (req, res) => {
  try {
    const me = auth.entityOf(req);
    const actor = require('../lib/reqctx').currentActor();
    const batch = (what, stmts) =>
      readBatch(me, actor, stmts).catch((e) => {
        throw membership.readFailed(e, what);
      });
    const { own, people, networks } = await reads.storeSide(batch, me);
    const { of, inNetwork } = people;
    const names = new Map(own.memberIds.filter((id) => of(id).name).map((id) => [id, of(id).name]));
    const brand = await net.brandView(me, { flags: own.myFlags, offers: own.ownOffers, own: own.ownPlace, roster: own.roster, names });
    /* ⭐ the catalogue half: what the brand would publish, and the prices its stores are being asked about */
    const brandsPre = {};
    own.brandIds.forEach((item) => {
      brandsPre[item] = of(item);
    });
    brand.catalogue = await ncat
      .brandView(me, {
        sources: own.ownSources,
        products: own.products,
        flags: own.myFlags,
        members: own.roster.filter((item) => item.state === 'active').map((item) => item.id),
        names
      })
      .catch(membership.orElse('network offers: the catalogue half was not read — shown without it', null));
    if (brand.catalogue) brand.is_brand = true;
    const price_notices = await ncat
      .storeNotices(
        me,
        own.ado.map((item) => ({ source_key: item.source_key, commercials: item.commercials })),
        {
          seen: own.myFlags.network_price_seen || {},
          src: own.ado
            .filter((item) => item.owner_entity_id)
            .map((item) => ({ source_key: item.source_key, owner_entity_id: item.owner_entity_id, items: item.items })),
          inside: inNetwork,
          brands: brandsPre
        }
      )
      .catch(membership.orElse('network offers: price notices not read — none shown', []));
    /* ⭐ may this login DESIGN a network? the same rule POST /api/network-design/build enforces (only the business itself, never a co-assist);
       the member view's Design tab shows the action either way and greys it with this sentence (no query — read off the session) */
    const may_design =
      req.identity && req.identity.parent_entity_id
        ? { ok: false, why: 'Only the business owner designs a network. Sign in as the business itself.' }
        : { ok: true, why: null };
    res.json({ brand, store: { networks, price_notices }, may_design });
  } catch (e) {
    failed(res, e);
  }
});

// @does A policy of opt_in or opt_out (brand owner) -> we save how its offers reach the stores by default -> the saved policy.
router.put('/policy', auth, sessionOnly, brandOwnerOnly, ...contract.checked('PUT /policy'), async (req, res) => {
  try {
    const me = auth.entityOf(req);
    const policy = String((req.body && req.body.policy) || '');
    if (net.POLICIES.indexOf(policy) < 0)
      return refuse(req, res, { status: 400, code: 'POLICY_NOT_VALID', error: 'validation', message: 'policy must be opt_in or opt_out' });
    await net.mergeFlag(me, 'network_offers', { policy });
    const pushed = await net.pushToNetwork(me, 'network offer policy');
    res.json({ ok: true, policy, pushed });
  } catch (e) {
    failed(res, e);
  }
});

const mapOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const who = (req) => (req.identity && (req.identity.display_name || req.identity.identity_id)) || null;
/** a refused catalogue step: not_yours 404 · validation 400 · the rest 409, the old { error, message } kept */
const fail = (res, out) => problem(res.req, res, refusalOf(out));

// @does A source key with items to add (brand owner) -> we publish that catalogue to its network stores -> the published result.
router.post('/catalogue/publish', auth, sessionOnly, brandOwnerOnly, ...contract.checked('POST /catalogue/publish'), async (req, res) => {
  try {
    const b = req.body || {};
    const out = await ncat.publish(auth.entityOf(req), String(b.source_key || ''), {
      at: b.at,
      add: Array.isArray(b.add) ? b.add : [],
      withdraw: Array.isArray(b.withdraw) ? b.withdraw : [],
      withdraw_at: mapOf(b.withdraw_at),
      restore_at: mapOf(b.restore_at),
      by: who(req)
    });
    if (out.error) return fail(res, out);
    res.json(Object.assign({ ok: true }, out));
  } catch (e) {
    failed(res, e);
  }
});

// @does A catalogue source key (brand owner) -> we cancel that catalogue offer to the network -> the result.
router.post('/catalogue/cancel', auth, sessionOnly, brandOwnerOnly, ...contract.checked('POST /catalogue/cancel'), async (req, res) => {
  try {
    const out = await ncat.cancel(auth.entityOf(req), String((req.body || {}).source_key || ''));
    if (out.error) return fail(res, out);
    res.json(out);
  } catch (e) {
    failed(res, e);
  }
});

// @does A source key, item name and prices (brand owner) -> we record the brand price answer for that catalogue item -> the saved answer.
router.post('/catalogue/price', auth, sessionOnly, brandOwnerOnly, ...contract.checked('POST /catalogue/price'), async (req, res) => {
  try {
    const b = req.body || {};
    const out = await ncat.answer(auth.entityOf(req), {
      source_key: String(b.source_key || ''),
      name: String(b.name || ''),
      key: b.key ? String(b.key) : null,
      choice: b.choice
    });
    if (out.error) return fail(res, out);
    res.json(out);
  } catch (e) {
    failed(res, e);
  }
});

/**
 * the record of a release at `at` until `until`, reading the brand's flags once.
 * ⭐⭐ THE RELEASE PINS THE VERSION. An edit to a released offer is a new version the stores do NOT see until it is
 * released again — otherwise "changing the offer" would reach every store in the middle of the day, which is the one
 * thing a controlled release exists to prevent. And the version already running KEEPS running until the new one's
 * moment, so a re-release never leaves a gap where neither applies.
 */
async function releaseRecord(brandId, offer, at, until, req) {
  const { flags: bf } = await net.flagsOf(brandId);
  const cur = ((bf.network_offers || {}).released || {})[offer.definition_id] || null;
  /* ⚠️ the old version is kept only if it actually RUNS before the new one starts — re-releasing an offer that has not
     begun simply replaces it (a kept copy would have an empty window, and would show twice as "waiting") */
  const curLive = cur && cur.version && cur.at && cur.at < at && (!cur.until || cur.until > at);
  return {
    version: Number(offer.current_version) || 1,
    at,
    until,
    released_at: new Date().toISOString(),
    released_by: who(req),
    prev: curLive && Number(cur.version) !== Number(offer.current_version) ? { version: cur.version, at: cur.at, until: at } : null
  };
}

// @does An offer id (brand owner) -> we release that live offer to the stores that may take it -> the offer now released, or a refusal.
router.post('/:id/release', auth, sessionOnly, brandOwnerOnly, ...contract.checked('POST /:id/release'), async (req, res) => {
  try {
    const me = auth.entityOf(req);
    const o = await ownOffer(me, req.params.id);
    if (!o) return refuse(req, res, { status: 404, code: 'NOT_FOUND', error: 'Not found', message: 'That is not one of your offers.' });
    if (o.status !== 'live')
      return refuse(req, res, { status: 409, code: 'OFFER_NOT_LIVE', error: 'Not live', message: 'Make the offer live before releasing it to your stores.' });
    const b = req.body || {};
    const at = net.whenOf(b.at, await net.nextOpeningFor(me));
    const until = net.whenOf(b.until, null, 'until');
    if (until && until <= at)
      return refuse(req, res, { status: 400, code: 'OFFER_ENDS_BEFORE_START', error: 'validation', message: 'The offer would end before it starts.' });
    const rec = await releaseRecord(me, o, at, until, req);
    await net.setReleased(me, o.definition_id, rec);
    /* ⭐ the push: every member store is told, and each store's counters are the clients subscribed under it */
    const pushed = await net.pushToNetwork(me, 'network offer released');
    res.json({ ok: true, id: o.definition_id, name: o.name, release: rec, pushed });
  } catch (e) {
    failed(res, e);
  }
});

// @does An offer id (brand owner) -> we withdraw that offer from its stores -> the offer now withdrawn, or a refusal.
router.post('/:id/withdraw', auth, sessionOnly, brandOwnerOnly, ...contract.checked('POST /:id/withdraw'), async (req, res) => {
  try {
    const me = auth.entityOf(req);
    const o = await ownOffer(me, req.params.id);
    if (!o) return refuse(req, res, { status: 404, code: 'NOT_FOUND', error: 'Not found', message: 'That is not one of your offers.' });
    const { flags } = await net.flagsOf(me);
    const cur = ((flags.network_offers || {}).released || {})[o.definition_id];
    if (!cur)
      return refuse(req, res, { status: 409, code: 'OFFER_NOT_RELEASED', error: 'Not released', message: 'That offer was never released to your stores.' });
    const asked = net.whenOf((req.body || {}).at, await net.nextOpeningFor(me), 'at');
    const until = net.earlierEnd(cur, asked); /* NET-56: a second withdraw keeps the earlier end */
    await net.setReleased(me, o.definition_id, Object.assign({}, cur, { until, withdrawn_at: cur.withdrawn_at || new Date().toISOString() }));
    const pushed = await net.pushToNetwork(me, 'network offer withdrawn');
    res.json({ ok: true, id: o.definition_id, until, pushed });
  } catch (e) {
    failed(res, e);
  }
});

/**
 * ⭐ MAY THIS SHOP SET A CHOICE ON THIS OFFER? Only on an offer GET / lists for it that is live and not ended — an id it cannot see is a 404 and nothing is written.
 * Clearing (null) a record the shop already holds stays allowed even when the offer has since gone (marketplace and discount practice: you may clear your own record).
 */
async function choiceAllowed(shopId, offerId, choice) {
  const actor = require('../lib/reqctx').currentActor();
  const batch = (what, stmts) =>
    readBatch(shopId, actor, stmts).catch((e) => {
      throw membership.readFailed(e, what);
    });
  const { own: holdings, networks } = await reads.storeSide(batch, shopId);
  const listed = networks.flatMap((network) => network.offers).find((offer) => offer.id === offerId);
  const open = listed && listed.live && !(listed.until && new Date(listed.until) <= new Date());
  const holdsRecord = Object.prototype.hasOwnProperty.call(holdings.myFlags.network_choices || {}, offerId);
  return Boolean(open) || (choice === null && holdsRecord);
}

// @does An offer id and in or out (signed-in session, not a key) -> we record whether this store takes that brand offer -> the store's choice.
router.post('/:id/choice', auth, sessionOnly, ...contract.checked('POST /:id/choice'), async (req, res) => {
  try {
    const me = auth.entityOf(req);
    const id = String(req.params.id || '');
    const c = (req.body || {}).choice;
    const choice = c === 'in' || c === 'out' ? c : null;
    if (!OFFER_ID_SHAPE.test(id)) return refuse(req, res, { status: 400, code: 'OFFER_UNKNOWN', error: 'validation', message: 'Unknown offer.' });
    if (!(await choiceAllowed(me, id, choice)))
      return refuse(req, res, { status: 404, code: 'NOT_FOUND', error: 'Not found', message: 'That is not an offer open to your shop.' });
    await net.setIn(me, 'network_choices', id, choice);
    /* ⭐ the store's own counters re-read at once */
    require('../lib/shopchanged').shopChanged(me, 'network offer choice');
    res.json({ ok: true, id, choice });
  } catch (e) {
    failed(res, e);
  }
});

router.openapi = { paths: contract.pathsOf(), schemas: {} }; // S9: the 8 routes (lib/network-offers-contract.js)

module.exports = router;
