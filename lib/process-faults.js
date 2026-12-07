'use strict';
// @stage tested
// @stage-note Process-level net: logs UNHANDLED_REJECTION or UNCAUGHT_EXCEPTION, then exits 1 (cb-api, 6 Dec 2026).
/*
 * lib/process-faults.js — the process-level net: a stray rejection or exception is logged with a code, then the process exits as before
 * OWNER     cb-api
 * RISK      security
 * OWNS      the process-level net: an unhandled promise rejection or an uncaught exception is logged once, with a code, and the process then exits non-zero exactly as Node's own default does.
 * CALLED BY server.js startServing (installed only where the port is opened, never when a test or a tool requires the app)
 * FLOW      process 'unhandledRejection' / 'uncaughtException' ──▶ log.critical({ code UNHANDLED_REJECTION | UNCAUGHT_EXCEPTION, message, stack }) ──▶ exitCode 1 ──▶ flush timer ──▶ exit(1)
 * CARD      28-platform-and-operations/api-standard
 * Why exit: a handler removes Node's default exit; staying up after an unknown fault would be a behaviour change, so the line is the only thing added.
 */
const FLUSH_MS = 200;

/** install(log, target?) — idempotent; `target` is the process (a test passes a stand-in with on/exit) */
function install(log, target) {
  const proc = target || process;
  if (proc.__processFaultsInstalled) return false;
  proc.__processFaultsInstalled = true;
  let going = false;
  const stop = (code, failure) => {
    const error = failure instanceof Error ? failure : new Error(String(failure));
    try { log.critical('process fault', { code, err: error.message, stack: error.stack }); } catch (_) { console.error(code, error.message); } /* the log itself failing must not hide the exit */
    proc.exitCode = 1;
    if (going) return proc.exit(1);
    going = true;
    setTimeout(() => proc.exit(1), FLUSH_MS); /* ref'd on purpose: an unref'd timer lets the process end with code 0 */
  };
  proc.on('unhandledRejection', (failure) => stop('UNHANDLED_REJECTION', failure));
  proc.on('uncaughtException', (failure) => stop('UNCAUGHT_EXCEPTION', failure));
  return true;
}

module.exports = { install, FLUSH_MS };
