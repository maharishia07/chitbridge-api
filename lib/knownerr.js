// CARD 01-rail-core-the-chit/chits-routes
// OWNS  database refusals, one-shot conflicts and refusals thrown on purpose (refused + a 4xx status + a code), answered in words.
// CALLED BY  routes/chits.js send · routes/catalogue.js order/confirm · server.js handler.
// FLOW  err → known(err) → { status, body } | null
'use strict';
/**
 * lib/knownerr.js — A REFUSAL THE DATABASE MAKES ON PURPOSE, ANSWERED AS ONE (external review §23, 2026-09-28).
 *
 * server.js's error handler translated b247's population boundary ("a test entity cannot trade with a production
 * one") into a 409 a person can read. But no route passes its errors to next(err): each route catches its own and
 * answers 500 — so that translation had never once run, and the refusal reached people as "Send failed" /
 * "Order failed", which reads as a fault in the product. The first person files a bug; the second works around it.
 *
 * ⭐ ONE TRANSLATION, USED WHERE THE ERROR IS ACTUALLY CAUGHT: the send route, the storefront order, and the global
 * handler (still the net for anything that does reach it). Matched on the trigger's OWN WORDS, not the bare SQLSTATE —
 * 23514 is every CHECK constraint in the schema, and answering "cannot trade" to a tax-slab violation would be worse
 * than saying nothing. Anything else returns null and the caller answers exactly as it did before.
 *
 * known(err) → { status, body } | null
 */
/** b247's population boundary, matched on the trigger's own words (23514 alone is every CHECK constraint) */
function populationBoundary(err) {
  if (err.code !== '23514' || !/cannot trade with a/.test(String(err.message || ''))) return null;
  return {
    status: 409,
    body: {
      error: 'Test and live cannot mix',
      message: String(err.message),
      hint: err.hint || "Test data must never reach a real business's books. Use a test counterparty.",
      code: 'POPULATION_BOUNDARY'
    }
  };
}

/* ORD-FIX O7 — a shopper code that a first confirm already spent (lib/otp spendShopperOtp): the second tap is told, not given a second order */
const spentCode = (err) => (err.code === 'code_already_used' ? { status: 409, body: { error: 'Already sent', message: err.message, code: 'code_already_used' } } : null);

/** E01 — the body parser's own refusal (lib/limits.js decides the budget per route) */
function tooLarge(err) {
  if (err.type !== 'entity.too.large' && err.status !== 413) return null;
  return {
    status: 413,
    body: {
      error: 'Too large',
      message: 'What was sent is bigger than this address accepts' + (err.limit ? ' (' + Math.round(err.limit / 1024) + ' KB)' : '') + '.',
      code: 'BODY_TOO_LARGE'
    }
  };
}

/**
 * API-14 (BH-1) — a body that is not JSON is the caller's mistake, not ours. body-parser's strict mode refuses a cut-off object AND a bare null, string
 * or number with the same error (type entity.parse.failed), which used to answer 500 on every route that reads a body. None of the parser's words go back.
 */
function unreadableBody(err) {
  if (err.type !== 'entity.parse.failed') return null;
  const sentence = 'What was sent could not be read. It is cut off or is not a proper set of details.';
  return { status: 400, body: { error: 'Invalid JSON', message: sentence, hint: 'Check it is complete, then send it again.', code: 'INVALID_JSON' } };
}

/** ERR middleware (6 Dec 2026) — the body parser's other refusals of the caller's request: a charset or encoding it cannot read (415), a length that does not add up or a request cut off in flight (400). None of the parser's words go back. stream.encoding.set is OUR bug, so it stays a logged 500. */
const NOT_READABLE_TYPES = { 'encoding.unsupported': 415, 'charset.unsupported': 415, 'request.size.invalid': 400, 'request.aborted': 400 };
function requestNotReadable(err) {
  const status = NOT_READABLE_TYPES[err.type];
  if (!status) return null;
  return { status, body: { error: 'Request not readable', message: 'What was sent could not be read. It is cut off or is in a form this address does not accept.', hint: 'Send it again as plain JSON.', code: 'REQUEST_NOT_READABLE' } };
}

