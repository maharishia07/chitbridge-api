/*
 * OWNS      supplier list, customer list, promotions and the counterparty scorecard.
 * CALLED BY web Suppliers · Customers.
 * FLOW      handle lookup (businesses only) → list row → numbered party
 * CARD      11-crm-and-marketing/relationships
 */
// routes/relationships.js — B3.6 Supplier List + Customer List + Promotions
// owns: /api/relationships — supplier list · customer list · promotions · scorecard routes
// called by: server.js (mounted at /api/relationships)
// FLOW  auth → validate → schema check (lib/relationships-contract.js) → withEntity → lib/crm · lib/local-identity (the add/remove paths); a refusal → problem(req, res, spec): the old keys beside the Problem fields
// CARD 11-crm-and-marketing/relationships-routes
const { frag } = require('../lib/sql-frag'); /* a built SQL fragment is marked; a value is a $n parameter */
const express = require('express'), grantFront = require('../middleware/books-grant'), firm = require('../lib/crm-firm-read'); /* CON-165: the two list GETs below are the party pickers a firm seat reads under a books grant */
const PL = require('../lib/page-limit'); /* LIM2: the ONE pager — asked = a page (server max), the party lists (firstPageOf) answer ONE default page when nothing is asked; the screens read them through apiEveryPage */
const PAGE_DEFAULT = 50,
  PAGE_MAX = 200; /* one page of this file's lists */
const log = require('../lib/logger');
/* SEC-FIX3 S5 — a handle lookup finds a BUSINESS only: not a storefront customer (<phone>@<shop>.cr, identity_type 'customer') and not an
   employee (name@shop.br, an actor) — both carry a parent entity. Otherwise adding one confirmed it and returned their phone/contact. */
const A_BUSINESS = `identity_type = 'entity' AND parent_entity_id IS NULL`;
const router = express.Router();
const { safeErr } = require('../lib/respond');
const { body } = require('express-validator');
const { query, withEntity } = require('../db');
const { validateAsProblem, sanitise, schemaValidate, queryDay } = require('../middleware/validate');
const { problem, uuidParam, textParam } = require('../lib/problem'); // API-STANDARD S1: the one error writer; each answer's old body is frozen in docs/contracts/api-legacy.json
const { words, partyRefusal, mintRefusal, removeFault, failed, contract, schemaOptions, PARTY_KEYS } = require('../lib/relationships-contract'); // the contract (each route's operation), the words of a refusal and the party fields a PATCH may carry
const { renameMinted } = require('../lib/relationships-rename'); // a minted supplier's display name
const auth = require('../middleware/auth');
const { isOwner } = require('../lib/owner');
const catalogueView = require('../lib/catalogue-view'); // the SAME catalogue read the public storefront uses
const catalogueBuild = require('../lib/catalogue-build');
const customerGroups = require('../lib/customer-groups'); // the one segment expression + the viewer's groups
const orderInput = require('../lib/order-input');
/* ⭐ SPEC-books-v2 §4: the party fields (legal name, party no, credit days/limit, state, tax ids) live ON these lists */
const partyFields = require('../lib/party-fields');
const { liveSql, restoredAnswer } = require('../lib/party-live');
const SL_NOT_SYSTEM = require('../lib/party-live').notSystemSql('sl'); // the installation root is not one of the shop's suppliers (the same rule lib/crm.js assemble applies)
const { textOf } = require('../lib/input-hygiene');
const SL_LIVE = liveSql('sl'); // the live-row predicate on the supplier_list alias `sl`, spelled once like A_BUSINESS (a constant in the SQL, never an interpolated call) // CRM-247: a deleted party's one predicate, the way back, and the answer's words
/** R14 / CRM-44: a body key a PATCH does not know is refused in words, naming it - never a 200 with nothing changed (silence is the bug) → the refusal spec, or null */
function unknownKeyRefusal(body, allowed) {
  const unknown = Object.keys(body || {}).filter((item) => allowed.indexOf(item) < 0);
  if (!unknown.length) return null;
  const message = 'Not saved: ' + unknown.join(', ') + ' cannot be changed here. You can change ' + allowed.join(', ') + '.';
  return { status: 400, code: 'UNKNOWN_FIELD', detail: message, legacy: { error: 'validation', code: 'UNKNOWN_FIELD', fields: unknown, message } };
}
/** the gate of a PATCH: a body key the route does not know ends the request before any handler work */
const refuseUnknownKeys = (allowed) => (req, res, next) => {
  const refused = unknownKeyRefusal(req.body, allowed);
  return refused ? problem(req, res, refused) : next();
};
const hasParty = (sent, side) => PARTY_KEYS.concat(side === 'customer' ? ['name'] : []).some((item) => item in (sent || {}) && !(side === 'supplier' && item === 'nickname')); /* BW-05: a customer's `name` is the shop's own name for them (kept as the nickname) */
/** the party half of a PATCH: its own answer (404 / 409 / 400 in words) or null when the body carries none */
async function partyPatch(req, res, side) {
  if (!hasParty(req.body, side)) return null;
  const owner = ctx(req);
  try {
    return await withEntity(owner, (db) => partyFields.patch(db, owner, side, req.params.id, req.body, req.identity && req.identity.identity_id));
  } catch (e) {
    const refusal = partyRefusal(e); /* a held tax id · a refusal of the party fields · a unique violation: in the words they always had */
    if (!refusal) throw e;
    problem(req, res, refusal);
    return false;
  }
}
/**
 * ⭐ A PARTY IS NUMBERED WHEN IT IS ADDED (Athi, 2026-10-02: *"each customer / supplier will have a customer id, and it should
 * be used in ledger"*). party-fields.ensureNo — the one numbering path (series 'P', shared by both lists) — was reached only
 * by a field save, books setup or the nightly job, so a customer added today showed no number until tonight.
 * ⚠️ Never fails the add: before b272/b274 there is no series, and the nightly job still catches up. → the number, or null.
 */
async function numberParty(owner, party_id) {
  try {
    return await withEntity(owner, (db) => require('../db').trySavepoint(db, () => partyFields.ensureNo(db, owner, party_id), null));
  } catch (e) {
    log.fellBack('relationships numberParty: the read failed — answered with nothing', e);
    return null;
  }
}

/** CRM-45: the party answer of a PATCH names EVERY field saved - the route's own (segment_override, nickname, notes ...) first, then the party fields partyPatch saved - one shape: party.changed */
async function partyAnswer(owner, party, routeFields, partyId) {
  const changed = routeFields.concat((party && party.changed) || []);
  return party && party.party_id ? Object.assign({}, party, { changed }) : { changed, party_no: await numberParty(owner, partyId), party_id: partyId }; /* the answer's one shape: changed, party_no, party_id */
}

// actors act in their parent entity's context
const ctx = (req) => auth.entityOf(req);

/* K-1 (API-10) — an id that is not a uuid names no row: 404 in this file's own words before the database answers with its own in a 500.
   :id is a list-row uuid (supplier_list_id · customer_list_id) EXCEPT on /customers/:id/rewards, where it is a text holder value (reward_ledger.holder_value): that one takes the text guard. */
const idGuard = uuidParam(words.notFound());
const holderGuard = textParam(); // K-1 Q2: the rewards holder value is text; a NUL would reach Postgres as text (22021 → 500): 400 INVALID_INPUT, naming it
router.param('id', (req, res, next, id, name) => (req.path.endsWith('/rewards') ? holderGuard(req, res, next, id, name) : idGuard(req, res, next, id)));
router.param('supplier_entity_id', uuidParam(words.notOnYourList())); // identities.identity_id / supplier_list.supplier_entity_id are uuid; the catalogue refuses a stranger with these words
router.param('entity_id', uuidParam(words.notFound())); // the scorecard's counterparty: compared as ::uuid in lib/select
/** the schema check of one route (its own operation in lib/relationships-contract.js), as a list to spread after the gates: a route that takes no input has none */
function checked(route) {
  const operation = contract.operationFor(route);
  return operation.parameters || operation.requestBody ? [schemaValidate(operation, schemaOptions)] : [];
}

// ── SUPPLIERS (no consent — D-056) ──────────────────────────

/**
 * RAIL-101 (NS-3), a step BEFORE the add: the address a person typed, pasted or scanned, when it names a business on ANOTHER installation.
 * lib/remote-party asks that installation (ctpaddress + ctpquery, the existing seams) and makes the local party row linked to it, then the ordinary add
 * carries on with that row's bridge id (req.body.supplier_bridge_id is rewritten to it; req.remoteShown adds the address to the answer).
 * A bare id or an e-mail passes through untouched; nothing is written unless the far end confirmed the business.
 */
