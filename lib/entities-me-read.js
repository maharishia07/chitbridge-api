'use strict';
/**
 * @stage tested
 * lib/entities-me-read.js — GET /api/entities/me in sections: probe the columns, read the row, add the seat and the shop's facts, the capabilities, the preferences, the visibility cap, the includes
 * OWNER     cb-platform
 * RISK      plain
 * OWNS      readMe(req) → { refusal } or { body } for the caller's own profile · the column probe · the row statement · each section as one small function
 * CALLED BY routes/entities.js (GET /me)
 * FLOW      columnsOf → readMeRow → addNetworkCount → addSeat → touchLastActive → readCapabilities → governanceAndLedger → prefsOf → visibilityOf → entityOut → includedOf → { entity, capabilities, capabilities_debug, governance, included }
 * CARD      19-onboarding-and-shop-setup/entity-kind-constitution-vertical-plan-type
 */
/**
 * Lifted out of routes/entities.js with NO change of behaviour: the same statements in the same order, the same row object mutated in the same places (one `row` is what the
 * route called result.rows[0] and _me), the same answer key for key (tests/api-problem-entities.test.cjs replays it against a golden of answers and SQL).
 */
const { frag } = require('./sql-frag');
const { query } = require('../db');
const log = require('./logger');
const auth = require('../middleware/auth');
const schema = require('./schema');
const contract = require('./entities-contract');
const visibilityCap = require('./visibility-cap');
const devOtp = require('./dev-otp');
const { textOf } = require('./input-hygiene');
const { safeErr } = require('./respond');
const { governanceAndLedger, packLocaleOf } = require('./entities-me');

const COLUMNS = ['timezone', 'supplies', 'storefront_access', 'locale_prefs', 'ui_prefs', 'policy_flags', 'catalogue_visibility', 'plan', 'params_override'];

/* ⚠️⚠️ THE PROBE BELONGS IN THIS FUNCTION. I first put it above the /search query — a different route —
   so _tzCol was a ReferenceError here and defined where nothing used it. Same borrowed-variable class as
    this afternoon, and node --check cannot see either. b176 may not be run; a missing column is
   42703 and throws the whole query. */
/**
 * ⭐⭐ ONE PROBE FOR EIGHT COLUMNS. These were eight sequential information_schema queries issued before
 * the handler read a single row, and they were most of the 3.27 SECONDS this endpoint took — measured
 * flat across five warm calls on 2026-08-23, after Athi said the system had become slow. He suspected
 * accumulated test rows. The rows were never the cost; round trips were.
 *
 * ⚠️ The cache, the yes-forever / no-for-60s policy and the deploy-before-migration guarantee are all
 * unchanged — hasColumns writes exactly the entries hasColumn would have. Only the trip count moved.
 */
/**
 * ⭐⭐ THREE MORE COLUMNS OFF THE SAME ROW, PROBED — and they used to be TWO EXTRA ROUND TRIPS.
 *
 * Athi, 2026-08-21: *"in the code if we make multiple rounds of read, that has to be addressed."* Measured
 * by tools/round-trips.cjs: `/me` made EIGHT sequential round trips, and FOUR of them were SELECTs against
 * `identities` — the main one, then `capabilities`, then `storefront_access`, then `locale_prefs/ui_prefs`.
 * Three of the four read the SAME ROW as each other. This is the hottest endpoint on the platform: every
 * screen calls it on every boot.
 *
 * ⚠️ THEY WERE SEPARATE FOR A GOOD REASON THAT NO LONGER APPLIES, and the old comment says so plainly:
 * *"this code deploys BEFORE b165 runs — folding the column into the main query would 500 every boot in the
 * window between the two."* That was correct. It is also exactly what `lib/schema.js` was built to solve
 * this morning, after a `SELECT access_level` before b173 took co-assist sign-in down: probe what the
 * database HAS, then name only that. The two lines above already do it for `timezone` and `supplies`.
 *
 * ⚠️ PROBED INDIVIDUALLY, NOT AS A GROUP. b166 may not have run where b165 has — `locale_prefs` can exist
 * while `ui_prefs` does not, which is precisely the case the old nested fallback was written for. One probe
 * per column keeps that guarantee; a single "are the prefs there" flag would lose it.
 *
 * ⚠️ `capabilities` IS DELIBERATELY LEFT OUT. It is read for `auth.entityOf(req)` — the PARENT for an actor
 * — so for a co-assist it is a DIFFERENT ROW, and folding it in would silently hand an employee their own
 * empty capability list instead of their employer's. A round trip saved by answering the wrong question is
 * not a saving.
 */