/** E01 — 57014 query_canceled: the statement ran past DB_STATEMENT_TIMEOUT_MS (db/index.js sets it) */
function tookTooLong(err) {
  if (err.code !== '57014') return null;
  return {
    status: 503,
    body: {
      error: 'Took too long',
      message: 'The database took too long to answer and the request was stopped. Try again; if it keeps happening, tell us.',
      code: 'STATEMENT_TIMEOUT'
    }
  };
}

/* PLT-86 codes: SQLSTATE class 08, 57P01-03 (admin shutdown, crash, starting up) and the socket's own */
const CONNECTION_LOST = /^(08000|08003|08006|57P01|57P02|57P03|ECONNRESET|EPIPE|ETIMEDOUT)$/;
/** node-pg's own words when the socket is killed under a query: message only, no code. Matched only when the stack comes from pg, so a non-DB error with the same words is not renamed.
 *  ⭐ PLT-86 follow-up (SIT, 5 of 120 answered 500): a query that reaches a client AFTER its socket died (the next statement of the same transaction, a queued query) gets
 *  pg/lib/client.js's "Client has encountered a connection error and is not queryable" (or "Client was closed and is not queryable"): also message only. */
const PG_TERMINATED = /^(Connection terminated( unexpectedly| due to connection timeout)?|Client has encountered a connection error and is not queryable|Client was closed and is not queryable)$/;
const FROM_PG = /[\\/]node_modules[\\/](pg|pg-pool|pg-protocol)[\\/]/;
const pgSocketKilled = (err) => !err.code && PG_TERMINATED.test(String(err.message || '')) && FROM_PG.test(String(err.stack || ''));
/** PLT-86 — the database connection died while the request was in flight: answered 503 in words, the driver's words never go back */
function connectionLost(err) {
  if (!CONNECTION_LOST.test(String(err.code || '')) && !pgSocketKilled(err)) return null;
  return {
    status: 503,
    body: {
      error: 'Database unavailable',
      message: 'The connection to the database was lost while this was being done. Nothing was saved. Try again in a moment.',
      code: 'DB_CONNECTION_LOST'
    }
  };
}

/**
 * ⭐ PLT-85 / SPD-45 — the pool had no free connection within DB_POOL_WAIT_MS: pg-pool's "timeout exceeded when trying to connect" (message only, no code;
 * matched only when the stack comes from pg, as pgSocketKilled is). It was a 500; it is a 503 SERVER_BUSY with Retry-After, in words, and
 * middleware/idempotency reads the same predicate so a busy pool never sends a retried bill down the memory-only path.
 */
const POOL_TIMEOUT = /^timeout exceeded when trying to connect$/;
const isPoolTimeout = (err) => !!err && !err.code && POOL_TIMEOUT.test(String(err.message || '')) && FROM_PG.test(String(err.stack || ''));
/** the pool's timeout, or a wrapper that carries it as err.cause (a rethrow with a new Error loses the pg stack, so the cause is read too) */
const isPoolBusy = (err) => { for (let e = err, depth = 0; e && depth < 4; e = e.cause, depth += 1) if (e.busy === true || isPoolTimeout(e)) return true; return false; }; /* e.busy: lib/limits bulkSlot, a long write that waited its turn too long (A0-12) */
const BUSY_RETRY_AFTER_S = 2;
function busyAnswer() {
  const message = 'ChitBridge is very busy right now. Nothing was saved. Try again in ' + BUSY_RETRY_AFTER_S + ' seconds.';
  return { status: 503, body: { error: 'Busy', message, hint: 'Wait ' + BUSY_RETRY_AFTER_S + ' seconds, then send it again.', code: 'SERVER_BUSY', params: { retry_after_seconds: BUSY_RETRY_AFTER_S } } };
}

/** CUR-1: the money engine's own refusals carry a 4xx status and a code but not `refused`; an unlisted currency must answer 422 in words, not 500; CAT-308 M9b: a price finer than its currency is 400 PRICE_DECIMALS in the engine's words */
const MONEY_REFUSAL_CODES = new Set(['MONEY_CURRENCY_UNKNOWN', 'MONEY_CURRENCY_MISMATCH', 'PRICE_DECIMALS']);

