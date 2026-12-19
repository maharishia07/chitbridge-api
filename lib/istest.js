'use strict';
// OWNS      the one answer to "does this entity count?" (is_test, b246) and the cached probe for whether the database has that column yet, so no caller SELECTs a missing column
// FLOW      caller asks ──▶ ready() probes once (cached for the process) ──▶ where() / sameWorldSql() / mayTrade give the is_test predicate, or the pre-b246 answer when the column is absent
// CARD      19-onboarding-and-shop-setup/entity-kind-constitution-vertical-plan-type
/**
 * ── ⭐⭐ "DOES THIS ENTITY COUNT?" — the axis, and whether the database has it yet ────────────────────────────
 *
 * The owner, 2026-09-14: *"do we have a mechanism of marking an entity as Test? … a human tester wants to test the
 * feature in the real system, he can create a test entity and test it, and it should not mix it up with
 * production at all"* — and then the sentence that settled the design: *"so we may create one for goods,
 * services, network etc."*
 *
 * ⚠️ THAT SENTENCE IS IMPOSSIBLE WHILE `test` IS A VALUE OF entity_kind. A test network would have to stop
 * being a network. b246 splits it into two columns — entity_kind says WHAT it is, is_test says WHETHER IT
 * COUNTS — and this module is how code asks the second question without caring which state the schema is in.
 *
 * ── ⚠️ WHY THE PROBE, AND WHY ONCE ─────────────────────────────────────────────────────────────────────────
 *
 * Deploys are automatic on push; migrations are run by hand. So there is always a window where the code is
 * ahead of the database, and a route that SELECTs a column that is not there does not degrade — it throws, and
 * the whole screen 500s. `to_regclass`-style probes return null instead of raising, which is the only safe way
 * to ask. Cached because the answer changes at most once in the life of a process, and a probe per request on
 * a 2,500-row report is a round trip spent on a question already answered. [[project-round-trip-cost]]
 
 * CALLED BY lib/crm.js, routes/chits.js   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
 */

const { query } = require('../db');
const log = require('./logger');

/**
 * ⚠️⚠️ ONLY THE `true` IS CACHED, AND THAT ASYMMETRY IS THE POINT.
 *
 * I first cached both answers, reasoning that the schema changes at most once in the life of a process. It
 * does — but the process does not restart when it changes. Athi runs a migration by hand against a running
 * API, so a cached "no" would have survived b246 and the screen would have gone on using the old partition
 * until the next unrelated deploy happened to restart the dyno. It only worked this time by luck of ordering.
 *
 * ⭐ A column cannot be dropped by a migration in this codebase, so `true` is permanent and safe to keep.
 * `false` is a temporary state, so it is re-asked — one extra round trip per request, only while the migration
 * is outstanding, which is exactly when being right matters more than being fast.
 */
let known = false; /* false = not seen yet (re-ask) · true = the column exists (permanent) */
let asking = null; /* the in-flight probe, so twenty concurrent requests ask once */

