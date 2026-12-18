'use strict';
/**
 * @stage tested
 * lib/entities-mis.js — the platform report GET /api/entities/mis, built in sections: who may ask, which population, the aggregates, the filters and sorts, the page of rows, the counts, the answer
 * OWNER     cb-platform
 * RISK      plain
 * OWNS      gateRefusal(me) · buildReport(asked, requestId) → the report, key for key · the statements (static text at module level, the holes filled by small joiners)
 * CALLED BY routes/entities.js (GET /mis)
 * FLOW      gateRefusal → populationContext (ready, ops.population, LIVE/POP, other population) → readAggregates (nine counts) → filterContext (standing, TEST_WHERE, OWN_WHERE, SORTS) → readRows → readCounts → readMatched → answerOf
 * CARD      28-platform-and-operations/entities-routes
 */
/**
 * The route's old 680-line handler, lifted out of routes/entities.js with NO change of behaviour: the same statements in the same order with the same text and parameters, and the same answer, key for key
 * (tests/entities-mis-golden.test.cjs replays it over three platforms and ten requests against digests recorded from the route before the split).
 * The one context object (`ctx`) carries what every section reads: LIVE, POP, escLit, SORTS, TEST_WHERE, OWN_WHERE and the standing pieces; a section adds its own and reads no hidden state.
 */
const { query } = require('../db');
const log = require('./logger');
const { textOf } = require('./input-hygiene');
const { frag } = require('./sql-frag');
const contract = require('./entities-contract');
const MIS_PAGE = require('./page-limit');

const COUNTS_REFUSED_CODES = ['42883', '3F000', '42501'];
const STANDINGS = ['a · never signed in', 'b · registered, never used', 'c · lapsed (90d+)', 'd · drifting (30d+)', 'e · quiet (7d+)', 'f · active'];
const PRESETS = [
  { key: 'newest', label: 'Most recent', sort: 'joined', dir: 'desc' },
  { key: 'oldest', label: 'Oldest', sort: 'joined', dir: 'asc' },
  { key: 'active', label: 'Recently seen', sort: 'last_seen', dir: 'desc' },
  { key: 'quiet', label: 'Gone quiet', sort: 'last_seen', dir: 'asc' },
  { key: 'biggest', label: 'Most people', sort: 'seats', dir: 'desc' },
  { key: 'az', label: 'A–Z', sort: 'name', dir: 'asc' }
];
const BLIND = {
  tables: ['catalogue_items (public only)', 'chit_header', 'chit_status', 'customer_list', 'definition', 'entity_governance', 'usage_ledger'],
  why:
    'RLS-forced: this connection reads them as zero rows, not as an error. Catalogue size, chit ' +
    'volume and governance stamps are therefore absent from this report rather than reported as nil.'
};

// ── the statements: static text at module level, the holes filled by small joiners (the text is byte for byte what the route sent) ──

const KINDS_SQL = (LIVE) => `SELECT entity_kind AS k, count(*)::int AS n,
                    count(*) FILTER (WHERE user_id IS NOT NULL)::int AS with_handle,
                    count(*) FILTER (WHERE last_active_at > now()::timestamp - interval '30 days')::int AS active_30d
               FROM identities WHERE ${LIVE} GROUP BY 1 ORDER BY 2 DESC`;

const VERTICALS_SQL = (LIVE) => `SELECT vertical AS v, count(*)::int AS n FROM identities
              WHERE ${LIVE} AND identity_type = 'entity' GROUP BY 1 ORDER BY 2 DESC`;

const SUPPLIES_SQL = (LIVE) => `SELECT supplies AS v, count(*)::int AS n FROM identities
              WHERE ${LIVE} AND identity_type = 'entity' GROUP BY 1 ORDER BY 2 DESC`;

const ENTITY_VISIBILITY_SQL = (LIVE) => `SELECT coalesce(entity_visibility,'(unset)') AS v, count(*)::int AS n FROM identities
              WHERE ${LIVE} AND identity_type = 'entity' GROUP BY 1 ORDER BY 2 DESC`;

const VISIBILITY_SQL = (LIVE) => `SELECT coalesce(catalogue_visibility,'(unset)') AS v, count(*)::int AS n FROM identities
              WHERE ${LIVE} AND identity_type = 'entity' GROUP BY 1 ORDER BY 2 DESC`;

const PLANS_SQL = (LIVE) => `SELECT plan AS p, count(*)::int AS n FROM identities
              WHERE ${LIVE} AND identity_type = 'entity' GROUP BY 1 ORDER BY 2 DESC`;

const POSITIONS_SQL = (LIVE) => `SELECT CASE WHEN c.bridge_id IS NULL THEN 'standalone'
                         WHEN nlevel(c.path) = 1 THEN 'root'
                         ELSE 'branch d' || nlevel(c.path) END AS pos,
                    count(*)::int AS n
               FROM identities i LEFT JOIN cb_entity c ON c.bridge_id = i.bridge_id
              WHERE i.identity_type = 'entity' AND ${frag(LIVE.replace(/status/g, 'i.status'))}
              GROUP BY 1 ORDER BY 1`;

