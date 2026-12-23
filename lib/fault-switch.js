'use strict';
/**
 * fault-switch.js — the SIT-only FAULT SWITCH (the owner 10 Dec 2026, PM/ATHI-DECISIONS.md; QA-199): on a booked SIT box, one request can ask for ONE named registered error code
 * and get it through the normal problem() path, so the renderer card and the request log line of an infrastructure answer (503 X_NOT_MIGRATED, DB_CONNECTION_LOST, ...) are proven
 * exactly as real. A healthy box never raises those, so no run could show them before.
 * OWNER     cb-security
 * RISK      security
 * OWNS      mayFault · faultPostureErrors · faultNotices · faultMiddleware (the headers x-cb-fault: <CODE> and x-cb-fault-key)
 * CALLED BY server.js (the boot refusal beside the OTP posture, the middleware right after the request logger) · lib/dev-otp.js bootPreflightErrors · routes/health.js (fault_switch only while on)
 * FLOW      env flag + env word + database host + no Railway variable ──▶ mayFault() ──▶ header names a registered code ──▶ problem() with the register's status and words
 * CARD      28-platform-and-operations/api-standard
 */
const devOtp = require('./dev-otp');
const { problem } = require('./problem');
const logger = require('./logger');
const { dbHostIsUnmanaged } = require('./test-taxid-switch')({ env: devOtp.env, openEnvs: devOtp.OPEN_ENVS });

/** the env words a SIT box or a local stack carries: the open words and exactly 'staging' (the SIT boxes). NOT production, uat, live, prod, nor any other word. */
const SIT_ENVS = devOtp.OPEN_ENVS.concat(['staging']);
const HEADER = 'x-cb-fault', KEY_HEADER = 'x-cb-fault-key';
const flag = () => String(process.env.CB_FAULT_SWITCH || '').trim() === '1';
/** the second secret (cb-critic 10 Dec: a SIT box is a public host): CB_FAULT_KEY, at least 16 characters, random per run; the request must carry it in x-cb-fault-key */
const keyOf = () => String(process.env.CB_FAULT_KEY || '');
const digestOf = (text) => require('crypto').createHash('sha256').update(String(text)).digest();
/** constant-time: both sides hashed to the same length, then compared (cb-security 10 Dec) */
const keyOk = (req) => keyOf().length >= 16 && require('crypto').timingSafeEqual(digestOf(req.headers[KEY_HEADER] || ''), digestOf(keyOf()));
/** the ONLY codes the switch can force: the circle's infrastructure answers (QA-199, class d). Not the whole register. */
const FAULT_CODES = ['ACTION_ALERT_NOT_RECORDED', 'AI_NOT_CONNECTED', 'ATTACHMENT_ENTRY_NOT_READY', 'BOOKS_ACTION_NOT_SWITCHED_ON', 'BOOKS_BASELINE_NOT_MIGRATED', 'BOOKS_ENGINE', 'BOOKS_GRANT_LOG_UNAVAILABLE', 'BOOKS_GRANT_NOT_RECORDED', 'BOOKS_GRANT_NOT_SWITCHED_ON', 'BOOKS_NOT_MIGRATED', 'BOOKS_PACK_NOT_MIGRATED', 'CAPABILITY_UNAVAILABLE', 'CONNECTOR_NOT_SET_UP', 'CRM_NOT_MIGRATED', 'CTP_UNREACHABLE', 'CTP_UNRESOLVABLE', 'DB_CONNECTION_LOST', 'FILE_NOT_KEPT', 'FILE_NOT_OPENED', 'GROUPS_NOT_MIGRATED', 'IDEMPOTENCY_KEY_REQUIRED', 'INTERNAL', 'LEADS_NOT_MIGRATED', 'MARK_ADOPTER_UNKNOWN', 'MARK_NOT_SWITCHED_ON', 'MOVE_IN_NOT_LOADED', 'NO_COUNTRY', 'PRIVACY_NOT_MIGRATED', 'SERVER_BUSY', 'STATEMENT_TIMEOUT', 'TERMS_NOT_MIGRATED', 'VAULT_ENC_UNCONFIGURED'];
/** a POSITIVE reading of the database host (a deny-list lets a new vendor through): loopback, or a bare docker service name (no dot, not an address; open words only), or the exact host in CB_FAULT_HOST (the only way under 'staging') */
/** the database host of DATABASE_URL, lower case; '' when there is none or it does not parse (fails closed) */
function dbHostOf() {
  try {
    return new URL(String(process.env.DATABASE_URL || '')).hostname.toLowerCase();
  } catch (failure) {
    logger.fellBack('fault-switch dbHostOf: DATABASE_URL did not parse — answered not a test box', failure, 'debug');
    return '';
  }
}
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]', '::1'];
const BARE_SERVICE_NAME = /^[a-z][a-z0-9_-]*$/;
const dbHostIsTestBox = () => {
  const host = dbHostOf();
  if (host === '') return false;
  const named = String(process.env.CB_FAULT_HOST || '').toLowerCase();
  if (named !== '' && host === named) return true;
  if (devOtp.env() === 'staging') return false; /* a 'staging' box (SIT, and a sealed UAT box could say it too) names its own database host exactly: CB_FAULT_HOST (cb-security 10 Dec) */
  return LOOPBACK.includes(host) || BARE_SERVICE_NAME.test(host);
};
const onRailway = () => Object.keys(process.env).some((name) => /^RAILWAY_/.test(name));