/** true once b246 has run. ⚠️ Never throws — an unreachable database answers "not yet", which is the safe side. */
async function ready() {
  if (known) return true;
  if (!asking) {
    asking = query(
      /* ⚠⚠ ASK ABOUT THE COLUMN WE WRITE. This probed `is_test`, which b249 turned into a GENERATED column —
         so it kept answering “yes, you may write it” about a column nothing may write. A readiness probe must
         name the thing it is making ready. */
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'public' AND table_name = 'identities'
                         AND column_name = 'population') AS ok`
    )
      .then((reply) => {
        known = reply.rows[0].ok === true;
        return known;
      })
      .catch(log.orElse('istest ready: failed — answered no', false))
      .finally(() => {
        asking = null;
      });
  }
  return asking;
}

/**
 * The SQL predicate for one population, for a query that aliases identities as `i`.
 *
 * ⭐ BEFORE b246 it falls back to the old partition, so the screen keeps working and keeps meaning the same
 * thing. After it, the same call means the same thing and reads the right column.
 */
/** ⚠️ READING is_test is fine and stays — a generated column reads like any other. Only writing it is refused. */
function where(population, hasColumn) {
  const test = population === 'test';
  if (hasColumn) return test ? 'AND i.is_test' : 'AND NOT i.is_test';
  return test ? "AND i.entity_kind = 'test'" : "AND i.entity_kind <> 'test'";
}

/**
 * ⚠️⚠️ AND THE REGISTRATION DOOR, WHICH IS WHERE THE DRIFT WOULD HAVE COME BACK.
 *
 * b246 empties `entity_kind = 'test'`. If registration went on writing it, the partition would refill from the
 * very next e2e run and the axis would be wrong within a day — the bug fixed in the morning and reintroduced
 * by the afternoon, by code nobody thought to look at.
 *
 * ⭐ So a fixture registration is a CUSTOMER that is a TEST, which is what it always actually was.
 * ⚠️ The email detector stays as a BACKSTOP, not as the mechanism: it is how an unattended e2e run marks
 * itself. A human tester marks their own account deliberately, which no domain list can do for them.
 */
/**
 * ── ⚠⚠⚠ SIGN-UP WAS BROKEN FOR A DAY BY THIS FUNCTION ──────────────────────────────────
 *
 * b249 replaced `is_test` with a GENERATED ALWAYS column — `(population <> 'live')` — and said so in its own
 * comment: *"Never written — set `population`."* This function went on returning `is_test`, ready() went on
 * answering true (a generated column satisfies an information_schema probe exactly like a real one), and the
 * INSERT in routes/entities.js went on naming the column. Postgres refuses that:
 *
 *     428C9  cannot insert a non-DEFAULT value into column "is_test"
 *
 * ⚠️ EVERY REGISTRATION, not just a fixture one — `is_test: isFixture` is a boolean either way, so the column
 * was always named. Proven against production in a rolled-back transaction before this was written.
 *
 * ⭐ SO IT ANSWERS A POPULATION NOW, and null means “say nothing, let the DEFAULT and b248's inheritance
 * trigger decide” — which is the right answer for an ordinary sign-up and the only safe one for a child mint.
 */
function atRegistration(email, hasPopulation) {
  const isFixture = require('./entitykind').atRegistration(email) === 'test';
  /* before b249 there was no population column and the axis lived in entity_kind */
  if (!hasPopulation) return { entity_kind: isFixture ? 'test' : 'customer', population: null };
  /* ⚠️ null, not 'live': the DEFAULT already says live, and naming it would override b248's inheritance for
     anything minted with a parent. Say only what is not already true. */
  return { entity_kind: 'customer', population: isFixture ? 'test' : null };
}

/**
 * ── ⭐⭐⭐ MAY THESE TWO TRADE? — the database's rule, asked at the door instead of only at the end ─────────────────
 *
 * Athi, 2026-10-02: two counter bills sat "pending" with the network green. Their customers had been added to the shop's
 * list by Add customer, which asked nothing; the counter offered to send them their copy; and the bill was refused at
 * the very last step. Three doors, three rules — and the one that knew the answer was the last.
 *
 * ⭐ THIS IS b249's chit_populations_must_match, WORD FOR WORD, plus "can they receive a chit at all" (lib/local-identity
 * onRailSql). A RULE, not a capability: it does nothing by itself, everything that names another business asks it.
 * The trigger stays the final guard; this makes every door say no early, in the same words.
 *   · same population → yes · either `serves_all_populations` (operator, standards) → yes
 *   · either population unknown (before b249) → yes, as the trigger does · otherwise → no
 * ⚠️ SEC-186: the columns are named, never read through to_jsonb(row) (a whole-row read of identities is 42501 for cb_app); b249 is long run everywhere.
 * tests/may-trade.test.cjs holds it to the migration's text: change one without the other and that test fails.
 *
 * `a` is the alias of the OTHER party's identities row; `me` is an SQL expression for this shop's identity_id.
 */
function sameWorldSql(a, me) {
  const pop = (x) => `(${x}.population::text)`; /* SEC-186: a named column, never to_jsonb(row): cb_app cannot read the credential columns, so a whole-row read is 42501 */
  const all = (x) => `COALESCE(${x}.serves_all_populations, false)`;
  return `NOT EXISTS (SELECT 1 FROM identities _me WHERE _me.identity_id = ${me}
            AND ${pop('_me')} IS NOT NULL AND ${pop(a)} IS NOT NULL AND ${pop('_me')} <> ${pop(a)}
            AND NOT ${all('_me')} AND NOT ${all(a)})`;
}
function mayTradeSql(a, me) {
  return `(${require('./local-identity').onRailSql(a)} AND ${sameWorldSql(a, me)})`;
}

/**
 * The same question for one party, with the reason in words for the screen. → { ok: true } or { ok: false, why }.
 * `db` is optional (a withEntity handle); without it the plain pool is used, as the send route's lookups are.
 * ⚠️ Never throws: a check that cannot run answers { ok: false, unknown: true } — the caller decides what that costs.
 */
async function mayTrade(mine, them, db) {
  try {
    const runQuery = db ? db.query.bind(db) : query;
    const result = await runQuery(
      `SELECT i.display_name, i.status, i.user_id,
              ${require('./local-identity').onRailSql('i')} AS on_rail,
              ${sameWorldSql('i', '$1')} AS same_world,
              i.population::text AS theirs, i.entity_kind::text AS kind,
              (SELECT m.population::text FROM identities m WHERE m.identity_id = $1) AS mine
         FROM identities i WHERE i.identity_id = $2`,
      [mine, them]
    );
    const row = result.rows[0];
    const verdict = require('./local-identity').verdict(row);
    if (!verdict.ok) return { ok: false, code: verdict.why, why: verdict.say };
    return { ok: true };
  } catch (err) {
    log.fellBack('istest mayTrade: could not check — answering unknown', err);
    return { ok: false, unknown: true, code: 'unknown', why: 'could not be checked just now' };
  }
}

/**
 * ── ⭐ THE ONE "IS THIS A LAB SHOP?" — the same axis, asked for the labs (RAIL-LAB-SRV1, 2026-10-14) ──────────────
 *
 * A lab shop is a shop that does not count: b249's own rule, `is_test = (population <> 'live')`. There is no second
 * flag — the Rail Lab, like a human tester's test entity, is a shop whose population is not live. A population the
 * database has not stated yet (null — before b249, or the DEFAULT) is LIVE: the DEFAULT already says live, and a lab
 * action on an unstated shop must fail safe, never run against a real business's books.
 *
 *   isLab(population)     → boolean — the shop-level test, word for word the generated column
 *   maySample(population) → { ok: true } | { ok: false, why: 'live_shop', say }
 *                           the server's may/why for "may this shop try a sample chit on the rail" (GET /api/facts/rail
 *                           answers it as `may_sample`; POST /chits/send refuses a lab chit with the same words).
 *   isLabChit(business_json) → the chit-level mark the sender declares (`business_json.lab: true`, the is_promotion path);
 *                           routes/chits.js echoes it onto summary_json.lab so every co-held copy says what it is.
 * The sentence is a shopkeeper's: what happened · what it means · what to do. Any client that branches on it reads
 * `why` (the code), never the words.
 */
const LAB_WHY = { live_shop: 'This is a live shop, so a lab chit cannot be sent from it. Try it in a test shop.' };
function isLab(population) {
  return population != null && String(population) !== 'live';
}
function maySample(population) {
  return isLab(population) ? { ok: true } : { ok: false, why: 'live_shop', say: LAB_WHY.live_shop };
}
function isLabChit(business_json) {
  return !!(business_json && typeof business_json === 'object' && business_json.lab === true);
}

module.exports = { ready, where, atRegistration, sameWorldSql, mayTradeSql, mayTrade, isLab, maySample, isLabChit, LAB_WHY };