async function remoteAddress(req, res, next) {
  const typed = String((req.body && req.body.supplier_bridge_id) || '').trim();
  if (!(/^https?:\/\//i.test(typed) || typed.includes('@'))) return next();
  try {
    const adopted = await require('../lib/remote-party').adopt(ctx(req), typed);
    if (adopted.error) return problem(req, res, words.remoteRefused(adopted.error));
    req.body.supplier_bridge_id = adopted.party ? adopted.party.bridge_id : adopted.bridge;
    if (adopted.party) req.remoteShown = { address: adopted.party.address, installation_key: adopted.party.installation_key };
    return next();
  } catch (failure) {
    console.error('Add supplier by address error:', failure.message);
    return problem(req, res, failed(failure, req, 'Add supplier failed'));
  }
}
remoteAddress.addsStatuses = words.ADDRESS_GATE_STATUSES; /* tools/api-register.cjs reads the statuses a gate answers from here */

/**
 * addLocalSupplier(db, owner, name, fields) → { local } (the mint said no: local.error) | { dup: true } (already on the live list) | { local, restored? } — a local supplier added by NAME on the caller's
 * transaction: lock, mint (kind 'sup'), the deleted-or-live check, the list row.
 * ⚠️ added_via = 'manual', NOT 'local': the column has a CHECK (manual/transaction/import) and 'local' failed it, a 500 caught by [SUP-02]. 'manual' is also true: it records HOW the row arrived
 * (a person typed it); whether they are on the rail is the handle's job.
 */
async function addLocalSupplier(db, owner, name, fields) {
  const ident = require('../lib/local-identity');
  await ident.takeMintLock(db, owner);
  const local = await ident.mint(owner, name, { query: db.query.bind(db), savepoint: true });
  if (local.error) return { local };
  return Object.assign({ local }, await listSupplier(db, owner, local.identity_id, fields));
}

/* listSupplier: lib/supplier-list.js — the one write of a supplier row (a name, a business and a received bill all use it) */
const { listSupplier } = require('../lib/supplier-list');

/** the list fields of an added supplier, cleaned from the request body: { kind (resale unless own_use), category, nickname, notes (text or null), preferred (true or 'true') } */
function supplierFieldsOf(body) {
  return {
    kind: body.supply_kind === 'own_use' ? 'own_use' : 'resale',
    category: sanitise(body.category || '') || null,
    nickname: sanitise(body.nickname || '') || null,
    notes: sanitise(body.notes || '') || null,
    preferred: body.preferred === true || body.preferred === 'true'
  };
}
/** the answer of adding the seller of a bill (AE-F-19): the seller as a supplier on the rail, and what posting the parked bill did. `fields` = { kind, category, nickname, notes, preferred } */
function sellerOfBillAnswer(done, fields) {
  return { message: done.listed.dup ? 'Already in your supplier list' : 'Supplier added', supplier: { supplier_entity_id: done.seller.identity_id, display_name: done.seller.display_name, on_rail: true, supply_kind: fields.kind, category: fields.category, nickname: fields.nickname, notes: fields.notes, preferred: fields.preferred }, books: done.books };
}
/** adds the seller of this bill as a supplier and posts the parked bill; `fields` = { kind, category, nickname, notes, preferred } */
async function addSellerOfBill(req, res, owner, forBill, fields) {
  const done = await require('../lib/supplier-list').addSellerAndPost(owner, forBill, fields);
  return done ? res.json(sellerOfBillAnswer(done, fields)) : problem(req, res, { status: 404, ...words.noBusiness() });
}
/** the answer of adding a supplier by name only (off the rail): `added` is addLocalSupplier's result, `localNo` its party number */
function localSupplierAnswer(added, localNo, fields) {
  const local = added.local;
  return {
    message: 'Supplier added',
    ...restoredAnswer(added.restored, local.display_name),
    supplier: {
      supplier_entity_id: local.identity_id,
      bridge_id: local.bridge_id,
      party_no: localNo,
      display_name: local.display_name,
      on_rail: false,
      supply_kind: fields.kind,
      category: fields.category,
      nickname: fields.nickname,
      notes: fields.notes,
      preferred: fields.preferred
    }
  };
}

/**
 * ⭐⭐ ADD A SUPPLIER — ON THE RAIL, OR JUST A NAME (b218).
 *
 * Athi, 2026-09-10: *"still a non-CB person can be a supplier, we can set the flag again — he is not part of CB?"*
 *
 * Two ways in, and the row remembers which:
 *   `supplier_bridge_id`  a ChitBridge business — User ID, bridge id or email. Their catalogue is callable, an
 *                         order can be sent, a delivery chit can arrive and be adopted.
 *   `name`                the hardware shop on the corner with a paper bill. Nothing to call, nothing to adopt —
 *                         purchases from them are RECORDED. Most of a small shop's suppliers are these.
 *
 * ⭐⭐⭐ AND A LOCAL SUPPLIER STILL GETS A REAL ID. Athi: *"still we need the user id, so we can attach item and so
 * on against that id. We create id internally, so the existing mechanism will not break."* Exactly right, and it
 * is why this route mints an identity instead of writing a NULL. `supplier_list.supplier_entity_id` carries a
 * foreign key; adoption, availability, purchases and spend all address a supplier BY ID. A null would have needed
 * a branch in every one of them — and every branch is a place the next query forgets to look.
 *
 * ⭐ AND HE IS AN ORDINARY ENTITY. Athi: *"follow the existing path — for all practical purposes he is a bridge
 * user. Only thing is he is not a recipient."* Same table, same identity_type, same bridge id, same joins. What
 * marks him is his HANDLE: `~acmetraders.corner-hardware`, where `~` means minted-not-registered (lib/handle.js).
 * The handle embeds the owner, so the unique index on lower(user_id) already gives one Corner Hardware per shop —
 * while two different shops may each have their own, which they must.
 *
 * ⚠️ "NOT A RECIPIENT" IS ENFORCED WHERE IT MATTERS, not here: the bridge path below refuses a `~` handle, so one
 * shop cannot add another shop's private supplier; the recipient resolver and the business search refuse them too.
 *
 * ⭐ `supply_kind` (b216) is INDEPENDENT of that. resale = goods you sell on; own_use = what the business consumes.
 * The two flags cross freely — a ChitBridge supplier can be your packaging supplier, and the corner shop can sell
 * you stock. The screen shows them as two tabs; adoption reads only supply_kind (lib/adopt.js).
 *
 * ⚠️ STILL UNILATERAL. Nobody is asked or notified, which is why the read tier stays at public storefront.
 */
// @does A supplier's User ID, bridge id or a local name with kind and notes -> we add them to the shop's supplier list without asking them -> the new supplier.
router.post(
  '/suppliers',
  [
    body('supplier_bridge_id').optional({ nullable: true }).trim(),
    body('name').optional({ nullable: true }).isString().withMessage('Type the name as text').trim().isLength({ max: 120 }), // CRM-251
    body('supply_kind').optional().isIn(['resale', 'own_use']).withMessage('supply_kind must be resale or own_use'),
    body('category').optional().trim().isLength({ max: 50 }),
    body('nickname').optional().trim().isLength({ max: 80 }),
    body('notes').optional().trim().isLength({ max: 2000 }),
    body('preferred').optional().isBoolean()
  ],
  auth,
  validateAsProblem,
  ...checked('POST /suppliers'),
  remoteAddress, /* RAIL-101 / NET-39: `bridge_id@domain` or a URL names a business on another installation — adopted as a stub here, then added like any other */
  async (req, res) => {
    try {
      const owner = ctx(req);
      const bridge = textOf(req.body.supplier_bridge_id);
      const localName = sanitise(textOf(req.body.name)) || null;
      const { kind, category, nickname, notes, preferred } = supplierFieldsOf(req.body);

      const forBill = textOf(req.body.for_bill);
      if (!bridge && !localName && !forBill)
        return problem(req, res, { status: 400, ...words.needSupplierParty() });

      /* ⭐ AE-F-19 · ADD THE SELLER OF THIS BILL AND POST IT: the seller's own key (the sender of my received copy), never a minted twin of the same name; then the parked bill posts */
      if (forBill) return addSellerOfBill(req, res, owner, forBill, { kind, category, nickname, notes, preferred });

      /* ⚠️⚠️ ANOTHER SHOP'S MINTED PARTY IS NOT ADDABLE. `~acmetraders.corner-hardware` resolves perfectly well by
         user_id — it is an ordinary entity row — so without this a competitor who guessed the handle could add
         acmetraders' private supplier to their own list. Who supplies you is a competitive fact, and the guess is
         not hard: the handle is the shop's own name plus their supplier's. */
      if (require('../lib/handle').isMinted(bridge)) return problem(req, res, { status: 404, ...words.noBusiness() });

      /* ── OFF THE RAIL: a name, and an id minted for it. ─────────────────────────────────────────────────── */
      if (!bridge) {
        /* CRM-226/230/231: ONE transaction — the shop's mint lock first (lib/local-identity, the autocommit pool would release it at once), then mint, the live-or-deleted check and the list row.
           CRM-247: a NAME that matches a DELETED supplier brings that supplier back (lib/party-restore) instead of answering "already in your list". */
        const added = await withEntity(owner, async (db) => addLocalSupplier(db, owner, localName, { kind, category, nickname, notes, preferred }));
        if (added.local.error) return problem(req, res, mintRefusal(added.local));
        if (added.dup) return problem(req, res, { status: 409, ...words.listed(localName + ' is already in your supplier list') });
        const local = added.local;
        const localNo = await numberParty(owner, local.identity_id);
        require('../lib/books-hooks').afterSupplierAdded(owner); /* J-F-07: their waiting bill posts now, after the commit */
        return res.json(localSupplierAnswer(added, localNo, { kind, category, nickname, notes, preferred }));
      }
      // Resolve by bridge_id OR external user_id OR email — the panel prompts "User ID or email",
      // so bridge-id-only lookup would 404 those. (Matches the ATH-114 user_id resolution.)
      const sup = await query(
        `SELECT identity_id, display_name FROM identities
         WHERE (bridge_id = $1 OR LOWER(user_id) = LOWER($1) OR LOWER(email) = LOWER($1)) AND ${A_BUSINESS}
         LIMIT 1`,
        [bridge]
      );
      if (sup.rows.length === 0) return problem(req, res, { status: 404, ...words.noBusiness() });
      if (sup.rows[0].identity_id === owner) return problem(req, res, { status: 400, ...words.addSelf() });

      const listed = await withEntity(owner, (db) => listSupplier(db, owner, sup.rows[0].identity_id, { kind, category, nickname, notes, preferred })); /* CRM-247: a deleted supplier comes back */
      if (listed.dup) return problem(req, res, { status: 409, ...words.listed('Already in your supplier list') });
      await require('../lib/supplier-list').postWaiting(owner); /* AE-F-19: a bill parked for this seller posts now, not at the nightly sweep */

      /* ⭐ ON THE RAIL WAS ASSERTED, NOW ASKED (2026-10-02): an inactive business, or one in another sandbox, is found by
         the lookup above but cannot trade with this shop — lib/istest mayTrade, b249's rule. Added anyway (the list is the
         shop's), but it says so now rather than at the first order. */
      const trade = await require('../lib/istest').mayTrade(owner, sup.rows[0].identity_id);
      const supNo = await numberParty(owner, sup.rows[0].identity_id);
      require('../lib/books-hooks').afterSupplierAdded(owner); /* J-F-07: their waiting bill posts now, after the commit */
      res.json({
        message: trade.ok ? 'Supplier added' : 'Supplier added — orders to them stay here only: ' + trade.why,
        ...restoredAnswer(listed.restored, sup.rows[0].display_name),
        supplier: {
          supplier_entity_id: sup.rows[0].identity_id, bridge_id: bridge, ...req.remoteShown, /* API-6 (25 Oct): the id the list and the catalogue read are addressed by, on every add · RAIL-101: the address, when the supplier was adopted from one */
          display_name: sup.rows[0].display_name,
          on_rail: !!trade.ok,
          party_no: supNo,
          ...(trade.ok ? {} : { one_sided: { why: trade.why } }),
          supply_kind: kind, category, nickname, notes, preferred
        }
      });
    } catch (err) {
      problem(req, res, failed(err, req, 'Add supplier failed'));
    }
  }
);

/** GET /suppliers: my supplier list with the facts the screen reads, on the connection withEntity hands out (RLS). One statement; the notes say why each column is there. */
function listSuppliers(db, owner) {
  return db.query(
        /* ⭐ `on_rail` COMES FROM THE HANDLE — a `~` handle was minted by a business, never registered by a person
         (lib/handle.js). The row is an ordinary entity in every other respect, so the join and every downstream
         lookup stay exactly as they were; that was the point of minting a real id rather than writing a null. */
        `SELECT sl.supplier_list_id, sl.category, sl.nickname, sl.preferred, sl.notes, sl.created_at,
              COALESCE(sl.supply_kind, 'resale') AS supply_kind,
              /* ⭐ lib/istest mayTradeSql — the ONE rule (b249 + on the rail); this was a second, handle-only copy of it */
              ${require('../lib/istest').mayTradeSql('i', '$1')} AS on_rail,
              i.bridge_id, i.user_id, i.display_name, i.identity_id AS supplier_entity_id,
              i.gstn, i.country, i.timezone AS supplier_timezone, i.policy_flags, i.currency_code AS supplier_money,
              /* NET-39 (walk W6, 2026-10-25): a supplier on ANOTHER installation keeps its catalogue there, so no local schema
                 row exists; it counts as "has a catalogue — ask them", and GET /suppliers/:id/catalogue asks the far side
                 (lib/remote-catalogue), which answers what is published and whether it is shown outside (trade_mode export). */
              (ops.shop_has_catalogue(i.identity_id) /* SEC-75: b861 definer, one boolean about another shop */
               OR ops.f_installation_of(i.identity_id) IS DISTINCT FROM ops.f_installation_of($1)) AS has_catalogue,
              /* API-6 (network owner, 25 Oct): WHERE the supplier lives, named only when it is another installation (null here), with that installation's label.
                 The web's money-promise confirm before a cross-installation send (supCrossParty → CBQuotes.askCross) decides "far" from it: a stub made from an
                 address carries no country or currency, so without this the confirm never fired (browser R16 on SIT). */
              CASE WHEN ops.f_installation_of(i.identity_id) IS DISTINCT FROM ops.f_installation_of($1) THEN ops.f_installation_of(i.identity_id) END AS installation_key,
              CASE WHEN ops.f_installation_of(i.identity_id) IS DISTINCT FROM ops.f_installation_of($1)
                   THEN (SELECT inst.label FROM installation inst WHERE inst.installation_key = ops.f_installation_of(i.identity_id)) END AS installation_label
       FROM supplier_list sl
       JOIN identities i ON i.identity_id = sl.supplier_entity_id
       WHERE sl.owner_entity_id = $1 AND ${customerGroups.NOT_SELF_SUPPLIER_SQL} AND ${SL_LIVE} AND ${SL_NOT_SYSTEM} /* a person's list: a removed supplier is not on it (CRM-247, lib/party-live) */
       ORDER BY sl.preferred DESC, sl.created_at DESC`,
    [owner]
  );
}

/** one supplier row for a cost-blind reader, through lib/dues-view's own rules: the balance (R2, blindDues) and the supplier's credit limit (R5, blindTerms, RAIL-146l
    follow-up); a key the row does not carry (ledger off: no balance_minor) stays absent */
function hideOwed(row) {
  const view = require('../lib/dues-view');
  if (row.balance_minor !== undefined) Object.assign(row, view.blindDues({ side: 'supplier', balance_minor: row.balance_minor }));
  if (row.credit_limit_minor !== undefined) Object.assign(row, view.blindTerms({ supplier: { credit_limit_minor: row.credit_limit_minor } }).supplier);
  return row;
}

// List my suppliers — has_catalogue reflects an active default schema only
// @does Nothing but the signed-in shop -> we list its suppliers with what each publicly shares and whether they have a catalogue -> the suppliers.
router.get('/suppliers', grantFront, auth, ...checked('GET /suppliers'), async (req, res) => {
  try {
    const owner = ctx(req);
    const r = await withEntity(owner, (db) => listSuppliers(db, owner));
    /* ⭐ the public facts with their rung (lib/public-facts.js) — the row's raw flags never leave the server */
    const { factsOf } = require('../lib/public-facts');
    const zoneOfSupplier = {}; /* CAT-247: each supplier's own calendar zone for its offer windows, from the row already read (no extra trip); never sent */
    const rows = r.rows.map((x) => {
      const facts = factsOf(x);
      const o = Object.assign({}, x);
      zoneOfSupplier[x.supplier_entity_id] = require('../lib/books-hooks').zoneOf({ timezone: x.supplier_timezone, country: x.country });
      delete o.supplier_timezone;
      delete o.policy_flags;
      delete o.gstn;
      o.facts = facts;
      return o;
    });
    /* ⭐ WHAT EACH SUPPLIER GIVES ME, ON THE LIST (Athi, 2026-09-06: "the customer knows without even clicking — special discount for you").
       Per supplier: their live offers scoped to a group I am in or to me by name (lib/customer-groups), by the supplier's own names and the
       engine's promise. Read in parallel; a supplier whose read fails simply shows no tag. A stranger gets [] everywhere. */
    try { if (req.acting_for_grant) throw new Error('grant'); /* CON-165: the offers a supplier gives are cut from a firm's answer: skip the reads */
      const cg = require('../lib/customer-groups');
      const cv = require('../lib/catalogue-view');
      const eng = require('../lib/offers-engine').CBOffers;
      await Promise.all(
        rows.map(async (item) => {
          /* ⚠️ A LOCAL SUPPLIER HAS NO OFFERS AND NEVER WILL — they are not on the platform. Asking anyway costs two
           reads per row and can only ever answer []; a shop whose suppliers are mostly local is exactly the shop
           that would feel it. Skipping is cheaper AND more honest than an empty answer that looks computed. */
          if (item.on_rail === false) {
            item.for_you = [];
            return;
          }
          try {
            const [groups, all] = await Promise.all([
              cg.groupsOf({ seller_id: item.supplier_entity_id, viewer_id: owner, withEntity }),
              cv.liveOffers({ entity_id: item.supplier_entity_id, withEntity, all: true })
            ]);
            item.for_you = cg
              .offersFor(all, groups)
              .filter((x) => x.customer_group)
              .map((x) => {
                let p = null;
                try {
                  p =
                    eng && eng.promise ? eng.promise(x, { now: new Date(), timezone: zoneOfSupplier[item.supplier_entity_id], money: (n) => offerMoney(n, item.supplier_money), customer_groups: groups }) : null;
                } catch (e) {
                  log.fellBack('relationships GET /suppliers: did not parse — carried on without it', e, 'debug');
                }
                return { label: x.label, promise: p || null, scope: x.scope || 'line', exclusive: !!x.exclusive };
              });
          } catch (e) {
            log.fellBack('relationships GET /suppliers: did not parse — answered with none', e, 'debug');
            item.for_you = [];
          }
        })
      );
    } catch (e) {
      log.fellBack('relationships GET /suppliers: did not parse — carried on without it', e, 'debug');
    }
    for (const row of rows) delete row.supplier_money; /* read above for the supplier's own offer wording; not part of the answer */
    await partyFields.decorate(withEntity, owner, rows, 'supplier_entity_id', 'supplier');
    /* RAIL-146l: what the shop owes a supplier is purchase money - a login without can_see_costs gets null + cost_hidden (lib/dues-view R2), as on GET /dues and the CRM list; ONE can_see_costs read, the owner pays none */
    if (await require('../lib/cost').isCostBlind(req, owner)) rows.forEach(hideOwed);
    res.json(firm.relationsFor(req, Object.assign({ count: rows.length }, PL.pageOut('suppliers', rows, PL.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))), 'suppliers')); /* CON-165: the cut picker rows */
  } catch (err) {
    problem(req, res, failed(err, req, 'Get suppliers failed'));
  }
});

/** CRM-45: the list-row fields a supplier PATCH body saves, column -> value (partyFields.saveOwn writes, names and logs them) */
function supplierOwnFields(reqBody) {
  const fields = {};
  if ('nickname' in reqBody) fields.nickname = sanitise(reqBody.nickname || '') || null;
  if ('category' in reqBody) fields.category = sanitise(reqBody.category || '') || null;
  if ('notes' in reqBody) fields.notes = sanitise(reqBody.notes || '') || null;
  if ('preferred' in reqBody) fields.preferred = reqBody.preferred === true || reqBody.preferred === 'true';
  /* ⭐ Athi, 2026-09-10: *"while adding or may be later through edit set a flag — is he the supplier for my
     sales or is he the facilitator"*. Later matters: a shop learns what a supplier actually is by using them,
     and the first guess on the add form is often wrong. Moving the flag moves which tab they appear under and
     what a delivery from them does — a resale supplier's goods are OFFERED to the catalogue, an own_use
     supplier's never are (lib/adopt.js). ⚠️ It changes nothing already adopted; the past stays as it was. */
  if ('supply_kind' in reqBody) fields.supply_kind = reqBody.supply_kind === 'own_use' ? 'own_use' : 'resale';
  return fields;
}

const SUPPLIER_PATCH_KEYS = PARTY_KEYS.concat(['category', 'notes', 'supply_kind', 'display_name', 'preferred']);
// Update owner-side fields on a supplier relationship — your naming / preferred / notes / category.
// Does NOT touch the supplier's own entity (that's theirs). Only the fields the owner controls.
// @does A supplier id and the owner's own fields (nickname, category, notes, preferred) -> we save them on the shop's side only, never on the supplier -> the updated supplier.
router.patch(
  '/suppliers/:id',
  [
    body('nickname').optional({ nullable: true }).trim().isLength({ max: 80 }),
    body('category').optional({ nullable: true }).trim().isLength({ max: 50 }),
    body('notes').optional({ nullable: true }).trim().isLength({ max: 2000 }),
    body('supply_kind').optional().isIn(['resale', 'own_use']).withMessage('supply_kind must be resale or own_use'),
    body('display_name').optional({ nullable: true }).isString().withMessage('Type the name as text').trim().isLength({ max: 120 }), // CRM-257: as POST /suppliers name (CRM-251)
    body('preferred').optional().isBoolean()
  ],
  auth,
  validateAsProblem,
  refuseUnknownKeys(SUPPLIER_PATCH_KEYS), // CRM-44: the keys the Suppliers screens send are all in the list (first, so its frozen answer is the one a stranger key gets; the schema below is closed to match)
  ...checked('PATCH /suppliers/:id'),
  async (req, res) => {
    try {
      const owner = ctx(req);
      const party = await partyPatch(req, res, 'supplier');
      if (party === false) return;
      const ownFields = supplierOwnFields(req.body);
      const renamed = await renameMinted(req, res, owner);
      if (renamed === false) return; /* a refusal was already answered */
      if (!Object.keys(ownFields).length && renamed) return res.json({ message: 'Supplier updated', display_name: renamed.name, party: await partyAnswer(owner, party, renamed.changed, renamed.party_id) });
      if (!Object.keys(ownFields).length && party) return res.json({ message: 'Supplier updated', party });
      if (!Object.keys(ownFields).length) return problem(req, res, { status: 400, ...words.nothingToUpdate('Provide nickname, category, notes, supply_kind, or preferred') });
      const saved = await withEntity(owner, (db) => partyFields.saveOwn(db, owner, 'supplier', req.params.id, ownFields, req.identity && req.identity.identity_id));
      if (!saved.party_id) return problem(req, res, { status: 404, ...words.notFound() });
      res.json({ message: 'Supplier updated', party: await partyAnswer(owner, party, (renamed ? renamed.changed : []).concat(saved.changed), saved.party_id) });
    } catch (err) {
      problem(req, res, failed(err, req, 'Update failed'));
    }
  }
);

/**
 * Remove from my list (does not affect the supplier).
 *
 * ⚠️ A LOCAL SUPPLIER'S IDENTITY IS DELIBERATELY LEFT BEHIND. Purchases, supply items and spend all point at that
 * id; deleting it would either break those references or silently orphan a year of history. Leaving it costs one
 * unreferenced row and buys something useful: re-adding the same name finds the same id again (local-identity.mint
 * looks before it mints), so the history reconnects instead of starting over.
 */
// @does A supplier id from the owner -> we hide that supplier from the lists, keeping chits and history -> a removed message; owner only.
router.delete('/suppliers/:id', auth, ...checked('DELETE /suppliers/:id'), async (req, res) => {
  try {
    /* R8: owner only, refused with money open, and it HIDES (CRM's ownFields remove) — a staff login can no longer delete a supplier the shop owes */
    if (!isOwner(req)) return problem(req, res, { status: 403, ...words.ownerOnly() });
    const owner = ctx(req);
    const row = await withEntity(owner, (db) =>
      db.query(`SELECT supplier_entity_id FROM supplier_list WHERE supplier_list_id = $1 AND owner_entity_id = $2`, [req.params.id, owner])
    );
    if (row.rows.length === 0) return problem(req, res, { status: 404, ...words.notFound() });
    await require('../lib/crm').removeParty(owner, row.rows[0].supplier_entity_id);
    res.json({ message: 'Supplier removed' });
  } catch (err) {
    problem(req, res, removeFault(err, req)); /* a refusal of the CRM's own remove keeps its status, code and sentence; anything else is the 500 it always was */
  }
});

/**
 * ⭐⭐ GET /api/relationships/suppliers/availability?q=<text> — ONE QUESTION, EVERY SUPPLIER (backlog 8).
 *
 * Athi, 2026-08-16: *"do we have a chance to seach the product under all the suppliers, similar to network?"* →
 * *"we need to have endpoint, keep it as backlog and build it."*
 *
 * Shipped first as a CLIENT-SIDE FAN-OUT — the browser fetched every supplier's whole catalogue and filtered
 * locally. Correct and honest, and the wrong shape past a couple of dozen suppliers: N sequential whole-catalogue
 * round trips to answer one word.
 *
 * ── THE THREE-STATE ANSWER IS THE WHOLE VALUE ───────────────────────────────────────────────────────────────────
 * `has` · `nocat` · `miss`, and they must stay three.
 *   · **has**   — their catalogue was read and the product is in it
 *   · **nocat** — they have published no catalogue, so WE CANNOT TELL. Not "no".
 *   · **miss**  — their catalogue was read and the product is not in it. This one IS "no".
 * ⚠️ Collapsing `nocat` into `miss` is the same lie as drawing an unreported store as 0 stock in
 * lib/availability.js — *absent is not zero*, and a buyer who is told "nobody stocks it" will stop looking.
 * `err` is a fourth state for the same reason: a read that FAILED is not a supplier who does not stock it.
 *
 * ── ACCESS: PUBLIC TIER, DELIBERATELY ───────────────────────────────────────────────────────────────────────────
 * ⚠️ This calls the SAME `buildPublicView` the anonymous storefront uses, with the same viewer, so it returns no
 * more than anyone could read without a session. That is load-bearing, not incidental: adding a supplier is
 * UNILATERAL (see POST /suppliers — no consent from the supplier), so "related" is SELF-ASSERTED and must not
 * authorise anything. ⚠️ A server-side join is exactly where that would quietly widen, because nothing on screen
 * would show it had. A tier that shows more needs bilateral consent, which supplier_list does not model.
 *
 * ⚠️ Declared BEFORE `/suppliers/:supplier_entity_id/...` so a literal path can never be read as an id.
 */
const AVAIL_CONCURRENCY = 6; // enough to hide latency, low enough not to stampede our own DB
const AVAIL_HITS_PER_SUPPLIER = 6;
// @does A search word of two letters or more -> we look across the catalogues of the shop's own suppliers -> which suppliers stock it and the matching items.
router.get('/suppliers/availability', auth, ...checked('GET /suppliers/availability'), async (req, res) => {
  try {
    const owner = ctx(req);
    const text = textOf(req.query.q)
      .toLowerCase();
    /* Two characters, same floor as the panel. A one-letter query matches most catalogues and answers nothing. */
    if (text.length < 2) return res.json({ q: text, results: [], count: 0, searched: 0 });

    const sup = await withEntity(owner, (db) =>
      db.query(
        /* ⚠️ The SAME columns the single-catalogue route selects. buildPublicView reads `business_status` for the
         shop block; selecting a narrower row here would build a subtly different view from the same resolver. */
        `SELECT sl.supplier_list_id, sl.nickname, sl.preferred,
              i.identity_id AS supplier_entity_id, i.bridge_id, i.user_id, i.display_name, i.currency_code,
              i.business_status,
              ops.shop_has_catalogue(i.identity_id) AS has_catalogue /* SEC-75: b861 definer */
         FROM supplier_list sl
         JOIN identities i ON i.identity_id = sl.supplier_entity_id
        WHERE sl.owner_entity_id = $1 AND ${require('../lib/party-live').liveSql('sl')}
          AND COALESCE(i.sealed, false) = false
          /* ⚠️ NOT LOCAL SUPPLIERS (b218). "Who stocks this?" is answered by reading catalogues, and a local
             supplier has none — including them would spend a read per row to learn nothing and then report "no",
             which reads as "they don't stock it" rather than "we cannot ask them". Silence is the truer answer. */
          AND COALESCE(i.identity_type, 'entity') <> 'local'
        ORDER BY sl.preferred DESC, sl.created_at DESC`,
        [owner]
      )
    );

    const viewer = req.identity && req.identity.bridge_id;
    const deps = {
      query,
      withEntity,
      catalogueBuild,
      orderInput,
      identity: require('../lib/identity'),
      catalogueRead: require('../lib/catalogue-read'),
      container: require('../lib/container'),
      visibilityCap: require('../lib/visibility-cap'),
      viewer
    };

    /* NET-39: ONE product matcher, shared with the cross-installation search (lib/business-search) */
    const matches = (p) => require('../lib/business-search').productMatches(p, text);

    /* one shape for a catalogue read here or answered from another installation */
    const rowFrom = (base, s, view) => {
      const hits = (view.items || []).filter(matches);
      return Object.assign(base, {
        state: hits.length ? 'has' : 'miss',
        /* ⚠️ `currency_code`, not `currency` — that is the key buildPublicView emits (catalogue-view.js:288).
           Reading `.currency` would have silently fallen through to the identities column, which is usually
           the same value, so the mistake would have been invisible until a shop overrode it. */
        currency: (view.shop && view.shop.currency_code) || s.currency_code || null,
        total_items: (view.items || []).length,
        hits: hits.slice(0, AVAIL_HITS_PER_SUPPLIER).map((item) => {
          const d = (item && item.item_data) || item || {};
          return {
            item_id: item.item_id || null,
            name: d.name || d.product || 'item',
            unit: d.unit || 'unit',
            price: d.price == null ? null : d.price,
            code: d.code || d.sku || d.hsn || null
          };
        }),
        more: Math.max(0, hits.length - AVAIL_HITS_PER_SUPPLIER)
      });
    };
    const askElsewhere = require('../lib/remote-catalogue').forPage();
    const noCatalogueHere = async (base, s) => {
      try {
        const far = await askElsewhere({ identity_id: s.supplier_entity_id, bridge_id: s.bridge_id, display_name: s.display_name, currency_code: s.currency_code });
        if (far.view) return rowFrom(base, s, far.view);
        if (far.unasked) return Object.assign(base, { state: 'err', hits: [], error: far.unasked });
        return Object.assign(base, { state: 'nocat', hits: [] });
      } catch (e) {
        return Object.assign(base, { state: 'err', hits: [], error: safeErr(e) });
      }
    };

    const one = async (s) => {
      const base = {
        supplier_list_id: s.supplier_list_id,
        supplier_entity_id: s.supplier_entity_id,
        bridge_id: s.bridge_id,
        display_name: s.display_name,
        nickname: s.nickname,
        preferred: s.preferred,
        currency: s.currency_code || null
      };
      if (!s.has_catalogue) return noCatalogueHere(base, s); /* NET-80: the row of a seller elsewhere is empty here, so ask where it lives */
      try {
        const view = await catalogueView.buildPublicView(
          Object.assign(
            {
              entity: {
                identity_id: s.supplier_entity_id,
                display_name: s.display_name,
                bridge_id: s.bridge_id,
                currency_code: s.currency_code,
                business_status: s.business_status
              }
            },
            deps
          )
        );
        /* ⚠️ `available:false` is NOT `miss`. The schema exists but the shop is not showing — that is the same
           "cannot tell" as having published nothing, and reporting it as "does not stock it" would be a guess. */
        if (!view.available) return Object.assign(base, { state: 'nocat', hits: [] });
        return rowFrom(base, s, view);
      } catch (e) {
        /* ⚠️ One unreadable supplier must not fail the whole answer — the other forty are still worth having. */
        return Object.assign(base, { state: 'err', hits: [], error: safeErr(e) });
      }
    };

    /* Bounded concurrency: the client's version was strictly sequential, which is what made 50 suppliers slow. */
    const rows = sup.rows,
      results = new Array(rows.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(AVAIL_CONCURRENCY, rows.length) }, async () => {
        for (;;) {
          const i = next++;
          if (i >= rows.length) return;
          results[i] = await one(rows[i]);
        }
      })
    );

    res.json(
      Object.assign(
        { q: text, count: results.filter((item) => item && item.state === 'has').length, searched: rows.length },
        PL.pageOut('results', results, PL.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))
      )
    );
  } catch (err) {
    problem(req, res, failed(err, req, 'Supplier availability failed'));
  }
});