const CLASSES_SQL = (CLASS_SQL) => `SELECT ${CLASS_SQL} AS v, count(*)::int AS n
               FROM identities i LEFT JOIN cb_entity c ON c.bridge_id = i.bridge_id
              WHERE i.identity_type = 'entity' AND coalesce(i.status,'active') <> 'erased'
              GROUP BY 1 ORDER BY 2 DESC`;

const JOINS_SQL = (LIVE) => `SELECT date_trunc('month', created_at)::date AS month, count(*)::int AS n
               FROM identities WHERE ${LIVE} AND entity_kind = 'customer'
              GROUP BY 1 ORDER BY 1 DESC LIMIT 12`;

const OTHER_POP_HEAD = `SELECT count(*)::int AS n FROM identities
        WHERE identity_type = 'entity' AND coalesce(status,'active') <> 'erased' `;

const classSql = (hasIsTest) => `CASE
        WHEN coalesce(i.entity_visibility,'public') = 'internal'        THEN 'internal'
        WHEN ${hasIsTest ? 'i.is_test' : "i.entity_kind = 'test'"}                        THEN 'test'
        WHEN c.bridge_id IS NOT NULL AND nlevel(c.path) > 1             THEN 'network'
        WHEN i.supplies IN ('goods','services','both')                  THEN i.supplies
        ELSE 'unset' END`;

const SUP_JOIN = `LEFT JOIN (SELECT entity_id, n::int AS n FROM ops.f_entity_counts() WHERE metric = 'suppliers') supc
                        ON supc.entity_id = i.identity_id`;

const SORT_COLUMNS = {
    joined: 'i.created_at',
    last_seen: 'i.last_active_at',
    name: 'lower(i.display_name)',
    handle: 'lower(i.user_id)',
    kind: 'i.entity_kind',
    vertical: 'i.vertical',
    plan: 'i.plan',
    seats: 'seats',
    suppliers: 'suppliers',
    branches: 'branches'
};

const LIST_0 = `SELECT i.identity_id, i.display_name, i.user_id, i.bridge_id,
              i.email,
              i.entity_kind, i.vertical, i.plan,
              /* ⭐ THE SECOND, ORTHOGONAL CLASSIFICATION. Athi, 2026-09-14: *'we have already 3
                 classification for an entity, private, network and public'* — catalogue_visibility.
                 entity_kind says WHAT a row is; this says WHO CAN SEE its catalogue, and the two do not
                 line up: customers are 6 public / 2 private / 1 network, network nodes split all three.
                 ⭐ And the 10 internal rows — the ISO/ICC standards — are ALREADY all private, which is
                 most of what 'internal, cannot be used' was asking for. */
              i.catalogue_visibility AS visibility,
              /* ⭐ THE OTHER ONE (b234). catalogue_visibility = may you see my PRODUCTS; this = may you
                 FIND me and name me as a counterparty. They are not the same question and the data does
                 not line them up — cbincroot is catalogue-private and, until b234, fully findable. */
              i.entity_visibility    AS entity_visibility,
              /* ⭐ what this business DEALS IN (b237) — goods · service · both. Not a visibility, and not
                 the tax field: HSN/SAC stays per ITEM because an invoice needs the right tax per line. */
              i.supplies             AS supplies,
              `;
const LIST_1 = ` AS class,
              /* ⭐ 'the root to be shown with the owner of the network'. cb_entity carries the name, so the
                 root of a branch is one self-join away — subpath(path,0,1) is its first ltree label. */
              root.name      AS network_root,
              root.bridge_id AS network_root_bridge,
              `;
const LIST_2 = ` AS standing,
              i.created_at::date  AS joined,
              i.last_active_at::date AS last_seen,
              CASE WHEN i.last_active_at IS NULL THEN NULL
                   ELSE extract(day FROM now()::timestamp - i.last_active_at)::int END AS quiet_days,
              (SELECT count(*)::int FROM identities a
                WHERE a.parent_entity_id = i.identity_id AND a.entity_kind = 'actor'
                  AND coalesce(a.status,'active') <> 'erased')                    AS seats,
              `;
const LIST_3 = ` AS suppliers,
              c.path::text AS path,
              CASE WHEN c.bridge_id IS NULL THEN 0 ELSE nlevel(c.path) END        AS depth,
              (SELECT count(*)::int FROM cb_entity k
                WHERE c.path IS NOT NULL AND k.path <@ c.path AND k.path <> c.path) AS branches
         FROM identities i
         LEFT JOIN cb_entity c ON c.bridge_id = i.bridge_id
         LEFT JOIN cb_entity root ON nlevel(c.path) > 1 AND root.path = subpath(c.path, 0, 1)
         `;
const LIST_4 = `
         `;
const LIST_5 = `
        WHERE i.identity_type = 'entity' AND coalesce(i.status,'active') <> 'erased'
          `;
const LIST_6 = `
          `;
const LIST_7 = `
          `;
