/*
 * OWNS      keeping internal/DB error text out of client responses: safeErr logs the real error and returns the one generic sentence.
 * CALLED BY ~45 route files and lib/problem.js (the 5xx path); see the knowledge-graph line below.
 * FLOW      route catch → safeErr(err, context) → log.error with request id → SAFE_SENTENCE to the caller
 * CARD      28-platform-and-operations/api-standard
 */
// lib/respond.js — keep internal/DB error text out of client responses.
// CALLED BY routes/actors.js, routes/adopt.js, routes/assist.js, routes/attachments.js, routes/books.js (+40 more)   [from the knowledge graph, 2026-10-18 - regenerate: node tools/graph/trace.cjs]
// Logs the real error server-side (so nothing is lost) and returns a generic client message.
// Used as the `message` field in route 500 handlers: res.status(500).json({ error:'X', message: safeErr(err) }).
const log = require('./logger');
/* context (optional): extra log fields such as the request id, so the line can be joined to the answer the caller saw (lib/problem.js) */
const SAFE_SENTENCE = 'Something went wrong — please try again.';
const safeErr = (err, context) => {
  if (err) log.error('API error', Object.assign({ err: err.message || String(err), code: err.code, stack: err.stack }, context));
  return SAFE_SENTENCE;
};

/**
 * the words a caller sees for an error a library THREW: a deliberate refusal (an integer status 400-499 and a sentence) keeps its own words; anything else
 * (no status, a 5xx, no sentence) is SAFE_SENTENCE. The one place that choice is made (Athi walk 16 Dec row 8): a contract never swaps a 4xx's words for SAFE_SENTENCE itself.
 * Never call it for a 5xx's words on purpose: the status test is what keeps SQL, stack and file paths out.
 */
const refusalWords = (err) => {
  const status = err && err.status;
  const meant = Number.isInteger(status) && status >= 400 && status < 500 && typeof err.message === 'string' && err.message.trim() !== '';
  return meant ? err.message : SAFE_SENTENCE;
};
module.exports = { safeErr, SAFE_SENTENCE, refusalWords };