// Fetch a supplier's catalogue (schema fields + products) to draft an order chit (D-059).
// Mirrors the PHP supplierCompose flow: select supplier -> see their catalogue -> compose.
// @does A supplier id from the shop's own list -> we read that supplier's catalogue columns and products for drafting an order -> the catalogue, or not-on-your-list.
router.get('/suppliers/:supplier_entity_id/catalogue', auth, ...checked('GET /suppliers/:supplier_entity_id/catalogue'), async (req, res) => {
  try {
    const supplierEntityId = req.params.supplier_entity_id;
    /* SEC-91: a shop reads a supplier's catalogue only from ITS OWN supplier list (or its own); a stranger and an unknown id get the same refusal, so no name or id of anyone else comes back */
    const linked = String(supplierEntityId) === String(ctx(req)) || (await withEntity(ctx(req), (db) => db.query(`SELECT 1 FROM supplier_list WHERE owner_entity_id = $1 AND supplier_entity_id = $2`, [ctx(req), supplierEntityId]))).rows.length > 0;
    if (!linked) return problem(req, res, { status: 404, ...words.notOnYourList() });
    const sup = await query(
      `SELECT identity_id, display_name, bridge_id, currency_code, business_status
       FROM identities WHERE identity_id = $1 AND identity_type = 'entity' AND COALESCE(sealed, false) = false`,
      [supplierEntityId]
    );
    const supplier = sup.rows[0] || null;
    if (!supplier) return problem(req, res, { status: 404, ...words.notOnYourList() });
    /* NET-39: a supplier on ANOTHER installation is a stub row here; its catalogue is the seller's own public view, asked for over the signed door */
    const remote = await require('../lib/remote-catalogue').forSupplier(supplier);
    if (remote) return res.json(remote);
    // ── ONE CATALOGUE READ (SPEC-one-path-many-principals) ────────────────────────────────────────────────────
    // This used to be a second, older implementation of "read a catalogue": it returned only the supplier's OWN
    // catalogue_items and knew nothing of `finishes` (where published/adopted TEMPLATES live) or `order_input` (the
    // declaration), so a buyer could not even learn what a form asks for. Proven live by scripts/journey-supplier-hop.js.
    // It now calls the SAME resolver the public storefront uses, so a new surface is a new principal, not a new endpoint.
    //
    // ACCESS: this returns exactly the ANONYMOUS storefront payload — no more. That is deliberate and load-bearing:
    //   • GET /api/catalogue/:bridge_id is PUBLIC, so everything here is already world-readable; serving it to a
    //     logged-in entity adds ZERO exposure, and the F7 concern (reading another entity's catalogue via the :id in
    //     the URL) is satisfied by the fact that anyone could read it anonymously anyway.
    //   • Adding a supplier is UNILATERAL (POST /suppliers inserts with no consent from the supplier), so being
    //     "related" is SELF-ASSERTED and must NOT authorise anything beyond public. A tier that shows more needs
    //     bilateral consent, which supplier_list does not model. Do not add one until it does.
    const view = await catalogueView.buildPublicView({
      entity: supplier,
      asOwner: String(supplierEntityId) === String(ctx(req)) /* an entity reading its OWN catalogue sees it whole — Record a sale, Our own stock (2026-09-05) */,
      query,
      withEntity,
      catalogueBuild,
      orderInput,
      identity: require('../lib/identity'),
      catalogueRead: require('../lib/catalogue-read'),
      container: require('../lib/container'),
      visibilityCap: require('../lib/visibility-cap'),
      // The reader, so a NETWORK-tier catalogue resolves for a fellow member. A supplier link alone still sees
      // exactly public — membership is decided by the network tree, not by this list.
      viewer: req.identity && req.identity.bridge_id,
      /* ⭐ AND WHO THEY ARE TO THIS SELLER (2026-09-06): customer-only offers reach a reader the SELLER's customer list names — the seller's
         own record of a trade or a placement, so the bilateral precondition above holds; a supplier link by itself still sees exactly public. */
      viewer_id: ctx(req)
    });
    if (!view.available) return res.json({ supplier, schema: null, fields: [], items: [], groups: [], finishes: [] });
    /* ⚠️ THE WHOLE VIEW, NOT A HAND-PICKED SUBSET (Athi, 2026-09-05: "still offer not appearing?"). This list named nine
       fields and left out `offers` and `categories`, so a buyer's Suppliers screen never received the seller's live offers
       while the storefront — the same view — did. One source of truth means one projection: everything the view says. */
    res.json(Object.assign({ supplier }, view));
  } catch (err) {
    problem(req, res, failed(err, req, 'Get catalogue failed'));
  }
});