const LIST_8 = `
          AND ($1::text[] IS NULL OR i.entity_kind = ANY($1))
          AND ($6 = '' OR (CASE WHEN $6 = 'billable'
                                THEN (c.bridge_id IS NULL OR nlevel(c.path) = 1)
                                /* ⭐ Athi, 2026-09-14: *"show all the network shops and its branches: network
                                   not eq to None"*. Root OR branch — the whole of a network, head included.
                                   Every other option here narrows to one level; this one is the network. */
                                WHEN $6 = 'networked'
                                THEN (c.bridge_id IS NOT NULL)
                                ELSE $6 = CASE WHEN c.bridge_id IS NULL THEN 'standalone'
                                               WHEN nlevel(c.path) = 1 THEN 'root'
                                               ELSE 'branch' END END))
          AND ($3 = '' OR i.display_name ILIKE '%' || $3 || '%'
                       OR i.user_id     ILIKE '%' || $3 || '%'
                       OR i.bridge_id   ILIKE '%' || $3 || '%')
          AND ($4 = '' OR i.vertical = $4)
          AND ($5 = '' OR i.plan     = $5)
          AND ($7 = '' OR i.catalogue_visibility = $7)
          AND ($8 = '' OR i.entity_visibility = $8)
          AND ($9 = '' OR i.supplies = $9)
        ORDER BY `;
const LIST_9 = ` `;
const LIST_10 = ` NULLS LAST, i.identity_id
        /* OFFSET, so the list can be scrolled instead of truncated. Athi: it has to be lazy loaded.
           matched already told the screen how many there were; without an offset that was a number it
           could report and never reach.
           WARNING: ORDER BY must be a total order or paging silently repeats and drops rows between
           pages. It is a whitelisted column plus NULLS LAST, and identity_id breaks any remaining tie. */
        LIMIT $2 OFFSET $11`;

/** the page of rows: the statement with its holes filled from the context; useFn false is the fallback with the inline supplier count */
const listSql = (ctx, useFn) =>
  [
    LIST_0,
    (ctx.CLASS_SQL),
    LIST_1,
    (ctx.ST_COL),
    LIST_2,
    (useFn ? 'COALESCE(supc.n, 0)' : '(SELECT count(*)::int FROM supplier_list s WHERE s.owner_entity_id = i.identity_id)'),
    LIST_3,
    (ctx.ST_JOIN),
    LIST_4,
    (useFn ? SUP_JOIN : ''),
    LIST_5,
    (ctx.stWhere(10)),
    LIST_6,
    (ctx.TEST_WHERE),
    LIST_7,
    (ctx.OWN_WHERE),
    LIST_8,
    (ctx.SORTS[ctx.sortKey]),
    LIST_9,
    (ctx.dir),
    LIST_10
  ].join('');

const MATCHED_0 = `SELECT count(*)::int AS n
         FROM identities i
         LEFT JOIN cb_entity c ON c.bridge_id = i.bridge_id
         `;
const MATCHED_1 = `
        WHERE i.identity_type = 'entity' AND coalesce(i.status,'active') <> 'erased'
          `;
const MATCHED_2 = `
          `;
const MATCHED_3 = `
          `;
const MATCHED_4 = `
          AND ($1::text[] IS NULL OR i.entity_kind = ANY($1))
          AND ($2 = '' OR i.display_name ILIKE '%' || $2 || '%'
                       OR i.user_id     ILIKE '%' || $2 || '%'
                       OR i.bridge_id   ILIKE '%' || $2 || '%')
          AND ($3 = '' OR i.vertical = $3)
          AND ($4 = '' OR i.plan     = $4)
          AND ($6 = '' OR i.catalogue_visibility = $6)
          AND ($7 = '' OR i.entity_visibility = $7)
          AND ($8 = '' OR i.supplies = $8)
          AND ($5 = '' OR (CASE WHEN $5 = 'billable'
                                THEN (c.bridge_id IS NULL OR nlevel(c.path) = 1)
                                /* ⭐ Athi, 2026-09-14: *"show all the network shops and its branches: network
                                   not eq to None"*. Root OR branch — the whole of a network, head included.
                                   Every other option here narrows to one level; this one is the network. */
                                WHEN $5 = 'networked'
                                THEN (c.bridge_id IS NOT NULL)
                                ELSE $5 = CASE WHEN c.bridge_id IS NULL THEN 'standalone'
                                               WHEN nlevel(c.path) = 1 THEN 'root'
                                               ELSE 'branch' END END))`;

/** how many rows matched: the page's predicate without the LIMIT */
const matchedSql = (ctx) =>
  [
    MATCHED_0,
    (ctx.ST_JOIN),
    MATCHED_1,
    (frag(ctx.stWhere(9))),
    MATCHED_2,
    (ctx.TEST_WHERE),
    MATCHED_3,
    (ctx.OWN_WHERE),
    MATCHED_4
  ].join('');

// ── section 1: who may ask ───────────────────────────────────────────────────────────────────────

/* ⚠️ ROOT ONLY. This is a cross-tenant view — every other entity gets a flat refusal, not an empty report,
   because an empty report reads as "there is nothing" rather than "this is not yours". */
/** the refusal to answer with (a problem's status and words), or null when the caller is the platform root */
function gateRefusal(me) {
  const platformroot = require('./platformroot');
  if (!platformroot.configured()) return { status: 404, ...contract.words.misNoRoot() };
  if (!platformroot.isRoot(me)) return { status: 403, ...contract.words.misNotRoot() };
  return null;
}

// ── section 2: which population ──────────────────────────────────────────────────────────────────

