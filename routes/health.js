'use strict';
/**
 * routes/health.js — GET /health: the uptime probe's door (moved out of server.js, answering byte for byte as before).
 * OWNS      the health answer: status, version, the database state (E07) and the process counters (audit lost, money mismatches, output keys dropped, legacy tokens).
 * CALLED BY server.js (app.use('/health')) · the host's health check · the uptime probe · lib/plumbing-contract.js (its operation).
 * FLOW      one `SELECT 1` given 2 s → db ok | slow | down → 200 either way; a fault outside that check → next(err) → the app's one error handler (a Problem 500)
 * CARD      28-platform-and-operations/api-standard
 */
const express = require('express');
const { HEALTH } = require('../lib/plumbing-contract');
const log = require('../lib/logger');

const router = express.Router();
/** B6: true when a required file is missing, an adopted engine drifted from its pin, or a connector that is set up is down (not set up is a choice, not a fault) */
const degradedOf = (caps, connectors, db) => db === 'down' || caps.missing > 0 || caps.engine_drift > 0 || connectors.down > 0;

/** what a read on this page is given: 2 s, then the page answers without it (the host asks "are you alive" here) */
const within2s = (work) => Promise.race([work, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 2000).unref())]);

/** RAIL-243: whether the certificate should be renewed soon; null when the database is not well or does not answer in time */
function renewSoon(db) {
  if (db !== 'ok') return null;
  return within2s(require('../lib/netrenew').ownRenewSoon()).catch((failure) => {
    log.fellBack('health: the certificate was not read in time', failure, 'debug');
    return null;
  });
}

/** E07: one `SELECT 1`, given 2 s — db 'ok' under DB_SLOW_MS, 'slow' over it, 'down' when it fails or never answers → { db, db_ms }. The status stays 200 either way: this says how the database is, it does not take the API out of rotation. */
async function probeDb() {
  try {
    const askedAt = Date.now();
    await within2s(require('../db').query('SELECT 1'));
    const db_ms = Date.now() - askedAt;
    return { db: db_ms > require('../lib/dbwatch').slowMs() ? 'slow' : 'ok', db_ms };
  } catch (failure) {
    log.fellBack('health: the database did not answer SELECT 1 - reported as down', failure, 'debug'); /* the probe still gets its 200; db says down */
    return { db: 'down', db_ms: null };
  }
}

// @does Nothing in -> we check that the database answers in time -> status with db ok, slow or down, always 200 (public).
router.get('/', ...HEALTH.checked('GET /'), async (req, res, next) => {
  try {
    const { db, db_ms } = await probeDb();
    res.json({
      status: db === 'down' ? 'DEGRADED' : 'OK' /* liveness stays HTTP 200; a monitor reading status !== 'OK' now sees a down database */,
      platform: 'Chit and Bridge',
      version: require('../package.json').version /* E07: from package.json, not a literal */,
      db,
      db_ms,
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development',
      ...(require('../lib/fault-switch').mayFault() ? { fault_switch: true } : {}) /* QA-199: only while on, so a forgotten switch is seen */,
      /* which build answers — Railway sets this; it is how a spec that fails right after a push tells 'not deployed yet' from 'broken' */
      commit: process.env.RAILWAY_GIT_COMMIT_SHA || process.env.SOURCE_COMMIT || null,
      region: process.env.RAILWAY_REPLICA_REGION || process.env.RAILWAY_REGION || null,
      web: require('../lib/public-base').webBase() || null /* HX1: the site this api serves (PUBLIC_WEB_BASE) — a counter learns it here */,
      /* SEC-SMALL: IAM audit rows this process could not write since boot (lib/access-events.lostCount) — a reviewer wants to see 0 */
      audit_lost: require('../lib/access-events').lostCount(),
      /* ACC-206 B: support tickets this process raised for a money mismatch since boot (lib/money-check) — cb-health reads it daily; anything above 0 is our defect to find */
      money_mismatch: require('../lib/money-check').count(), ...require('../lib/send-money').absentCounts() /* CTR-246: send_bridge_absent · send_heads_absent — bills passed from an old till build; 0 for 14 days → the check tightens */, ...require('../lib/books-reconcile').health() /* ACC-266: books_unposted · books_unposted_oldest_s · books_reconcile_age_s · swallow counters */,
      /* RAIL-243: true when this network member's certificate has a quarter of its life or less left, or none counts (renewal is failing); false otherwise; null: not a member. */
      membership_renew_soon: await renewSoon(db),
      /* S34: keys the output allow-list would drop (OUTPUT_ALLOWLIST=report, the default) or dropped (enforce) since boot — Athi switches production to enforce after 7 days at 0 */
      output_dropped: require('../lib/output-allowlist').droppedCount(),
      /* K-SEC PR A: tokens with no jti since boot — minted · customer_minted · used · refused, and whether LEGACY_TOKEN_REFUSE is on.
         Athi turns the refusal on after 7 days of minted: 0 here (SECURITY-BACKLOG.md) */
      legacy_tokens: require('../lib/person-session').legacyCounts(), capabilities: require('../lib/capabilities').counts(), connectors: require('../lib/connector-state').counts() /* ERR-2/8: COUNTS only (no names); names stay in the boot log and behind sign-in */, degraded: degradedOf(require('../lib/capabilities').counts(), require('../lib/connector-state').counts(), db) /* ERR-R5 (B6): any part missing, any engine drifted, any connector down */
    });
  } catch (err) {
    next(err);
  }
});

router.openapi = { paths: HEALTH.pathsOf(), schemas: {} };
module.exports = router;