// ── CUSTOMERS (auto-added — D-065; segment computed on read — D-067) ──

/** the seller's named groups — for the Customers pane's chips and the offer editor's "Only for" picker. Before the customers/:id routes. */
// @does Nothing but the signed-in shop -> we read the customer group names it has made -> the group names.
router.get('/customers/groups', auth, async (req, res) => {
  try {
    res.json(await customerGroups.namesOf({ seller_id: ctx(req), withEntity }));
  } catch (err) {
    problem(req, res, failed(err, req, 'Get groups failed'));
  }
});
// @does Optional segment filter -> we list the shop's customers with their segment, contacts and groups -> the customers.
router.get('/customers', grantFront, auth, ...checked('GET /customers'), require('../lib/seat-cut').edge('GET /api/relationships/customers'), async (req, res) => {
  try {
    const owner = ctx(req);
    const segment = (req.query.segment || '').trim();
    // B1 RLS: customer_list is owner-scoped (owner_entity_id) -> withEntity(me).
    /* the groups column may not be migrated yet: ask with it, and once more without on 42703 */
    let _g = true,
      _seg = customerGroups.SEGMENT_SQL;
    const _email = require('../lib/party-contact').emailSql('i', '$1', await require('../lib/party-contact').ready());
    /** the customer list read, run again by the loop below when a column or table is not migrated yet */
    const _run = () =>
      withEntity(owner, (db) =>
        db.query(
          `SELECT cl.customer_list_id, cl.customer_type, cl.added_via,
              cl.txn_count, cl.last_txn_at, ${frag(_g ? 'cl.groups,' : '')}
              i.identity_id AS customer_identity_id, i.bridge_id, i.user_id, i.display_name,
              ${frag(_email)} AS email, i.phone, i.otp_contact, i.created_at AS customer_since, i.identity_type, i.owner_scope,
              ${frag(_seg)} AS segment,
              /* ⭐ can bills reach them (lib/istest mayTradeSql, b249's rule) — the CRM table's "one-sided" mark */
              ${frag(require('../lib/istest').mayTradeSql('i', '$1'))} AS on_rail
       FROM customer_list cl
       JOIN identities i ON i.identity_id = cl.customer_identity_id
       WHERE cl.owner_entity_id = $1
         AND ${frag(customerGroups.NOT_SELF_CUSTOMER_SQL)}
         AND ${frag(customerGroups.CUSTOMER_ROLE_SQL)}
       ORDER BY cl.last_txn_at DESC NULLS LAST`,
          [owner]
        )
      );
    /* no party_item yet (42P01) → the segment without high_value, as before b273 */
    let read;
    for (let count = 0; !read && count < 3; count++) {
      try {
        read = await _run();
      } catch (e) {
        if (e && e.code === '42703' && _g) _g = false;
        else if (e && e.code === '42P01' && _seg !== customerGroups.SEGMENT_SQL_BASE) _seg = customerGroups.SEGMENT_SQL_BASE;
        else throw e;
      }
    }
    const rows = (segment ? read.rows.filter((item) => item.segment === segment) : read.rows).map((item) =>
      Object.assign(item, { groups: Array.isArray(item.groups) ? item.groups : [] })
    );
    await partyFields.decorate(withEntity, owner, rows, 'customer_identity_id', 'customer');
    rows.forEach((item) => { item.phone = require('../lib/party-phone').phoneOf(item); delete item.otp_contact; }); /* drift 35a: customer dues are books money, null + cost_hidden for the seat GET /dues refuses, as GET /crm/parties; lens-sec 1129: the login phone is not a contact */ /* lens-sec 1129 (23b4c8830): the login phone is never a party's contact; decorate has used it for a minted party's phone above, the column itself is not sent */
    res.json(firm.relationsFor(req, Object.assign({ count: rows.length, groups_migrated: _g }, PL.pageOut('customers', rows, PL.firstPageOf(req.query, PAGE_DEFAULT, PAGE_MAX))), 'customers')); /* CON-165: a firm seat under a grant reads the cut picker rows */
  } catch (err) {
    problem(req, res, failed(err, req, 'Get customers failed'));
  }
});