/**
 * ⭐ FREE — `hasColumns` is ONE query for many columns, so probing a tenth costs no round trip.
 *
 * ⚠️ The app needs this BEFORE any chit is opened, because it decides which detail page a chit renders on.
 * Fetching `/entities/policy` at boot instead would put a whole extra round trip on the hottest path, which
 * is the opposite of the direction this endpoint has been moving.
 */
/* ⚠️ AND THE VISIBILITY TRIO — a THIRD read of the same row, for `catalogue_visibility, plan,
   params_override`. Same identity_id, same request: three round trips to read one row. */
/** which of the optional identities columns this database has (ONE probe for all of them) */
async function columnsOf() {
  return schema.hasColumns('identities', COLUMNS);
}

/** the caller's own row; the optional columns are selected only when the probe found them */
async function readMeRow(req, cols) {
  return query(
      `SELECT identity_id, bridge_id, display_name, email, user_id, self_copy_pref, dispute_handler_actor_id, country, currency_code, created_at, last_active_at,
              gstn, is_verified, logo_url, address, business_status,
              purpose, sort_order, address, city, lat, lng, service_km,   -- b117/b118/b119
              actor_key, phone${frag(cols.timezone ? ', timezone' : '')}${frag(cols.supplies ? ', supplies' : '')}${frag(cols.storefront_access ? ', storefront_access' : '')}${frag(cols.locale_prefs ? ', locale_prefs' : '')}${frag(cols.ui_prefs ? ', ui_prefs' : '')}${frag(cols.catalogue_visibility ? ', catalogue_visibility' : '')}${frag(cols.plan ? ', plan' : '')}${frag(cols.params_override ? ', params_override' : '')}${frag(cols.policy_flags ? ', policy_flags' : '')},
              /* ⚠️ b176 MAY NOT BE RUN. A missing column is 42703 and throws the WHOLE query — the mistake that
                 took co-assist sign-in down this morning. Selected through the probe, never named blindly. */
              /* ⭐ The parent's handle, so an employee can be shown the login they actually type: key@business.
                 A correlated subselect rather than a second round trip — this route is already on the slow
                 path Athi measured at 9.3s to open a chit, and an extra query for a label is not affordable. */
              (SELECT p.user_id FROM identities p WHERE p.identity_id = identities.parent_entity_id) AS parent_user_id,
              (SELECT json_build_object('display_name', p.display_name, 'gstn', p.gstn, 'address', p.address) FROM identities p WHERE p.identity_id = identities.parent_entity_id) AS shop /* UX-217: the shop's facts beside a seat's own row, same trip; null for an entity */
       FROM identities WHERE identity_id = $1`,
      [req.identity.identity_id]
    );
}

/**
 * ⭐⭐ AN EMPLOYEE MUST BE ABLE TO SEE THEIR OWN ACCESS. Athi, 2026-08-20: *"in the employee profile, there
 * is nothing mentioned about his access level… which one he belongs to."*
 *
 * ⚠️ The screen could not show it even if it wanted to: this response carried no hat and no access_level,
 * so the ONE fact an employee most needs about themselves — may I change things, may I answer the other
 * party — was the one fact the API withheld. A permission you cannot see is one you cannot ask to have
 * corrected, which is the whole point of "request your manager to modify if required".
 *
 * These come from req.identity, which middleware/auth.js has already read FROM THE DATABASE on this very
 * request — never from the token — so a demotion shows here immediately, and it costs no round trip.
 */