/**
 * ⚠️⚠️ INTERPOLATED, NOT BOUND — and that needs saying out loud. `LIVE` is a SQL FRAGMENT spliced into a
 * dozen aggregate queries, and a fragment cannot carry a bind parameter; that is the same reason ORDER BY
 * needs its whitelist. The value here is safe for a stronger reason than escaping: it is either a code
 * that came OUT of ops.population or the literal fallback, so nothing from the request text ever reaches
 * the SQL. The quoting below is the second lock, not the first.
 */
/** a population code as a SQL literal; a code that is not a plain lower-case word is refused (it can only come from the registry or the fallback) */
function escLit(value) {
  const code = String(value);
  if (!/^[a-z][a-z0-9_]{1,23}$/.test(code)) throw new Error('bad population code');
  return "'" + code + "'";
}

/**
 * ⭐ THE POPULATION IS WHATEVER THE REGISTRY SAYS IT IS. It was `'test' : 'real'` — two values decided in
 * this file — which is the same hard-coding b249 exists to remove. The list comes from ops.population, and
 * an unknown value falls back to the live one rather than returning nothing.
 * ⚠️ 'real' is still accepted: it is what the screen sent before b249 named the live population 'live'.
 */
/** the population in force: the registry's rows, the live code, and the one asked for (an unknown value falls back to the live one) */
async function readPopulation(asked, hasIsTest) {
  const popRows = (
    await query('SELECT code, is_live FROM ops.population').catch(log.orElse('entities GET /mis: the read failed — answered with none', { rows: [] }))
  ).rows;
  const liveCode = (popRows.find((item) => item.is_live) || {}).code || 'live';
  const wanted = textOf(asked.population).toLowerCase();
  const pop = wanted === '' || wanted === 'real' ? liveCode : popRows.some((item) => item.code === wanted) ? wanted : liveCode;
  return { hasIsTest, popRows, liveCode, pop, hasPopulation: popRows.length > 0 };
}

/** the predicate that keeps one population (POP), spliced into every aggregate through LIVE */
function populationPredicate(ctx) {
  if (ctx.hasPopulation) return `AND population = ${ctx.escLit(ctx.pop)}`;
  if (ctx.hasIsTest) return ctx.pop === 'test' ? 'AND is_test' : 'AND NOT is_test';
  return ctx.pop === 'test' ? "AND entity_kind = 'test'" : "AND entity_kind <> 'test'";
}

/** the predicate that keeps the population NOT being looked at, for the third tile */
function otherPredicate(ctx) {
  if (ctx.hasPopulation) return `AND population <> ${ctx.escLit(ctx.pop)}`;
  if (ctx.hasIsTest) return ctx.pop === 'test' ? 'AND NOT is_test' : 'AND is_test';
  return ctx.pop === 'test' ? "AND entity_kind <> 'test'" : "AND entity_kind = 'test'";
}

/**
 * ── ⚠️⚠️ THE HEADLINE SAID 2,252 CUSTOMERS WHEN THERE WERE NINE ─────────────────────────────────────────
 *
 * b246 moved 2,243 fixtures out of `entity_kind='test'` and into `customer` + is_test, which was right —
 * they self-registered, so they were customers that were tests. But every aggregate on this screen counted
 * with `LIVE` alone, which knows nothing about populations. So the moment the migration ran, the biggest
 * number on the Platform screen became a lie, and the "test fixtures" tile beside it went to zero because
 * the kind it counted no longer had any rows.
 *
 * ⭐ SO THE POPULATION GOES INTO `LIVE` ITSELF, not beside it. Every aggregate already uses LIVE, and a
 * new one will too — putting it here means the next count somebody adds is population-aware without
 * anybody remembering. A predicate you have to remember to add is one that will be forgotten.
 * [[feedback-silence-is-the-bug]]
 */
/** the context every later section reads: the population, LIVE and POP, escLit, and the size of the other population */
async function populationContext(asked) {
  const hasIsTest = await require('./istest').ready();
  const ctx = { escLit, ...(await readPopulation(asked, hasIsTest)) };
  ctx.POP = populationPredicate(ctx);
  ctx.LIVE = "coalesce(status,'active') <> 'erased' " + ctx.POP;
  const other = await query(OTHER_POP_HEAD + otherPredicate(ctx));
  ctx.otherPop = Number(other.rows[0].n);
  return ctx;
}

// ── section 3: the aggregates ────────────────────────────────────────────────────────────────────