/** FIN-207: the entry that holds the bank line, so a screen can open it; these three by name, nothing else */
function heldEntryOf(err) {
  const held = {};
  for (const name of ['entry_id', 'entry_no', 'posting_date']) if (err[name] !== undefined) held[name] = err[name];
  return held;
}

/**
 * ORD-65 — a refusal a route THROWS on purpose (err.refused, a 4xx status, a code: e.g. deliverEdge's NO_MONEY) keeps its own status,
 * code and words; without this fromError answered it 500 INTERNAL. Books refusals carry no status and are answered by their own routes.
 */
function thrownRefusal(err) {
  const status = Number(err.status);
  if (!(err.refused === true || MONEY_REFUSAL_CODES.has(err.code)) || !err.code || !((status >= 400 && status < 500) || status === 503)) return null; /* 503: a refusal whose cause is OUR read (ACC-286 CREDIT_NOTE_NOT_CHECKED) */
  /* CUR-1b: money's `withdrawn: true` (a code ISO 4217 withdrew) travels with the refusal, so a client can branch without reading prose; documented in docs/ERROR-CODES.md */
  const body = { error: err.title || 'Refused', message: String(err.message), code: err.code };
  if (err.withdrawn === true) body.withdrawn = true;
  return { status, body: Object.assign(body, heldEntryOf(err)) };
}

/**
 * SEC-94 — the sentences of the two triggers whose refusals are answered AS sentences (b251: a work route outside your own network;
 * b252: a population desk that is missing, not a business, or outside its population). Matched on their own words, as populationBoundary is:
 * 23514 is every CHECK in the schema and a plain constraint failure names a table and a constraint, which is not for a person.
 */
const TRIGGER_SENTENCES = [/^work can only be routed inside your own network/, /^no such entity for the .+ desk$/, /^the .+ desk must be a business, not a person$/, /^the .+ desk must itself be in the .+ population/];
/** true when err is one of those triggers' own refusals (so its message and hint are safe to say); anything else is a fault */
const isTriggerRefusal = (err) => !!err && err.code === '23514' && TRIGGER_SENTENCES.some((sentence) => sentence.test(String(err.message || '')));

/** RAIL-99: the far installation said no (409 CTP_REFUSED) or did not answer (502 CTP_UNREACHABLE) — lib/mint.js farEndFailure; the words name who and why */
function farEnd(err) {
  if (!err.farEnd || (err.code !== 'CTP_REFUSED' && err.code !== 'CTP_UNREACHABLE' && err.code !== 'CTP_PEER_INACTIVE')) return null;
  /* SIT run 4: the business is on an installation we no longer deal with (suspended or retired) — refused HERE, before anything is written */
  if (err.code === 'CTP_PEER_INACTIVE')
    return { status: 409, body: { error: 'Not sent', message: String(err.message), hint: 'Nothing was saved. Ask the operator whether that installation is coming back.', code: err.code } };
  const refused = err.code === 'CTP_REFUSED';
  return {
    status: err.status,
    body: {
      error: refused ? 'The other business refused it' : 'The other installation did not answer',
      message: String(err.message),
      hint: refused ? 'Nothing was saved. Check the business and send again.' : 'Nothing was saved. Send it again when they are back.',
      code: err.code
    }
  };
}

/** PLT-85: a read refused because its client had gone (lib/limits refuseIfReaderGone). Nobody reads this answer; it is the registered busy shape so the log line is not a 500 */
const readerGone = (err) => (err && err.clientGone === true ? busyAnswer() : null);

const poolBusy = (err) => (isPoolBusy(err) ? busyAnswer() : null);
/**
 * API-25 backstop: a value that is not a uuid reached a ::uuid cast (22P02 "invalid input syntax for type uuid"). It names no row, so it answers as a row that is not there (404 NOT_FOUND),
 * never a 500. The router guard (lib/id-guard.js) and each door's own schema catch it first; this is for the id that got past both. The driver's words are not relayed.
 */
const isNotAUuid = (err) => !!err && err.code === '22P02' && /type uuid/.test(String(err.message || ''));
const NOT_A_UUID_WORDS = 'Nothing here has that id.';
function notAUuid(err) {
  return isNotAUuid(err) ? { status: 404, body: { error: 'Not found', message: NOT_A_UUID_WORDS, code: 'NOT_FOUND' } } : null;
}

