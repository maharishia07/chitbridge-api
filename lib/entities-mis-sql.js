'use strict';
/**
 * @stage tested
 * lib/entities-mis-sql.js — the statements of the platform report GET /api/entities/mis: the static text (comments inside the SQL included) and the small joiners that fill the holes
 * OWNER     cb-platform
 * RISK      plain
 * OWNS      the nine aggregate statements · the class ladder · the other-population head · the sort whitelist · the page statement (listSql) and the matched count (matchedSql), byte for byte what routes/entities.js sent
 * CALLED BY lib/entities-mis.js
 * FLOW      context (LIVE, CLASS_SQL, ST_JOIN, ST_COL, stWhere, TEST_WHERE, OWN_WHERE, SORTS, sortKey, dir) ──▶ joiner ──▶ the SQL text (parameters are bound by the caller)
 * CARD      28-platform-and-operations/entities-routes
 */
const { frag } = require('./sql-frag');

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
const OTHER_POP_HEAD = `SELECT count(*)::int AS n FROM identities
        WHERE identity_type = 'entity' AND coalesce(status,'active') <> 'erased' `;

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

module.exports = { KINDS_SQL, VERTICALS_SQL, SUPPLIES_SQL, ENTITY_VISIBILITY_SQL, VISIBILITY_SQL, PLANS_SQL, POSITIONS_SQL, CLASSES_SQL, JOINS_SQL, OTHER_POP_HEAD, classSql, SORT_COLUMNS, listSql, matchedSql };