/**
 * ⭐⭐ IS THIS ENTITY'S NETWORK STOREFRONT LIVE — DERIVED, NEVER STORED. Athi, 2026-08-20: *"if you change
 * the option to network, by default it is a PRIVATE network, so no storefront. But if you have any store
 * under you is public, then the storefront will be public. This way we are avoiding another status field…
 * otherwise I was wondering how to make a private network."*
 *
 * ⭐ A PRIVATE NETWORK NEEDS NO FLAG — it is simply a network where nobody has published. The question
 * "is this network public?" already has an answer in the data, and storing a second answer beside it
 * creates the one thing this codebase keeps paying for: two facts that can disagree.
 *
 * ⚠️ ONE READ, NOT N. Athi, 2026-08-19: *"again it should not be n reads, it has to be one read only."*
 * This is a single COUNT riding on a request that was already happening — not a walk of the tree.
 *
 * ⭐ MEMBERSHIP IS IN THE HANDLE, so there is nothing to join. lib/handle.js defines a network node as
 * `root.node`, so every store under `athi` has a user_id beginning `athi.` — which is exactly what a
 * prefix match asks for.
 *
 * ⚠️ THE PREFIX IS ESCAPED. A user_id may not contain % or _ today (checkRoot allows letters, numbers and
 * dashes), but a LIKE built from user input without an ESCAPE clause is a habit that outlives the
 * validator that made it safe.
 */
/** the caller's network's public count; ABSENT (null), not zero, when it cannot be read */
async function addNetworkCount(req, row) {
  if (req.identity.identity_type === 'actor' || !row.user_id) return;
  try {
    row.network_public_count = await require('./platform-count').publicUnder(row.user_id); /* SEC-198: the platform door (a count across shops) */
  } catch (err) {
        /* ⚠️ ABSENT, NOT ZERO. A failed count must not render as "nothing under you is public" — that is a
       definite statement, and this is the absence of one. The screen shows nothing rather than a lie. */
    row.network_public_count = null; log.fellBack('entities GET /: the platform count was not read, shown as absent', err);
  }
}

/** the seat: who is asking (an actor or the entity), what the seat may open, and whether its shop is a practice */
async function addSeat(req, row) {
  if (req.identity.identity_type === 'actor') {
    Object.assign(row, { identity_type: 'actor', hat: req.identity.hat || null, access_level: req.identity.access_level || null, whole_entity: req.identity.whole_entity === true, parent_entity_id: req.identity.parent_entity_id || null });
  } else {
    row.identity_type = 'entity';
  }
  row.seat = require('./seat-abilities').seatOf(req); /* UX-221: what this seat may open on Home and in Accounts, from the SAME predicates the gates use */
  row.is_practice = await require('./people').practiceOf(auth.entityOf(req), req.identity.identity_id); /* walkfix 1119 (a): every seat reads whether its shop is a practice (the one rule, lib/people firmSql); null = unknown */
}

/**
 * ⚠️⚠️ A WRITE ON THE HOTTEST READ PATH, AND THE READER WAITED FOR IT. `last_active_at` is telemetry — no
 * part of this response depends on it — yet every profile paint blocked on an UPDATE to `identities`, the
 * busiest table in the product. Measured 2026-08-23: the floor for any authed call is ~500 ms
 * (`/entities/policy` and `/connections/list` both), and `/entities/me` was taking 3,193 ms.
 *
 * ⭐ Not awaited now. The response no longer carries the cost of recording that it happened. The write still
 * runs; if it fails nobody is blocked, and the failure is logged rather than swallowed — a "last seen"
 * stamp that quietly stops updating is a fact people later rely on.
 */