/**
 * ⭐⭐ WHAT THIS CUSTOMER HOLDS, AND WHAT IT MEANS.
 *
 * Athi, 2026-09-10: *"can we showcase rewards accumulated in customer and supplier screen? Otherwise how anyone
 * knows the value of the rewards and its interpretation."*
 *
 * ⭐ THE INTERPRETATION IS THE POINT, and it is why this returns sentences and a money value rather than a number.
 * "412 points" tells a shopkeeper nothing — it does not say what the shop owes, what the customer can do with it,
 * or whether it is about to disappear. So the answer carries: what the shop owes (the liability, at the declared
 * rate), what it converts into in the shop's own words, and how it was earned.
 *
 * ⚠️ THE LIABILITY IS THE SHOPKEEPER'S NUMBER, and it is a real one — points outstanding are money the shop has
 * promised and not yet paid. A screen that showed only the count would be hiding a debt from the person carrying it.
 */
// @does A customer id in -> we read their reward points with their worth, the next reward and recent movements -> the points picture, or no programme.
router.get('/customers/:id/rewards', auth, ...checked('GET /customers/:id/rewards'), async (req, res) => {
  try {
    const owner = ctx(req);
    const rewards = require('../lib/rewards');
    const store = require('../lib/reward-store');
    const holder = { scheme: 'identity', value: String(req.params.id || '') };
    if (!holder.value) return problem(req, res, { status: 400, ...words.needCustomerId() });
    const b = await store.balance(owner, holder, withEntity);
    if (!b.programme)
      return res.json({
        programme: null,
        points: b.points /* a given point is a promise: still held with no programme (Athi 28 Nov 2026) */,
        /* ⚠️ NOT AN ERROR AND NOT AN EMPTY BOX. Most shops run no programme; the pane says so plainly. */
        says: b.points ? 'Held, not redeemable until a programme runs. The points already given stay valid.' : 'This shop does not run a points programme.'
      });
    /**
     * ⭐⭐ worthOf IS THE INTERPRETATION, and it already existed — it says what the balance is worth in money, what
     * it is already enough for, and what the NEXT reward is and how far off. I nearly wrote a second function for
     * this. Athi's standing rule is to reuse what CB already has rather than invent again, and this is exactly the
     * case it is aimed at: the answer was in the engine, one call away, better than what I would have written.
     * ⚠️ NO ctx.money HERE — a pure module has no currency, so the caller formats. The pane does it in the browser
     * where the shop's own locale is, and this returns the bare figure beside the sentence.
     */
    const w = rewards.worthOf(b.programme, b.points, {});
    res.json({
      programme: b.programme.name,
      points: b.points,
      worth: b.worth,
      negative: b.negative,
      earns: rewards.describeEarn(b.programme, {}),
      says: w.says,
      reach: w.reach,
      next: w.next,
      money_known: w.moneyKnown,
      expires_months: b.programme.expires_months || null,
      /* the last movements, so "where did those come from" has an answer on the same screen */
      recent: b.entries.slice(0, 12),
      expired_now: b.expired.reduce((total, e) => total + Math.abs(e.points), 0)
    });
  } catch (err) {
    /* ⚠️ BEFORE THE MIGRATION IS RUN the table does not exist, and a CRM pane must not break because of it */
    if (err && err.code === '42P01') return res.json({ programme: null, points: 0, says: 'Rewards are not switched on yet.' });
    problem(req, res, failed(err, req, 'Get rewards failed'));
  }
});