/**
 * ERR-1 (B4) — a part of the product this build needs is missing: a file a lazy require() could not find, or a database door (function or table) that was never installed.
 * It is OUR fault and a retry never helps, so it answers a named 503 CAPABILITY_UNAVAILABLE in words (it was a bare 500 INTERNAL, "try again"); the path, the module name and the SQL are never said (the log has them).
 * Three exact causes only: MODULE_NOT_FOUND for a RELATIVE or absolute path (a package in node_modules is not named a capability), SQLSTATE 42883 / 42P01 (missing function / table), and 23514 carrying the
 * ONE door sentence of the network re-root trigger (b889 body without cb.net_reroot). 23514 is every CHECK in the schema, so no other 23514 is touched: business refusals keep their own 4xx.
 */
const MISSING_FILE = /^Cannot find module '(\.{1,2}[\\/]|\/|[A-Za-z]:[\\/])/;
const MISSING_DOOR_SENTENCE = /^an entity cannot change networks/;
const isCapabilityMissing = (err) =>
  err.code === 'MODULE_NOT_FOUND' ? MISSING_FILE.test(String(err.message || '')) : err.code === '42883' || err.code === '42P01' || (err.code === '23514' && MISSING_DOOR_SENTENCE.test(String(err.message || '')));
function capabilityUnavailable(err) {
  if (!isCapabilityMissing(err)) return null;
  const message = 'A part of ChitBridge this needs is not installed on this server, so it cannot be done right now. Nothing was saved.';
  return { status: 503, body: { error: 'Not available', message, hint: 'Retrying will not help. Tell us this request id and we will restore it.', code: 'CAPABILITY_UNAVAILABLE' } };
}

const READERS = [notAUuid, populationBoundary, capabilityUnavailable, spentCode, tooLarge, unreadableBody, requestNotReadable, tookTooLong, poolBusy, readerGone, connectionLost, thrownRefusal, farEnd];

/** known(err) → { status, body } | null: the first reader that recognises the error; null and the caller answers exactly as before */
function known(err) {
  if (!err) return null;
  for (const reader of READERS) {
    const answer = reader(err);
    if (answer) return answer;
  }
  return null;
}

/**
 * isBadAddress(err) — Express could not decode a value in the address (a lone % or %zz: decodeURIComponent throws a URIError, and Express hands next(err) the same error with status 400,
 * "Failed to decode param"). It is the caller's address, never our fault: the one error handler (server.js) answers 400 ADDRESS_NOT_READABLE, not 500 INTERNAL (column 17: 261 routes).
 */
const BAD_ADDRESS_WORDS = 'A part of the address cannot be read. Nothing was done.';
const isBadAddress = (err) => !!err && (err instanceof URIError || (err.status === 400 && /^Failed to decode param/.test(String(err.message || ''))));

/** the charset a Content-Type names, lower-cased and unquoted; '' when it names none */
const charsetOf = (contentType) => {
  const found = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(String(contentType || ''));
  return found ? found[1].toLowerCase() : '';
};

/**
 * requireUtf8 — ERR middleware (6 Dec 2026, cb-security). A body in any charset but utf-8 is refused 415 REQUEST_NOT_READABLE before ANY parser reads it
 * (body-parser itself accepts every "utf-*" name and decodes it). No charset named means utf-8, so it passes. It hands the refusal to the one final handler,
 * which answers it through requestNotReadable above.
 */
function requireUtf8(req, res, next) {
  const name = charsetOf(req.headers['content-type']);
  if (!name || name === 'utf-8') return next();
  if (name === 'utf8') { /* the parser knows only "utf-8": say it its way, so the same charset is not refused by the parser after this door let it by */
    req.headers['content-type'] = String(req.headers['content-type']).replace(/charset\s*=\s*"?utf8"?/i, 'charset=utf-8');
    return next();
  }
  return next(Object.assign(new Error('charset not accepted'), { type: 'charset.unsupported', status: 415 }));
}

module.exports = { requireUtf8, known, isNotAUuid, isBadAddress, BAD_ADDRESS_WORDS, NOT_A_UUID_WORDS, isTriggerRefusal, connectionLost, isPoolBusy, isCapabilityMissing };