/** notes that the caller was here; never waits for it and never fails the read */
function touchLastActive(req) {
  query('UPDATE identities SET last_active_at = NOW() WHERE identity_id = $1', [req.identity.identity_id]).catch((err) =>
    log.warn('last_active_at not recorded', { id: req.id, err: err.message })
  );
}

  /**
   * ⭐⭐ FOR AN ENTITY THIS IS THE ROW WE ALREADY HAVE. `entityOf()` returns `parent_entity_id ||
   * identity_id` — so for an entity caller it IS `req.identity.identity_id`, and this was a second SELECT
   * against `identities` for the row the main query fetched a few lines above. Entities are the common
   * case; the extra trip was being paid on almost every request to the platform's hottest endpoint.
   *
   * ⚠️ AN ACTOR STILL QUERIES, AND THAT IS NOT AN OVERSIGHT. For a co-assist `entityOf()` is the PARENT —
   * a different row entirely. Reading `_me.capabilities` for them would hand an employee their own (empty)
   * capability list instead of their employer's, silently removing every capability-gated nav item. A round
   * trip saved by answering the wrong question is not a saving.
   */
/** the entity's capability selection and the shop's own facts (an actor's answer carries the SHOP's zone, currency, country and GSTIN); { capabilities, capabilities_debug } */
async function readCapabilities(req, row, cols) {
  let capabilities = [], capabilities_debug = 'ok';
  try {
    const shopId = auth.entityOf(req);
    const shop = shopId === req.identity.identity_id && row ? { rows: [row] } : await require('./me-shop').shopRowOf(shopId, cols.timezone); /* DRIFT 29: an actor's answer carries the SHOP's zone/currency/country/GSTIN */
    Object.assign(row, require('./me-shop').shopScoped(shop.rows[0], shopId !== req.identity.identity_id));
    capabilities = (shop.rows[0] && shop.rows[0].capabilities) || [];
    capabilities_debug =
      (shop.rows[0] ? 'rows=1' : 'rows=0') + ' eid=' + String(shopId).slice(0, 8) + ' raw=' + JSON.stringify(shop.rows[0] ? shop.rows[0].capabilities : null);
  } catch (err) {
    capabilities_debug = 'unavailable'; log.fellBack('entities GET /me: the capability read failed — carried on without it', err);
  }
  return { capabilities, capabilities_debug };
}

/**
 * ⭐⭐ READ FROM THE ROW WE ALREADY HAVE — these were TWO EXTRA ROUND TRIPS against `identities` for the
 * SAME identity_id the main SELECT above just fetched. On the hottest endpoint on the platform.
 *
 * ⚠️ THE SELF-HEALING DEFAULTS ARE UNCHANGED AND THEY ARE NOT COSMETIC. Absent `storefront_access`,
 * 'browse' is what b77 established. Absent `locale_prefs`, `{}` means "never chosen", which CBLocale.hydrate
 * treats as "keep what this device has" — NOT as "chose the default". A column that is missing and a column
 * that is empty must keep answering differently, and folding the reads together must not blur them.
 *
 * ⚠️ THE PARTIAL-MIGRATION CASE STILL DEGRADES TO LESS, NEVER TO NOTHING. The old code nested a
 * try/catch so that b166 missing where b165 had run still returned the language. Per-column probes give the
 * same guarantee structurally: `locale_prefs` is selected when it exists whether or not `ui_prefs` does.
 */
/* ⚠️ Absent the column, `{}` — which reads as "never chosen" and lets every default apply, the same shape
   locale_prefs uses above. Never a guessed value: a made-up preference is worse than no preference. */
/** the stored preferences, each only when its column exists; {} reads as "never chosen" so every default applies */
function prefsOf(row, cols) {
  return {
    storefront_access: cols.storefront_access ? row.storefront_access || 'browse' : 'browse',
    locale_prefs: (cols.locale_prefs && row.locale_prefs) || {},
    ui_prefs: (cols.ui_prefs && row.ui_prefs) || {},
    policy_flags: (cols.policy_flags && row.policy_flags) || {}
  };
}

