// OWNS      the one leveled, structured logger (one JSON line per event).
// FLOW      call → level check against LOG_LEVEL → one JSON line on stdout/stderr.
// lib/logger.js — single leveled, toggleable, structured logger.
// CALLED BY lib/access-events.js, lib/ai.js, lib/assign-chit.js, lib/autoraise.js, lib/bill-privacy.js (+106 more)   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// CARD      28-platform-and-operations/api-standard
// Switch verbosity with LOG_LEVEL=debug|info|warn|error|critical (default: info).
// Emits one JSON line per event so logs are greppable/aggregatable (Railway stdout today).
// CRITICAL events also fire a registered sink (DB write / alert) — see log.onCritical().
/**
 * ⭐⭐ THE TAXONOMY — WHAT EACH LEVEL MEANS, so the level keeps meaning something. Athi, 2026-08-22: *"other
 * than success, any other failure should be written as warning, error, critical — the standard way."*
 *
 * ⚠️⚠️ WITHOUT A WRITTEN RULE EVERY DEVELOPER PICKS `error`, and within a month the level is decoration: you
 * cannot alert on it, cannot filter by it, and the one genuinely urgent line is buried among four hundred
 * routine ones. The rule below is the whole point of having levels at all.
 *
 * The test for each is **who should act, and how soon** — not how bad the code felt when it was written.
 *
 *   debug     Nobody acts. Tracing while developing. Off in production by default.
 *             e.g. "GET inbox", cache hit, which branch was taken.
 *
 *   info      Nobody acts. A thing happened that a human might later ask about.
 *             e.g. request received, migration applied, entity registered.
 *
 *   warn      ⚠️ SOMETHING IS WRONG AND THE REQUEST STILL SUCCEEDED. This is the level that catches this
 *             codebase's characteristic bug — the SILENT one. A fallback was used, a column was missing and
 *             defaulted, a cap truncated a list, an optional lookup failed and was swallowed.
 *             **If you are about to write a bare `catch(_) {}`, that is a warn.**
 *             e.g. "pulse query failed, refreshing anyway", "b130 not applied, policy flags not stored".
 *
 *   error     ⚠️ THIS REQUEST FAILED. One person is stuck right now. Someone should look today.
 *             e.g. a 500, a failed write, an upstream that would not answer.
 *
 *   critical  ⚠️⚠️ SOMETHING IS WRONG FOR EVERYONE, OR DATA IS AT RISK. Wake someone.
 *             e.g. the database is unreachable, RLS is off on a tenant table, a migration half-applied, an
 *             attachment row exists whose bytes never landed.
 *             ⭐ Only `critical` fires `onCritical` — so this level is also a promise that the sink can keep.
 *             If everything is critical, the alert is noise and gets muted, and then nothing is critical.
 *
 * ⚠️ ALWAYS PASS THE CORRELATION ID: `log.warn('…', { id: req.id })`. Without it a line is a fact with no
 * story — you can see that something failed and never which request, which entity, or what the person was
 * doing. `req.id` is minted or propagated in server.js and echoed as `X-Request-Id`, so a client report and a
 * server line can be joined by it. That join is impossible to reconstruct afterwards.
 */
const redactor = require('./log-redact'); /* SEC-206: the one redactor; every line below passes it, and a raw console write is wrapped by it */
redactor.installConsole();
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, critical: 50 };
const threshold = LEVELS[String(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

/**
 * ⭐ THE DEFAULT SINK (round CO2, K5 — web docs/compliance/INCIDENT-RUNBOOK.md): a critical line is POSTed as JSON to
 * CB_ALERT_WEBHOOK when that is set, so a person is woken inside the CERT-In 6-hour window instead of finding it in
 * stdout days later. Fire-and-forget with a 3 s timeout: an alert that fails is printed, never thrown, never awaited —
 * the request that raised it carries on exactly as before. Unset → no sink, as it always was. log.onCritical(fn) still
 * replaces it. ⚠️ A boot abort (server.js) exits at once, so its POST may not leave — Railway's crash alert covers that one.
 */
function webhookSink(url) {
  return (rec) => {
    if (typeof fetch !== 'function') return;
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), 3000);
    if (timer.unref) timer.unref();
    Promise.resolve()
      .then(() => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec), signal: abortController.signal }))
      .catch((e) => console.error(JSON.stringify({ t: new Date().toISOString(), level: 'error', msg: 'critical alert not delivered', reason: e && e.message })))
      .finally(() => clearTimeout(timer));
  };
}

let criticalSink = process.env.CB_ALERT_WEBHOOK ? webhookSink(process.env.CB_ALERT_WEBHOOK) : null;

/** write one JSON log line when the level passes LOG_LEVEL; a critical line also goes to the alert webhook when one is set */
function emit(level, msg, ctx) {
  if (LEVELS[level] < threshold) return;
  const rec = redactor.redact({ t: new Date().toISOString(), level, msg, ...(ctx || {}) }); /* SEC-206: before the line AND before the alert webhook */
  const line = JSON.stringify(rec);
  redactor.writeClean(LEVELS[level] >= LEVELS.error ? 'error' : 'log', line);
  if (level === 'critical' && typeof criticalSink === 'function') {
    try {
      criticalSink(rec);
    } catch (e) {
      console.error('criticalSink failed:', e.message);
    }
  }
}

const log = {
  debug: (msg, ctx) => emit('debug', msg, ctx),
  info: (msg, ctx) => emit('info', msg, ctx),
  warn: (msg, ctx) => emit('warn', msg, ctx),
  error: (msg, ctx) => emit('error', msg, ctx),
  critical: (msg, ctx) => emit('critical', msg, ctx),
  onCritical: (fn) => {
    criticalSink = fn;
  } // replace the sink (default: CB_ALERT_WEBHOOK, above)
};

/**
 * ⭐ THE ONE WAY TO CARRY ON AFTER A FAILURE (round T2-HONEST, 14 Oct: "a failure is never 'nothing there'"). A catch that
 * swallows says, in one line, WHAT failed and WHAT is used instead — at warn, the level the taxonomy above gives a bare catch.
 *   catch (e) { log.fellBack('price list not read — the screen shows none', e); }
 *   query(...).catch(log.orElse('roster not read — answering no rows', { rows: [] }))
 * `level` 'debug' is for a catch that is normal flow (a person's input that does not parse), never for a failed read.
 */
log.fellBack = (what, err, level) => log[level === 'debug' ? 'debug' : 'warn'](String(what), { err: err && (err.message || String(err)) });
log.orElse = (what, value, level) => (err) => {
  log.fellBack(what, err, level);
  return value;
};

module.exports = log;