/**
 * ── ⭐⭐ ONE CLASS PER ENTITY — exhaustive, and no row in two boxes ───────────────────────────────────────
 *
 * Athi, 2026-09-14: *"root network will provide either service or goods, so the root entity should be part
 * of the other claim. goods, service, both — they will be the paying entity … the 10 network shops to be
 * grouped under the previous group based on what they choose … the internal shops are another 10 … so the
 * remaining 50 to showcase as network shops."*
 *
 * ⚠️ MY FIRST VERSION DOUBLE-COUNTED: it offered "Network entities" beside Goods and Services as if they
 * were alternatives. A network ROOT is a business — it sells something and it pays — so it belongs in
 * goods/services/both like any other shop. Picking "Network" silently discarded what the shop sold.
 *
 * ⚠️⚠️ AND THE SECOND VERSION BURIED EVERY REAL SHOP. Athi ticked Public + Goods, expected Tally Test Shop
 * and alpha timers, and got a hundred e2e fixtures: 2,241 of the 2,259 "goods" were test rows. They were
 * not missing — they were row 1,400 of a list that stops at 100. A category that is 99% noise is not a
 * category, and "narrow the filters to see the rest" is not an answer when there is no filter that would.
 *
 * ⭐ SO 'test' IS A RUNG, for the same reason 'internal' and 'network' are: IT IS NOT A PAYING ENTITY.
 * The ladder separates everything that cannot be billed before it asks what anything sells, which means
 * "Goods" finally means what an operator reads it to mean — real shops that sell things.
 *
 * ⚠️ ORDER IS THE DEFINITION. A fixture that is also a branch must read as a fixture, or the network count
 * inherits the noise instead. Most-disqualifying first:
 *
 *   internal  ours — cbincroot, the standards. Never a counterparty, never billed.
 *   test      a fixture. Not a business at all; it exists because a test made it.
 *   network   a BRANCH. It trades, but its plan belongs to its root, so it is not a paying entity.
 *   goods · services · both   everyone who PAYS: standalone shops and network roots together.
 *   unset     nobody has asked them yet. ⚠️ Its own rung, never folded into a real answer.
 */
/** the nine counts of the platform, asked together; each is named for what it counts */
async function readAggregates(ctx) {
  const { LIVE, CLASS_SQL } = ctx;
  const [kinds, verticals, suppliesRows, evis, visibilityRows, plans, tree, classes, joins] = await Promise.all([
    query(KINDS_SQL(LIVE)),
    query(VERTICALS_SQL(LIVE)),
    query(SUPPLIES_SQL(LIVE)),
    query(ENTITY_VISIBILITY_SQL(LIVE)),
    query(VISIBILITY_SQL(LIVE)),
    query(PLANS_SQL(LIVE)),
    query(POSITIONS_SQL(LIVE)),
    query(CLASSES_SQL(CLASS_SQL)),
    query(JOINS_SQL(LIVE))
  ]);
  return { kinds, verticals, suppliesRows, evis, visibilityRows, plans, tree, classes, joins };
}

// ── section 4: filters, ownership, standing and sorts ────────────────────────────────────────────

/** the ownership filter: ours (internal) or the market's (external); anything else is no filter */
function ownershipSql(own) {
  if (own === 'internal') return "AND coalesce(i.entity_visibility,'public') = 'internal'";
  if (own === 'external') return "AND coalesce(i.entity_visibility,'public') <> 'internal'";
  return '';
}

/** the columns the list may be ordered by (a whitelist: the sort is spliced into the SQL, never bound) */
function sortsOf(hasStanding) {
  return {
    ...SORT_COLUMNS,
    /* ⭐ the ladder's 'a · ', 'b · ' prefixes exist so a plain ORDER BY reads worst-first. */
    ...(hasStanding ? { standing: 'st.standing' } : {})
  };
}

/** the standing ladder (b242): its join, its column and its filter, or no-ops that keep the parameter list's shape when the migration has not run */
function standingPieces(hasStanding) {
  return {
    hasStanding,
    ST_JOIN: hasStanding ? 'LEFT JOIN ops.f_entity_standing() st ON st.entity_id = i.identity_id' : '',
    ST_COL: hasStanding ? 'st.standing' : 'NULL::text',
    stWhere: (place) => (hasStanding ? `AND ($${place} = '' OR st.standing LIKE $${place} || '%')` : `AND ($${place} IS NOT NULL)`)
  };
}

/**
 * ── ⭐⭐⭐ THE MASTER SWITCH: TEST ENTITIES ARE OFF UNLESS ASKED FOR ─────────────────────────────────────
 *
 * Athi, 2026-09-14: *"if we have a check item on the top to say ignore test entity, or show all test
 * entities, that would be helpful. so we wanted to work with only the real entities, not the test
 * entities, so we should know to omit as a whole, irrespective of what they are doing. this will help us
 * to eliminate every issue we are facing now."*
 *
 * ⚠️ HE IS DESCRIBING EVERY BUG OF THE LAST HOUR AT ONCE. 2,243 of 2,509 rows are e2e fixtures. They buried
 * Tally Test Shop at row 1,400 under Goods; they made "2,498 sell goods" the headline fact about the
 * platform; they are why a hundred-row page showed nothing anybody recognised. Filtering them one axis at
 * a time never worked because they are not a KIND of shop — they are not shops.
 *
 * ⭐ SO IT IS A SWITCH, NOT A FILTER, AND IT DEFAULTS TO OFF. The screen opens on real entities. Everything
 * downstream — counts, breakdowns, pages — is then about the business rather than about the test suite.
 *
 * ⚠️ DEFAULTING TO OFF CHANGES WHAT THIS ENDPOINT RETURNS TO AN UNCHANGED CALLER. That is the point and it
 * is deliberate: the old default was answering a question nobody asked. The switch is one parameter away
 * for anyone who wants the fixtures back.
 */