/**
 * addLocalCustomer(owner, body) → { refusal } (a spec for problem()) | { answer } — the NAME half of POST /customers: the phone through its one check, the tax id (CRM-244: bounded always, the pack's check only for a
 * STATED country), then the one add-customer on one transaction. CRM-247: a name that matches a DELETED customer brings that customer back (the answer says so, with restored: true).
 * ⭐ phone and GSTIN go where the till's customer query already reads them: identities.otp_contact (as phone) and .gstn, no schema change.
 */
async function addLocalCustomer(owner, body) {
  const ident = require('../lib/local-identity');
  const localName = sanitise(String(body.name || '').trim());
  const typedPhone = ident.phoneOf(body.phone); /* ⭐ CRM-MINT1: the one phone check (it was 6–20 characters here, ≥ 8 digits everywhere else) */
  if (typedPhone.bad) return { refusal: { status: 400, ...words.badPhone() } };
  const taxId = partyFields.doorTaxId(sanitise(String(body.gstin || '')), body.country);
  if (taxId.why) return { refusal: { status: 400, ...words.badTaxId(taxId.why) } };
  const phone = typedPhone.phone,
    gstin = taxId.value || '';
  /* ⭐ CRM-MINT1: mint · contact · list row · number — the one add-customer, one transaction */
  const added = await withEntity(owner, (conn) => ident.addCustomer(conn, owner, { name: localName, phone, gstin, via: 'manual' }));
  if (added.refused) return { refusal: mintRefusal(added.refused) };
  if (added.exists) return { refusal: { status: 409, ...words.listed(ident.existsWords(added, localName + ' is already in your customer list')) } };
  const local = added.local;
  const why = 'not on ChitBridge — bills stay with you';
  return {
    answer: {
      message: 'Customer added — ' + why,
      ...restoredAnswer(added.restored, local.display_name),
      customer: {
        customer_list_id: added.customer_list_id,
        customer_identity_id: local.identity_id,
        display_name: local.display_name,
        user_id: local.user_id,
        bridge_id: local.bridge_id,
        segment: 'new',
        added_via: 'manual',
        party_no: added.party_no,
        phone: phone || null,
        gstin: gstin || null,
        on_rail: false,
        one_sided: { why }
      }
    }
  };
}