/**
 * may THIS install force a code? Six things at once, never fewer: the explicit flag CB_FAULT_SWITCH=1 · a CB_FAULT_KEY of 16+ characters · NODE_ENV (trimmed) is an open word or 'staging' (the word alone proves nothing: production carried NODE_ENV=" development" for months and env() trims it) ·
 * the database host is a POSITIVE test host (loopback, a bare docker service name, or CB_FAULT_HOST) · and not a managed host · no RAILWAY_* variable.
 */
/** S03 (23 Dec 2026): the test-box reading alone, with no switch and no key: an open or staging env word, a positive test database host, not a managed host, no Railway variable. The fault switch and the pay door's `test` row both stand on THIS one. */
const postureIsTest = () => SIT_ENVS.includes(devOtp.env()) && dbHostIsTestBox() && dbHostIsUnmanaged() && !onRailway();
const mayFault = () => flag() && keyOf().length >= 16 && postureIsTest();

/** boot: the flag is set where it can never be right: refuse to start (empty when the flag is unset or the place is a SIT box or a local stack) */
function faultPostureErrors() {
  if (!flag() || mayFault()) return [];
  return ['CB_FAULT_SWITCH is set but this is not a SIT box (it needs CB_FAULT_KEY of 16+ characters too) or a local stack (NODE_ENV ' + (devOtp.env() || 'unset') + ', database host managed or unknown, or a Railway variable present) — remove CB_FAULT_SWITCH'];
}

/** boot WARN while the switch is on, every boot, never silent */
function faultNotices() {
  if (!mayFault()) return [];
  return [{ level: 'warn', msg: 'TEMPORARY: the fault switch is ON (x-cb-fault forces a registered error code)', reason: 'CB_FAULT_SWITCH=1 is for a booked SIT box during an error-capture run; unset it and restart when the run is done. /health shows fault_switch: true while on.' }];
}

/** the status a register row answers with: its first number; 'varies' (or none) is a 500 */
const statusOf = (row) => {
  const first = Number(String(row.status || '').split('/')[0]);
  return first >= 400 && first <= 599 ? first : 500;
};

/** the code this request may force, or '' (the switch off, no header, a wrong or missing key, a code outside the 32, or the uptime probe) */
function askedCode(req) {
  if (!mayFault()) return '';
  const asked = String(req.headers[HEADER] || '').trim();
  if (!asked || !keyOk(req) || !FAULT_CODES.includes(asked)) return '';
  return /^[/]health[/]?$/.test(String(req.path || req.url || '')) ? '' : asked; /* the uptime probe is never forced */
}

/** the middleware: with the switch off, or a header that names no listed code, the request goes on untouched and nothing is echoed */
function faultMiddleware(req, res, next) {
  const asked = askedCode(req);
  const row = asked ? require('../docs/error-codes.json').codes.find((one) => one.code === asked) : null;
  if (!row) return next();
  logger.info('fault switch: forcing ' + asked, { id: req.id || null });
  const words = row.shopkeeper && row.shopkeeper !== '-' ? row.shopkeeper : 'Forced by the SIT fault switch.';
  return problem(req, res, { status: statusOf(row), code: asked, detail: words });
}

module.exports = { mayFault, postureIsTest, faultPostureErrors, faultNotices, faultMiddleware, statusOf, HEADER, KEY_HEADER, FAULT_CODES, SIT_ENVS, dbHostIsTestBox };
