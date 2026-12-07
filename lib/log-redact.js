'use strict';
// @stage tested
// @stage-note SEC-206: the one log redactor; logger.emit and the console wrap both call it (cb-security, 7 Dec 2026).
/*
 * lib/log-redact.js — the ONE log redactor: no token, secret or personal detail reaches a log line
 * OWNER     cb-security
 * RISK      personal-data
 * OWNS      redact(value) — a copy of any log value with secret and personal values replaced by REDACTED; installConsole() — the one-time wrap of console.log/info/warn/error so a raw write is redacted too
 * CALLED BY lib/logger.js (emit, and the console wrap) · server.js (first line, so the wrap is in before any other module logs) · tests/log-redact.test.cjs · tests/log-no-raw-writer.test.cjs
 * FLOW      log value ──▶ by KEY (a sensitive key WORD hides its whole value) ──▶ by PATTERN (JWT_TOKEN, Bearer, "key":"value", e-mail, long digit run) ──▶ copy with code, request id, route, status kept
 * CARD      28-platform-and-operations/logging-and-observability-db-watch
 * Standards: OWASP Logging Cheat Sheet (data to exclude), ASVS v4 V7.1.1 (no credentials or payment details in logs), GDPR Art 5(1)(c) data minimisation.
 * ⚠️ A key is judged by its WORDS (snake_case and camelCase split), never a substring: filename, hostname, company and payload stay; customer_name and email go.
 * ⚠️ A NET, not a wall: process.stderr.write, Node's own crash print and free-text names cannot be seen here; the ratchet (tests/log-no-raw-writer.test.cjs) and "log no body, no header" are the real controls.
 */
const REDACTED = '[redacted]';
const MAX_DEPTH = 6;
const MAX_STRING = 4000;

const SECRET_WORDS = new Set(['authorization', 'cookie', 'cookies', 'token', 'tokens', 'jwt', 'password', 'passwd', 'secret', 'secrets', 'otp', 'apikey', 'bearer', 'credential', 'credentials', 'signature', 'passphrase', 'cvv']);
const PERSON_WORDS = new Set(['email', 'emails', 'phone', 'mobile', 'msisdn', 'whatsapp', 'tfn', 'abn', 'gstin', 'pan', 'aadhaar', 'aadhar', 'ssn', 'nino', 'iban', 'bsb', 'ifsc', 'salary', 'wage', 'wages', 'payroll', 'dob']);
const NAME_WORDS = new Set(['firstname', 'lastname', 'surname', 'fullname', 'givenname']);
/* keys that carry values the database or the request quoted: hidden whole (a pg `detail` reads Key (email)=(x)) */
const QUOTING_WORDS = new Set(['detail', 'where', 'query', 'parameters', 'params', 'response', 'body', 'headers', 'rawbody']);
/* with one of these words a `name` is a code-side name (a route, a table), not a person */
const CODE_NAME_QUALIFIERS = new Set(['route', 'file', 'table', 'column', 'constraint', 'schema', 'function', 'handler', 'index', 'event', 'type', 'class', 'header', 'hook', 'job', 'test', 'module', 'method', 'script', 'host', 'field']);
const PAY_PARTNERS = new Set(['amount', 'net', 'gross', 'total', 'rate']);
const KEEP_KEYS = new Set(['code', 'request_id', 'requestid', 'req_id', 'id', 'route', 'path', 'status', 'statuscode', 'method', 'level', 'msg', 't', 'ms', 'kind', 'entity', 'person', 'seat', 'rows', 'total', 'bytes', 'origin', 'stack', 'message']);

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const JWT_TOKEN = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const KEY_VALUE = /\b(password|passwd|secret|token|api[_-]?key|otp|authorization|cookie|code_verifier)(["']?\s*[:=]\s*["']?)([^\s"',;&]{3,})/gi;
const JSON_PAIR = /("(?:authorization|cookie|token|password|secret|otp|email|phone|mobile|tfn|abn|first_?name|last_?name|full_?name|name|account_?number|bsb|iban|salary)"\s*:\s*)"[^"]*"/gi;
const PATH_TOKEN = new RegExp('(?<=/)(?!' + UUID + '(?:/|$|\\?))[A-Za-z0-9_-]{32,}(?=/|$|\\?)', 'gi');
const NUMBERS = new RegExp(UUID + '|\\+?\\d(?:[ -]?\\d){7,}(?![A-Za-z0-9])', 'gi'); /* a uuid (kept) or 8+ digits with spaces and dashes (a phone, a tax id, a bank account) */
const DIGIT_LOOKBEHIND = /[A-Za-z0-9-]$/;