/**
 * ⭐ ADD A CUSTOMER BY HAND (Athi, 2026-09-06: "Chola Auto Care should be coming as a customer — can we add a + icon to include a customer?").
 * The list filled itself only from trades (storefront order, a bill, since today a Suppliers-menu order). A seller who knows their customer
 * before the first order — to give them an "Only for" offer — adds them here: resolved the way a supplier is (User ID · bridge id · email),
 * never yourself, 'manual', no transactions yet (segment reads "new" until the count says otherwise).
 */
// @does A User ID or email for a ChitBridge business, or a name for a local customer -> we add them to the shop's customer list -> the new customer.
router.post(
  '/customers',
  [
    body('handle').optional().isString().withMessage('The User ID must be text').trim(),
    body('name').optional().isString().withMessage('Type the name as text').trim(), // CRM-251: an object or a number was minted as "[object Object]"
    body().custom((b) => {
      if (!String((b && b.handle) || '').trim() && !String((b && b.name) || '').trim())
        throw new Error('Give a User ID or email for a ChitBridge business, or a name for a local customer');
      return true;
    })
  ],
  auth,
  validateAsProblem,
  ...checked('POST /customers'),
  async (req, res) => {
    try {
      const owner = ctx(req),
        handle = textOf(req.body.handle);
      /* ⭐⭐ A NAME, NOT AN ID (Athi, 2026-10-02): a walk-in regular who is not on ChitBridge. The counter allows On credit only for a
         customer the shop KNOWS (till.html custKnown), and the snapshot lists every customer_list row — so a named row is what makes
         credit possible. The supplier door's own path: lib/local-identity.mint (kind 'cus') gives an ordinary entity row with a
         `~owner.cus-nnnn` handle, never a recipient (handle.isMinted), so a bill to them is one-sided: recorded and booked, not sent. */
      if (!handle) {
        const added = await addLocalCustomer(owner, req.body);
        return added.refusal ? problem(req, res, added.refusal) : res.json(added.answer);
      }
      /* ⚠️ Same fence as the supplier add: a `~` handle is a party some OTHER business minted, and it resolves by
         user_id like any entity. Answer as if it does not exist rather than confirming the guess. */
      if (require('../lib/handle').isMinted(handle)) return problem(req, res, { status: 404, ...words.noBusiness() });
      const who = await query(
        `SELECT identity_id, display_name, user_id, bridge_id FROM identities
          WHERE (bridge_id = $1 OR LOWER(user_id) = LOWER($1) OR LOWER(email) = LOWER($1)) AND ${A_BUSINESS}
          LIMIT 1`,
        [handle]
      );
      if (who.rows.length === 0) return problem(req, res, { status: 404, ...words.noBusiness() });
      const c = who.rows[0];
      if (c.identity_id === owner) return problem(req, res, { status: 400, ...words.addSelf() });
      const r = await withEntity(owner, (db) =>
        db.query(
          `INSERT INTO customer_list (owner_entity_id, customer_identity_id, customer_type, added_via, txn_count, last_txn_at)
         VALUES ($1, $2, 'entity', 'manual', 0, NULL)
         ON CONFLICT (owner_entity_id, customer_identity_id) DO NOTHING
         RETURNING customer_list_id`,
          [owner, c.identity_id]
        )
      );
      if (r.rows.length === 0) return problem(req, res, { status: 409, ...words.listed('Already in your customer list') });
      /* ⭐ ADDED, AND TOLD WHETHER BILLS CAN REACH THEM (Athi, 2026-10-02 — two bills sat pending for customers this door let
         in without a word). lib/istest mayTrade, b249's rule: inactive or another sandbox → the sale is still recorded and
         booked, only their copy is not sent. Said here, before the first bill, not discovered at the counter. */
      const trade = await require('../lib/istest').mayTrade(owner, c.identity_id);
      const custNo = await numberParty(owner, c.identity_id);
      res.json({
        message: trade.ok ? 'Customer added' : 'Customer added — bills to them stay here only: ' + trade.why,
        customer: {
          customer_list_id: r.rows[0].customer_list_id,
          customer_identity_id: c.identity_id,
          display_name: c.display_name,
          user_id: c.user_id,
          bridge_id: c.bridge_id,
          segment: 'new',
          added_via: 'manual',
          party_no: custNo,
          on_rail: !!trade.ok,
          ...(trade.ok ? {} : { one_sided: { why: trade.why } })
        }
      });
    } catch (err) {
      problem(req, res, failed(err, req, 'Add customer failed'));
    }
  }
);