/** the plan's menu from the active constitution; null when it cannot be read (the cap then reads the plan alone) */
async function planMenuOf() {
  try {
    const constitution = await require('../routes/governance').loadActiveConstitution();
    return constitution && constitution.plan_menu;
  } catch (err) {
    log.fellBack('entities GET /me: the helper failed — carried on without it', err);
    return null;
  }
}

  /* ⭐ THE ROW IS ALREADY IN HAND — see the probe note above. This was the THIRD SELECT against `identities`
     for the same identity_id inside one request. */
/** the catalogue visibility the shop may use: the cap its plan allows and the choice inside it (public when the read fails) */
async function visibilityOf(row) {
  let catalogue_visibility = 'public';
  let visibility_cap = { max: 'public', by: null, enforced: false, reason: '' };
  try {
    const planMenu = await planMenuOf();
    visibility_cap = visibilityCap.capOf({ plan: row.plan, planMenu, paramsOverride: row.params_override || {} });
    catalogue_visibility = visibilityCap.effective(row.catalogue_visibility, visibility_cap);
  } catch (err) {
    log.fellBack('entities GET /me: the read failed — carried on without it', err); /* pre-b114 → the default above */
  }
  return { catalogue_visibility, visibility_cap };
}

  /* ⚠️ SEQUENTIAL, NOT Promise.all. The pool is max:10 and these each open their own transaction — three
     in parallel per request means two concurrent readers want six connections. The win here is removing
     three HTTP round trips, not three DB ones; parallelising the small cost to risk the pool is a bad
     trade. See the note at the top of tools/round-trips.cjs. */
  /* ⚠️ REVISITED 2026-09-05. Measured: this request took 7–10 s because the three includes ran one after the other,
     each ~20 DB round trips across a continent (channels alone opens nine transactions). Three in parallel is three
     connections of a pool of ten — the note above priced that risk when a trip cost 5 ms; at 300 ms the sequential
     wait is the worse failure, and every app open pays it. The real fix is readBatch inside each lib. */
/** what ?include= may load, each by the shop's entity id */
const includeLoaders = (shopId, req) => ({
  readiness: () => require('./readiness').resolveReadiness(shopId),
  channels: () => require('./channels').listChannels(shopId),
  vault: () => require('./profile').getProfile(shopId).then((profile) => require('./bank-facts').cutProfile(req, profile))
});

/**
 * ⭐⭐ ?include= — ONE HTTP ROUND TRIP INSTEAD OF FOUR. Athi, 2026-08-21: *"why do we need a round trip,
 * can't the js send all the required information in one shot and get it from the background? We have built
 * most of the stuff as lazy load, and for each lazy load if we have to do a round trip, that will feel like
 * waiting forever."*
 *
 * ⚠️⚠️ HE IS POINTING AT THE BIGGER OF THE TWO COSTS, AND I HAD BEEN FIXING THE SMALLER ONE. A database
 * round trip is 1–5ms; an HTTP round trip from India to Railway is 200–400ms. Painting one profile made
 * FOUR of them — `/entities/me`, `/governance/readiness`, `/channels`, `/governance/profile` — so over a
 * second of pure network before the screen was complete. Collapsing eight DB queries into five saved ~15ms.
 * This saves about a second.
 *
 * ⭐ INCLUDES, NOT A SCREEN-SHAPED ENDPOINT. A `GET /screen/profile` would bake the UI's current layout into
 * the API, and twelve of those would make every re-layout a server change. The client names what it wants;
 * the server has no idea a "profile screen" exists.
 *
 * ⚠️ THE SAME LIBRARY FUNCTION THE STANDALONE ROUTE CALLS — `lib/readiness`, `lib/channels`, `lib/profile`.
 * Not a copy. A bundle that reimplements its parts is how the bundled answer and the direct answer start
 * disagreeing, and the direct routes stay because other callers use them.
 *
 * ⚠️ ONE INCLUDE FAILING MUST NOT COST THE OTHERS OR THE ENTITY. Each is caught alone and reports its own
 * error in place: the profile still paints without its channels, which is exactly how it behaves today when
 * one of the four separate fetches fails. Degrade to less, never to nothing.
 */