/**
 * ⚠️⚠️ IT WAS A CHECKBOX AND THAT WAS STILL WRONG. Ticked, it ADDED the 2,243 fixtures to the 266 real
 * entities and showed both in one list. Athi, 2026-09-14:
 *
 *   *"we have to see only test entity or only real entity, not both together, that will confuse. so a
 *    toggle button would help I guess, so we can totally omit either production or test. never been
 *    together."*
 *
 * ⭐ He is right, and it is the same mistake in a smaller form: a mixed list makes every number on the
 * screen ambiguous. "28 pay their own bill" — of what population? Two answers in one column is what the
 * class dropdown did, and what the fixtures did to the Goods filter.
 *
 * ⭐ SO IT IS A POPULATION, NOT A FLAG. Exactly one is in force, always, and the default is the real one.
 */
/* ⚠️ b246 may not have run yet — deploys are automatic, migrations are by hand, so the code is routinely
   ahead of the database. lib/istest.js probes once and falls back to the old partition, which keeps this
   screen meaning exactly the same thing in both states. */
/* ⭐ the row list and the aggregates use the SAME predicate. They used to be built separately, which is
   how a screen comes to report one population and count another. */
/** adds the filter pieces to the context: standing, TEST_WHERE, OWN_WHERE, SORTS, the sort asked for, its direction and the search text */
async function filterContext(ctx, asked) {
  const probe = await query("SELECT to_regprocedure('ops.f_entity_standing()') IS NOT NULL AS ok");
  Object.assign(ctx, standingPieces(probe.rows[0].ok === true));
  ctx.TEST_WHERE = ctx.hasPopulation ? `AND i.population = ${escLit(ctx.pop)}` : require('./istest').where(ctx.pop === ctx.liveCode ? 'real' : 'test', ctx.hasIsTest);
  ctx.own = textOf(asked.ownership);
  ctx.OWN_WHERE = ownershipSql(ctx.own);
  ctx.SORTS = sortsOf(ctx.hasStanding);
  const sortAsked = textOf(asked.sort, { trim: false });
  ctx.sortKey = Object.prototype.hasOwnProperty.call(ctx.SORTS, sortAsked) ? String(asked.sort) : 'joined';
  ctx.dir = textOf(asked.dir, { trim: false }).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  ctx.q = textOf(asked.q);
  return ctx;
}

// ── section 5: the page of rows ──────────────────────────────────────────────────────────────────

/** the kinds asked for: null for '*' (every kind, so a kind invented tomorrow is included), else the comma list */
const kindsAsked = (asked) =>
  String(asked.kind || '*').trim() === '*'
    ? null
    : String(asked.kind)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
const pageLimit = (asked) => MIS_PAGE.limitOf(Number(asked.limit) || 100, 100, 500);
const pageOffset = (asked) => Math.max(0, Number(asked.offset) || 0);

/** the bind parameters of the list, in the order its placeholders are numbered ($1 … $11) */
const listParams = (ctx, asked) => [
  kindsAsked(asked),
  pageLimit(asked),
  ctx.q,
  textOf(asked.vertical),
  textOf(asked.plan),
  textOf(asked.position),
  textOf(asked.visibility),
  textOf(asked.entity_visibility),
  textOf(asked.supplies),
  textOf(asked.standing),
  pageOffset(asked)
];

/**
 * ⚠️⚠️ THE SUPPLIER COUNT READS THROUGH THE COUNTING SURFACE (b241), NOT supplier_list (2026-09-28, H2).
 * supplier_list is getting FORCE ROW LEVEL SECURITY. This route deliberately sets no app.current_entity
 * (it reads across shops), so the inline count would turn into 0 for every shop the moment RLS lands — and
 * SORTS.suppliers orders the page IN SQL, before LIMIT, so a JS override afterwards cannot rescue the order.
 * ops.f_entity_counts() is SECURITY DEFINER and returns counts only; 'suppliers' is already in ops.countable.
 * ⭐ If the function is missing or refused (42883 · 3F000 · 42501) the list runs once more with the old
 * inline count — right until RLS is forced, and never a blank screen. The counts block below reports why.
 */
/** the page of rows; if the counting function is missing or refused (42883 · 3F000 · 42501) it runs once more with the inline supplier count */
async function readRows(ctx, asked) {
  const params = listParams(ctx, asked);
  try {
    return (await query(listSql(ctx, true), params)).rows;
  } catch (err) {
    if (!(err && COUNTS_REFUSED_CODES.indexOf(err.code) >= 0)) throw err;
    return (await query(listSql(ctx, false), params)).rows;
  }
}

// ── section 6: the counts of this page ───────────────────────────────────────────────────────────

/** the counts of the page's ids as a map of entity to { metric: n } */
async function readCountsOf(rows) {
  const reply = await query('SELECT entity_id, metric, n::int AS n FROM ops.f_entity_counts() WHERE entity_id = ANY($1::uuid[])', [
    rows.map((item) => item.identity_id)
  ]);
  const counts = new Map();
  for (const count of reply.rows) {
    if (!counts.has(count.entity_id)) counts.set(count.entity_id, {});
    counts.get(count.entity_id)[count.metric] = count.n;
  }
  return counts;
}

    /* ⭐⭐ AND WHO WAS REFUSED. b241's own verification query returned real counts when Athi ran it, so the
       function reads through FORCE RLS correctly and 42501 can only be a GRANT — which means the API is
       not connecting as the role the migration granted to. Every migration in this repo says `TO cb_app`;
       if that is not what the pool actually logs in as, 116 grants have been aimed at the wrong name.
       The database knows. Asking it beats reading a connection string out of a deploy dashboard. */