/**
 * ⭐ PLACE A CUSTOMER IN NAMED GROUPS (decision 2, 2026-09-06). POST /customers/:id/groups { groups: ['dealers', 'wholesale'] } replaces the
 * customer's set. Names are cleaned (customer-groups.cleanGroups). Without the migration the answer is 409 and says which file to run.
 */
// @does A customer id and a list of group names -> we replace that customer's groups with the cleaned names -> ok and the groups; not for API keys.
router.post('/customers/:id/groups', auth, ...checked('POST /customers/:id/groups'), async (req, res) => {
  try {
    if (req.api_key) return problem(req, res, { status: 403, ...words.keyFence() });
    const owner = ctx(req);
    /* CRM-233: groups is a LIST of names. A value that is not a list (a string, an object, a number) is refused in words and the customer's groups stay as they were (cleanGroups turned it into [] and cleared them).
       A body with no `groups` key at all keeps its old answer (held for the owner: the frozen answers of tests/api-problem-relationships) */
    const sent = req.body && req.body.groups;
    if (sent !== undefined && !Array.isArray(sent)) return problem(req, res, { status: 400, ...words.groupsNotList() });
    const groups = customerGroups.cleanGroups(sent);
    const saved = await withEntity(owner, (db) => customerGroups.setGroups(db, owner, req.params.id, groups));
    if (!saved.rows.length) return problem(req, res, { status: 404, ...words.notFound() });
    res.json({ ok: true, groups: saved.rows[0].groups });
  } catch (err) {
    if (err && err.code === '42703') return problem(req, res, { status: 409, ...words.groupsNotMigrated() });
    problem(req, res, failed(err, req, 'Set groups failed'));
  }
});

// Manual segment override (optional)
const CUSTOMER_PATCH_KEYS = PARTY_KEYS.concat(['segment_override', 'name']);
// @does A customer id and a segment override or party fields -> we save the change on the shop's side -> the updated customer.
router.patch(
  '/customers/:id',
  [body('segment_override').optional().isIn(['high_value', 'regular', 'new', 'inactive'])],
  auth,
  validateAsProblem,
  refuseUnknownKeys(CUSTOMER_PATCH_KEYS), // CRM-44, first: its frozen answer is the one a stranger key gets; the schema below is closed to match
  ...checked('PATCH /customers/:id'),
  async (req, res) => {
    try {
      const owner = ctx(req);
      const party = await partyPatch(req, res, 'customer');
      if (party === false) return;
      if (!('segment_override' in (req.body || {}))) {
        if (party) return res.json({ message: 'Customer updated', party });
        return problem(req, res, {
          status: 400,
          ...words.nothingToUpdate('Provide segment_override or a party field (legal_name, nickname, phone, email, credit_days, credit_limit, state_code, tax_ids)')
        });
      }
      const saved = await withEntity(owner, (db) =>
        partyFields.saveOwn(db, owner, 'customer', req.params.id, { segment_override: req.body.segment_override }, req.identity && req.identity.identity_id)
      );
      if (!saved.party_id) return problem(req, res, { status: 404, ...words.notFound() });
      res.json({ message: 'Segment updated', party: await partyAnswer(owner, party, saved.changed, saved.party_id) });
    } catch (err) {
      problem(req, res, failed(err, req, 'Update segment failed'));
    }
  }
);

/**
 * ── COUNTERPARTY SCORECARD ──────────────────────────────────────────────────────────────────────────────────────
 * Athi, 2026-08-10, after the procurement research: build the counterparty scorecard.
 *
 * ⚠️ IT ASKS NOBODY FOR DATA, AND THAT IS THE WHOLE POINT. Every ERP supplier scorecard is built from ONE side's
 * records, which is why suppliers argue with them. Here both parties hold matching copies of every chit counted, so
 * the supplier can run the same arithmetic against their own rows and reach the same answer. A scorecard nobody can
 * dispute is a different object from a scorecard you have to defend.
 *
 * ⚠️ AND IT SCORES BEHAVIOUR, NOT WORTH — no single 0-100 grade. One number invites a ranking, a ranking invites a
 * decision, and that decision would rest on a weighting nobody agreed to. The components are reported instead.
 *
 * GET /api/relationships/scorecard            — everyone you have actually traded with
 * GET /api/relationships/scorecard/:entity_id — one counterparty, in depth
 */
const select = require('../lib/select');
const costView = require('../lib/cost-view'); /* RAIL-146k: the ONE way a route measures (a cost-blind reader's money stands only over the shop own sales) */
const policy = require('../lib/policy');

/** N1: an offer's amount in the SUPPLIER's own money (its stated currency; none stated → the bare amount); only a rupee supplier reads ₹ */
function offerMoney(amount, currency) {
  return require('../lib/money-words').moneyWords(require('../lib/money').toMinor(Number(amount), require('../lib/country-setup').currencyStated(currency)), currency); /* the books' one minor-unit helper */
}

/**
 * S35: has this shop a chit with the counterparty at all? A scorecard is drawn only from the chits both sides hold, so an id this shop
 * never traded with (an unknown id, another shop's stranger, a real business it has not met) is one answer, the unknown id's 404, and says
 * nothing of whether that business exists. The window's own rows answer it; only an empty window (since=) asks once more, without the window,
 * so a real counterparty with nothing in the window keeps its empty card.
 * (Kept above GET /scorecard: tests/list-paging-guard reads a route's body up to the next route, so a helper between the two would count as the list's.)
 */
async function tradedWith(shop, counterparty_id, since, windowRows) {
  if (windowRows.length || !since) return windowRows.length > 0;
  return (await select.rows(shop, { counterparty_id, limit: 1 })).length > 0;
}

// @does Optional since date -> we list every business the shop has traded with, from the chits, so none needs adding first -> counterparties to score.
router.get('/scorecard', auth, queryDay('since'), ...checked('GET /scorecard'), async (req, res) => {
  try {
    const shopId = auth.entityOf(req);
    // Derived from the CHITS, not from a saved supplier list: a supplier you have never traded with has nothing
    // to score, and a counterparty you trade with daily belongs here whether or not anyone added them.
    const list = await select.counterparties(shopId, { since: req.query.since });
    res.json({ counterparties: list, note: list.length ? undefined : 'no trades yet — nothing to score' });
  } catch (err) {
    problem(req, res, failed(err, req, 'Scorecard list failed'));
  }
});

// @does A counterparty id and optional since date -> we score how they trade with us from the shared chit copies and the shop's overdue policy -> their scorecard, or not-found.
router.get('/scorecard/:entity_id', auth, queryDay('since'), ...checked('GET /scorecard/:entity_id'), async (req, res) => {
  try {
    const shopId = auth.entityOf(req);
    const flags = await policy.get(shopId); // overdue is a POLICY, never a constant baked into a report
    const rows = await select.rows(shopId, { counterparty_id: req.params.entity_id, since: req.query.since, limit: 5000 });
    if (!(await tradedWith(shopId, req.params.entity_id, req.query.since, rows))) return problem(req, res, { status: 404, ...words.notFound() });
    const card = await costView.measureFor(req, shopId, rows, { overdue_days: flags.overdue_days, card: true });
    res.json(Object.assign({ counterparty_id: req.params.entity_id, name: (rows[0] || {}).counterparty_name || null }, card));
  } catch (err) {
    problem(req, res, failed(err, req, 'Scorecard failed'));
  }
});

router.openapi = { paths: contract.pathsOf(), schemas: {} };

module.exports = router;
