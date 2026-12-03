'use strict';
/**
 * lib/practice-rollup-refresh.js — THE ONE WRITER OF THE STORED CLIENT HEALTH: recomputes the stale clients of each firm with the ONE practice engine and stores the rows.
 * OWNER     cb-accounting
 * RISK      money, access (reads each client's books under that client's own binding; writes only under the firm's own binding)
 * OWNS      staleOf · refreshFirm · sweep (the only INSERT / UPDATE / DELETE of client_health_summary)
 * FLOW      sweep: ops.f_health_pairs() (ids, stamps) → staleOf per pair → per firm refreshFirm → readLiveClients (no look logged, no ceiling) → computeCore (the list's own engine) → shape → storedOf / sortKeysOf / factsOf → upsert under withEntity(firm) → one audit row per client recomputed
 * CALLED BY lib/books-practice.js (start() on the first list read of the process) · tests/practice-rollup-refresh.test.cjs
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * REQ       PM/REQ-CLIENT-HEALTH-ROLLUP-2026-12-03.md
 */
/**
 * ⭐ NO SECOND CALCULATION (REQ D1): every figure here is what lib/books-practice computeCore + shape + lib/practice-health returned; this file only stores it.
 * ⭐ THE VERDICT IS NEVER SKIPPED: a pair from ops.f_health_pairs() lists a grant that is not revoked and not past its end; the network edge and the rest are lib/books-grant liveAmong inside readLiveClients, so a pair whose edge is off is never computed and its stored row is deleted.
 * ⭐ A REFRESH IS NOT A LOOK (cb-security): no list-read log row as the firm's actor; it writes its own row (pattern rollup-refresh, no actor) per client recomputed, so an owner can see the firm's service read their books.
 * ⭐ A BATCH, NEVER A WHOLE FIRM AT ONCE: REFRESH_BATCH clients per firm per sweep, oldest first; the rest wait for the next sweep (pending rows show as "Being prepared").
 */
const db = require('../db');
const books = require('./books-practice');
const grants = require('./books-grant');
const baseline = require('./books-baseline');
const rollup = require('./practice-rollup');
const CLOCK = require('./shop-clock');
const logger = require('./logger');

const REFRESH_BATCH = 100; /* clients recomputed per firm per sweep: one practice read of this size is the 150-client read that ran in about 2.5 s */
const REFRESH_FIRMS = 20; /* firms served per sweep */
const ROLES = [grants.AUDITOR, grants.ADVISER];
const AUDIT_PATTERN = 'rollup-refresh';

const DAILY_MS = 20 * 3600000; /* every row is recomputed at least this often: the figures move with the client's shop day (the enumeration carries no zone, so the sweep uses an age, not a day) */
/** a pair from the enumeration is stale when nothing is stored, the books were touched after the compute, or the compute is older than DAILY_MS */
function staleOf(pair, now) {
  if (!pair.computed_at) return true;
  if ((now || Date.now()) - new Date(pair.computed_at).getTime() > DAILY_MS) return true;
  return !!pair.touched_at && new Date(pair.touched_at) > new Date(pair.computed_at);
}
const UPSERT = `INSERT INTO client_health_summary (firm_entity_id, client_entity_id, grant_id, computed_at, computed_for_day, costs_ok, pending, status_rank, action_count, oldest_days, name_key, facts, row_json)
  VALUES ($1::uuid, $2::uuid, $3::uuid, now(), $4::date, $5::boolean, false, $6::smallint, $7::int, $8::int, $9::text, $10::jsonb, $11::jsonb)
  ON CONFLICT (firm_entity_id, client_entity_id, grant_id) DO UPDATE SET computed_at = now(), computed_for_day = EXCLUDED.computed_for_day, costs_ok = EXCLUDED.costs_ok, pending = false, status_rank = EXCLUDED.status_rank, action_count = EXCLUDED.action_count, oldest_days = EXCLUDED.oldest_days, name_key = EXCLUDED.name_key, facts = EXCLUDED.facts, row_json = EXCLUDED.row_json`;
/** a client with a live grant and nothing stored: a pending row, so the list can say "Being prepared" and the sweep can find it */
const PENDING = `INSERT INTO client_health_summary (firm_entity_id, client_entity_id, grant_id, pending) VALUES ($1::uuid, $2::uuid, $3::uuid, true) ON CONFLICT (firm_entity_id, client_entity_id, grant_id) DO NOTHING`;
const PRUNE = 'DELETE FROM client_health_summary WHERE firm_entity_id = $1::uuid AND NOT (grant_id = ANY($2::uuid[]))';