/** asks the database WHO was refused and logs it (never into the answer) */
async function logWhoWasRefused(requestId) {
  try {
    const refused = await query("SELECT current_user AS u, current_setting('is_superuser') AS su");
    log.warn('entities GET /mis: the counts read was refused for this database role', { id: requestId, role: refused.rows[0].u, superuser: refused.rows[0].su }); /* the log carries who was refused, the answer does not */
  } catch (whoFailed) {
    log.fellBack(
      'entities GET /mis: the read failed — carried on without it',
      whoFailed
    ); /* if even this fails the original error is the more useful one */
  }
}

/**
 * ── ⭐⭐ THE COUNTING SURFACE — counts from any table, rows from none (b241) ──────────────────────────────
 *
 * Athi, 2026-09-14: *"from any table we should be able to take the count, not the details — data cannot be
 * read, but the metrics should be. if we can't read the metrics, then how to support the platform?"*
 *
 * ⚠️ WHY NOT A SUBQUERY BESIDE `suppliers` ABOVE. `supplier_list` has no RLS, so that one works. The same
 * line against customer_list, catalogue_items or chit_header reads ZERO and does not complain: all three are
 * FORCE ROW LEVEL SECURITY, cb_app is NOBYPASSRLS, and this route deliberately sets no app.current_entity
 * because it reads across shops. `ops.f_entity_counts()` is SECURITY DEFINER and returns counts only.
 *
 * ⭐ ASKED FOR THIS PAGE'S IDS, not the platform. The function aggregates everything either way, but sending
 * 2,500 entities × 5 metrics back to Node to throw away 96% of it is waste with no upside.
 *
 * ⚠️⚠️ AND IF b241 HAS NOT BEEN RUN, counts is NULL — never {}. The screen must be able to tell "nobody has
 * any customers" from "nobody has asked", and a 0 cannot say the second. [[feedback-silence-is-the-bug]]
 */
    /* 42883 undefined_function · 3F000 invalid_schema_name · 42501 insufficient_privilege.
       ⚠️⚠️ THE CODE ALONE IS NOT ENOUGH. 42501 says "permission denied" and stops there — denied on the
       SCHEMA, on the FUNCTION, or on a table INSIDE it are three different faults with three different
       fixes, and postgres puts which one in the message. Reporting only e.code sent me guessing at a
       question the database had already answered. The message goes to the log (fellBack), never into the
       answer (SEC-94): the body carries the code word COUNTS_UNAVAILABLE. [[feedback-silence-is-the-bug]] */
/** { counts, counts_error }: counts is NULL (never {}) when the surface cannot be read, and the body then carries the code word COUNTS_UNAVAILABLE */
async function readCounts(rows, requestId) {
  if (!rows.length) return { counts: null, counts_error: null };
  try {
    return { counts: await readCountsOf(rows), counts_error: null };
  } catch (err) {
    log.fellBack('entities GET /mis: the counts read failed — carried on without it', err);
    await logWhoWasRefused(requestId);
    return { counts: null, counts_error: 'COUNTS_UNAVAILABLE' };
  }
}

  /* ⭐ THE SURFACE WINS WHERE BOTH EXIST. seats and suppliers are also read inline above, because they work
     with no migration and SORTS orders by them. When supplier_list finally gets RLS (BACKLOG), that inline
     count turns silently into 0 — so the surface, which reads through RLS, takes precedence now. */
/** puts each entity's counts on its row; the surface wins where both exist (seats, suppliers) */
function foldCounts(rows, counts) {
  for (const row of rows) {
    const own = counts ? counts.get(row.identity_id) || {} : null;
    row.counts = own;
    if (own && own.people != null) row.seats = own.people;
    if (own && own.suppliers != null) row.suppliers = own.suppliers;
  }
}

// ── section 7: how many matched ──────────────────────────────────────────────────────────────────

/** the bind parameters of the matched count, in the order its placeholders are numbered ($1 … $9) */
const matchedParams = (ctx, asked) => [
  kindsAsked(asked),
  ctx.q,
  textOf(asked.vertical),
  textOf(asked.plan),
  textOf(asked.position),
  textOf(asked.visibility),
  textOf(asked.entity_visibility),
  textOf(asked.supplies),
  textOf(asked.standing)
];

  /**
   * ── ⚠️⚠️ HOW MANY MATCHED, NOT HOW MANY FITTED ──────────────────────────────────────────────────────
   *
   * Athi, 2026-09-14: *"we cant miss any, how many entity rows, that many has to be here."*
   *
   * The list is capped at 100. With 2,788 identities, filtering to 'every kind' returned a hundred rows
   * and the screen said "100 shown" — TRUE, AND USELESS: it reads as a complete answer. A panel that
   * quietly shows a subset is the same silent failure as a table that reads empty under RLS, and worse
   * here, because a round number looks deliberate.
   *
   * ⭐ `matched` is counted with THE SAME PREDICATE and no LIMIT, so the screen can say "100 of 2,788".
   * One extra query; the alternative is a report nobody can trust to be whole.
   */
/** the same predicate as the page, counted without the LIMIT */
async function readMatched(ctx, asked) {
  const reply = await query(matchedSql(ctx), matchedParams(ctx, asked));
  return Number(reply.rows[0].n);
}