/** the lower-case words of a key: snake_case, kebab-case, camelCase and dots split */
function wordsOf(key) {
  return String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** a key whose words name a secret, a person detail, a person's name or a quoted value */
function wordsHide(words) {
  if (words.some((word) => SECRET_WORDS.has(word) || PERSON_WORDS.has(word) || NAME_WORDS.has(word) || QUOTING_WORDS.has(word))) return true;
  return words.includes('name') && !words.some((word) => CODE_NAME_QUALIFIERS.has(word));
}

/** a key that names a bank account number or a pay amount */
function accountOrPayKey(words) {
  if (words.includes('account') && words.some((word) => ['number', 'no', 'num', 'nr'].includes(word))) return true;
  return words.includes('pay') && words.some((word) => PAY_PARTNERS.has(word));
}

/** true when the key's value must be hidden whole */
function keyIsSensitive(key) {
  const flat = String(key).toLowerCase();
  if (KEEP_KEYS.has(flat)) return false;
  const words = wordsOf(key);
  return /apikey|api_key/.test(flat) || wordsHide(words) || accountOrPayKey(words);
}

/** a number run is hidden; a uuid and a date (2026-12-07 …) stay */
function numberRun(run, offset, whole) {
  if (run.includes('-') && /^[0-9a-f]{8}-/i.test(run) && run.length === 36) return run;
  if (/^\d{4}-\d{2}-\d{2}/.test(run)) return run;
  if (offset > 0 && DIGIT_LOOKBEHIND.test(whole.slice(0, offset))) return run;
  return REDACTED;
}

/** a string with secrets and personal patterns replaced */
function redactString(text) {
  let out = String(text);
  out = out.replace(JWT_TOKEN, REDACTED).replace(BEARER, '$1 ' + REDACTED).replace(JSON_PAIR, '$1"' + REDACTED + '"').replace(KEY_VALUE, '$1$2' + REDACTED);
  out = out.replace(EMAIL, REDACTED).replace(PATH_TOKEN, REDACTED).replace(NUMBERS, numberRun);
  return out.length > MAX_STRING ? out.slice(0, MAX_STRING) + '…[cut]' : out;
}

/** the plain fields of an object or Error, each hidden by its key or walked */
function redactFields(source, level, trail) {
  const out = {};
  for (const key of Object.keys(source)) {
    if (source[key] === undefined) continue;
    out[key] = keyIsSensitive(key) && source[key] !== null ? REDACTED : redact(source[key], level + 1, trail);
  }
  return out;
}

/** a string is pattern-redacted, a bigint written as text, anything else (number, boolean, null) as it is */
function redactPrimitive(value) {
  if (typeof value === 'string') return redactString(value);
  return typeof value === 'bigint' ? String(value) : value;
}

/** an object, array, Buffer, Date or Error as its safe copy */
function redactObject(value, level, trail) {
  if (Buffer.isBuffer(value)) return '[binary ' + value.length + ' bytes]';
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map((item) => redact(item, level + 1, trail));
  const source = value instanceof Error ? { message: value.message, stack: value.stack, code: value.code, detail: value.detail } : value;
  return redactFields(source, level, trail);
}

/** redact(value) — a copy of value that is safe to write to a log; never throws (a getter that fails reads as [unreadable]) */
function redact(value, depth, seen) {
  const level = depth || 0;
  if (value === null || typeof value !== 'object') return redactPrimitive(value);
  const trail = seen || new WeakSet();
  if (level >= MAX_DEPTH) return '[deep]';
  if (trail.has(value)) return '[circular]';
  trail.add(value);
  try {
    return redactObject(value, level, trail);
  } catch (failure) {
    return '[unreadable ' + failure.name + ']';
  }
}

let consoleWrapped = false;
let cleanDepth = 0;

/** writeClean(method, line) — the logger's own write of a line it already redacted: the console wrap lets it through untouched */
function writeClean(method, line) {
  cleanDepth += 1;
  try { console[method](line); } finally { cleanDepth -= 1; }
}

/** installConsole() — idempotent; every console.log/info/warn/error argument passes redact() first, so a raw write cannot carry a secret */
function installConsole(target) {
  const out = target || console;
  if (out === console && consoleWrapped) return false;
  for (const method of ['log', 'info', 'warn', 'error']) {
    const original = out[method].bind(out);
    out[method] = (...args) => original(...(cleanDepth > 0 ? args : args.map((arg) => redact(arg))));
  }
  if (out === console) consoleWrapped = true;
  return true;
}

module.exports = { redact, redactString, keyIsSensitive, installConsole, writeClean, REDACTED };