/** ?include= : each asked-for block loaded in parallel; an unknown name or a failed load is named in its own slot, never an error of the whole */
async function includedOf(req, want) {
  const included = {};
  const loaders = includeLoaders(auth.entityOf(req), req);
  const keys = want.filter((item) => Object.prototype.hasOwnProperty.call(loaders, item));
  want
    .filter((item) => keys.indexOf(item) < 0)
    .forEach((item) => {
      included[item] = { error: 'unknown include' };
    });
  const list = await Promise.all(
    keys.map((item) =>
      loaders[item]().then(
        (reply) => [item, reply],
        (err) => [item, { error: safeErr(err) }]
      )
    )
  );
  list.forEach(([name, value]) => {
    included[name] = value;
  });
  return included;
}

/** the names asked for in ?include= */
const includesAsked = (req) =>
  textOf(req.query.include, { trim: false })
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/** the entity block of the answer: the row plus everything read after it */
function entityOutOf(row, parts) {
  return Object.assign({}, row, {
    capabilities: parts.capabilities,
    capabilities_debug: parts.capabilities_debug,
    governance: parts.governance,
    storefront_access: parts.storefront_access,
    catalogue_visibility: parts.catalogue_visibility,
    visibility_cap: parts.visibility_cap,
    locale_prefs: parts.locale_prefs,
    ui_prefs: parts.ui_prefs,
    policy_flags: parts.policy_flags,
    ledger_on: parts.ledger_on,
    locale: packLocaleOf(row.country), /* the shop's pack locale: pages write dates and money in it (W-36) */
    dev_tools: devOtp.mayShowDevTools([row.email, row.user_id, row.bridge_id])
  }); // W1: the web's Build preview strip; the names the tester code is checked against
}

/** the row after the seat and the network count: what is asked of the database, in the order it has always been */
async function readRow(req, cols) {
  const result = await readMeRow(req, cols);
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  await addNetworkCount(req, row);
  await addSeat(req, row);
  touchLastActive(req);
  return row;
}

// NOTE: the web client's api() runs every body through unwrap(), which returns j.entity for /me and
// DROPS sibling keys. So the capability selection MUST ride INSIDE entity to reach SESSION.capabilities
// (which gates the itemised capability nav). Top-level copies kept for direct/API callers + curl. [b55/connector]
/** GET /me: { refusal } (the caller is unknown) or { body } (the profile) */
async function readMe(req) {
  const cols = await columnsOf();
  const row = await readRow(req, cols);
  if (!row) return { refusal: contract.words.meUnknown() }; /* the route writes the 404 beside the door */
  const { capabilities, capabilities_debug } = await readCapabilities(req, row, cols);
  const { governance, ledger_on } = await governanceAndLedger(req); /* the stamp + books-switch batch, the governance resolve and the Ledger switch (routes/entities-me.js) */
  const prefs = prefsOf(row, cols);
  const visibility = await visibilityOf(row);
  const entity = entityOutOf(row, { capabilities, capabilities_debug, governance, ledger_on, ...prefs, ...visibility });
  const want = includesAsked(req);
  const included = want.length ? await includedOf(req, want) : undefined;
  return { body: { entity, capabilities, capabilities_debug, governance, included } }; /* S34: `included` named; undefined (left out of the JSON as before) when ?include is not asked */
}

module.exports = { readMe, columnsOf, prefsOf, includesAsked, entityOutOf };