// ── section 8: the answer ────────────────────────────────────────────────────────────────────────

const asObj = (reply, key, value) => reply.rows.reduce((total, row) => ((total[row[key]] = row[value]), total), {});

/** the headline tiles: every identity, the customers, and the customers active in 30 days */
const headlineOf = (kinds) => ({
  identities: kinds.rows.reduce((total, row) => total + row.n, 0),
  customers: (kinds.rows.find((row) => row.k === 'customer') || {}).n || 0,
  active_30d: kinds.rows.reduce((total, row) => total + (row.k === 'customer' ? row.active_30d : 0), 0)
});

/** the breakdowns, in the order the answer has always listed them */
const breakdownsOf = (found) => ({
  by_kind: found.kinds.rows,
  by_vertical: asObj(found.verticals, 'v', 'n'),
  by_plan: asObj(found.plans, 'p', 'n'),
  by_visibility: asObj(found.visibilityRows, 'v', 'n'),
  by_entity_visibility: asObj(found.evis, 'v', 'n'),
  by_supplies: asObj(found.suppliesRows, 'v', 'n'),
  by_position: asObj(found.tree, 'pos', 'n'),
  by_class: asObj(found.classes, 'v', 'n'),
  joined_by_month: found.joins.rows
});

    /**
     * ⚠️⚠️ IT ECHOED SIX OF THIRTEEN. position, class, standing, supplies, visibility, entity_visibility
     * and the page were all applied and none of them were reported back, so nothing — not the screen, not
     * a test, not a person reading the network tab — could confirm what the server had actually done. A
     * check I wrote against it hung for 45 seconds waiting for an echo that was never coming.
     *
     * ⭐ A control the server honours and does not name is a control you have to take on trust. Every
     * filter this route reads is now answered back, in the same shape it was read.
     */
/** what the screen was given back: every filter, the sort and the page, in the shape it was read */
const appliedOf = (ctx, asked) => ({
  sort: ctx.sortKey,
  dir: ctx.dir.toLowerCase(),
  q: ctx.q,
  kind: asked.kind || '*',
  vertical: asked.vertical || '',
  plan: asked.plan || '',
  position: asked.position || '',
  ownership: ctx.own,
  population: ctx.pop,
  live_population: ctx.liveCode,
  standing: asked.standing || '',
  supplies: asked.supplies || '',
  visibility: asked.visibility || '',
  entity_visibility: asked.entity_visibility || '',
  limit: pageLimit(asked),
  offset: pageOffset(asked)
});

  /**
   * ⭐ THE CONTROLS, DESCRIBED BY THE SERVER. Athi, 2026-09-14: *"we need to have a sort mechanism based on
   * field like we have it in the task"* · *"almost every panel is missing this information."*
   *
   * The client renders the sort menu from THIS, not from a list of its own. A panel that hard-codes its
   * sort options drifts from what the server will actually honour, and the drift is silent — you pick
   * "oldest" and get "newest" with no error. One source, read at runtime.
   */
/** the controls, described by the server (the screen renders its menus from these) */
function controlsOf(ctx, asked, found) {
  return {
    sortable: Object.keys(ctx.SORTS),
    standings: ctx.hasStanding ? STANDINGS : [],
    applied: appliedOf(ctx, asked),
    presets: PRESETS,
    filters: {
      kind: found.kinds.rows.map((row) => row.k),
      vertical: Object.keys(asObj(found.verticals, 'v', 'n')),
      plan: Object.keys(asObj(found.plans, 'p', 'n')),
      visibility: Object.keys(asObj(found.visibilityRows, 'v', 'n')),
      entity_visibility: Object.keys(asObj(found.evis, 'v', 'n')),
      supplies: Object.keys(asObj(found.suppliesRows, 'v', 'n'))
    },
    searches: ['display_name', 'user_id', 'bridge_id'],
    positions: ['standalone', 'root', 'branch', 'networked', 'billable']
  };
}

/** the report, key for key and in the order it has always had */
function answerOf(ctx, asked, found, page) {
  return {
    at: new Date().toISOString(),
    other_population: ctx.otherPop,
    populations: ctx.popRows.length ? ctx.popRows.map((item) => item.code) : ['real', 'test'],
    headline: headlineOf(found.kinds),
    ...breakdownsOf(found),
    counts_wired: page.counts !== null,
    counts_error: page.counts_error,
    rows: page.rows,
    matched: page.matched,
    controls: controlsOf(ctx, asked, found),
    blind: BLIND
  };
}

/** the whole report for the platform root: the sections in the order they have always read the database */
async function buildReport(asked, requestId) {
  const ctx = await populationContext(asked);
  ctx.CLASS_SQL = classSql(ctx.hasIsTest);
  const found = await readAggregates(ctx);
  await filterContext(ctx, asked);
  const rows = await readRows(ctx, asked);
  const { counts, counts_error } = await readCounts(rows, requestId);
  foldCounts(rows, counts);
  const matched = await readMatched(ctx, asked);
  return answerOf(ctx, asked, found, { rows, counts, counts_error, matched });
}

module.exports = { gateRefusal, buildReport, escLit, sortsOf, ownershipSql, standingPieces, kindsAsked, listParams, matchedParams, headlineOf, breakdownsOf };