/** the row to store for one grant: the engine's shaped row (per-caller parts stripped) and its sort keys */
function toStore(grant, row) {
  const keys = rollup.sortKeysOf(row);
  const costsOk = grant.can_see_costs === true;
  const day = CLOCK.today({ timezone: grant.grantor_timezone, country: grant.grantor_country }); /* each client on its OWN shop day (REQ R6) */
  return [grant.grantee_entity, grant.grantor_entity, grant.grant_id, day, costsOk, keys.status_rank, keys.action_count, keys.oldest_days, keys.name_key, JSON.stringify(rollup.factsOf(row, costsOk)), JSON.stringify(rollup.storedOf(row))];
}

/** recompute and store the given clients of one firm (or the oldest REFRESH_BATCH when none are named); returns { stored, pending, pruned } */
async function refreshFirm(firm, wanted) {
  const present = await require('./schema').hasTables(['review_mark', 'bank_rec_log', baseline.TABLE, 'client_health_summary']);
  if (!present.client_health_summary) return { skipped: 'b925 not run' };
  const result = { stored: 0, pending: 0, pruned: 0 };
  const liveGrantIds = [];
  const liveKept = [];
  for (const role of ROLES) {
    const live = await books.readLiveClients(firm, { owner: true, noLog: true, uncapped: true }, [role], present[baseline.TABLE]);
    live.kept.forEach((grant) => { liveGrantIds.push(grant.grant_id); liveKept.push(grant); });
    const pick = wanted ? live.kept.filter((grant) => wanted.has(String(grant.grantor_entity))) : live.kept.slice(0, REFRESH_BATCH);
    const batch = { kept: pick.slice(0, REFRESH_BATCH), checkPoints: live.checkPoints, zone: live.zone };
    if (!batch.kept.length) continue;
    const core = await books.computeCore(batch, {}, null, present);
    const rows = batch.kept.map((grant) => books.shape(core.byId.get(grant.grantor_entity) || { entity_id: grant.grantor_entity, queries: null }, grant, null, core.today, core.sinceOf(grant.grantor_entity)));
    await books.addYearOnYear(rows, core.answer.rows, core.byId, core.today, core.yoyAhead);
    await db.withEntity(firm, async (handle) => {
      for (let i = 0; i < rows.length; i++) await handle.query(UPSERT, toStore(batch.kept[i], rows[i]));
      await grants.writeLogRows(handle, await grants.roleColumnsReady(), batch.kept, firm, { actor: null, pattern: AUDIT_PATTERN }, { status: 200, outcome: 'allowed' });
    });
    result.stored += rows.length;
  }
  await db.withEntity(firm, async (handle) => {
    result.pruned = (await handle.query(PRUNE, [firm, liveGrantIds])).rowCount;
    for (const grant of liveKept) result.pending += (await handle.query(PENDING, [firm, grant.grantor_entity, grant.grant_id])).rowCount; /* a live grant with nothing stored yet shows as pending */
  });
  return result;
}

/** one sweep: the stale pairs of every firm, REFRESH_FIRMS firms at a time, a failure of one firm never stops the rest */
async function sweep() {
  let pairs;
  try { pairs = (await db.query('SELECT firm_entity, client_entity, grant_id, can_see_costs, touched_at, computed_at FROM ops.f_health_pairs()')).rows; } catch (failure) { logger.info('practice-rollup', { skipped: String(failure && failure.message).slice(0, 160) }); return { firms: 0 }; }
  const byFirm = new Map();
  for (const pair of pairs.filter((pair) => staleOf(pair))) { if (!byFirm.has(pair.firm_entity)) byFirm.set(pair.firm_entity, new Set()); byFirm.get(pair.firm_entity).add(String(pair.client_entity)); }
  let firms = 0;
  for (const [firm, clients] of [...byFirm].slice(0, REFRESH_FIRMS)) {
    try { await refreshFirm(firm, new Set([...clients].slice(0, REFRESH_BATCH))); firms++; } catch (failure) { logger.warn('practice-rollup-failed', { firm_entity: firm, error: String(failure && failure.message).slice(0, 160) }); }
  }
  return { firms, stale_firms: byFirm.size };
}
const SWEEP_EVERY_MS = 5 * 60000;
let timer = null;
/** in-process, every 5 minutes (first run after one); PRACTICE_ROLLUP=0 turns it off, and a test run never starts it */
function start() {
  if (timer || process.env.PRACTICE_ROLLUP === '0' || require('./dev-otp').isTestRun()) return false;
  const kick = () => sweep().catch(require('./logger').orElse('practice-rollup sweep: failed, carried on without it'));
  setTimeout(kick, 60000).unref();
  timer = setInterval(kick, SWEEP_EVERY_MS);
  timer.unref();
  return true;
}
module.exports = { start, staleOf, refreshFirm, sweep, toStore, REFRESH_BATCH, AUDIT_PATTERN };
