'use strict';
/**
 * lib/right-store.js - the ONE test "the store this page says it is open on is the store the request works in" (REQ-FIRM-SEAT-WRONG-DOCUMENT item 3).
 * OWNER     cb-network
 * RISK      security (one client's book written under another's)
 * OWNS      the store a request CARRIES (header X-Books-Store; the body store_id only on books-actions) · the comparison · the one refusal (409 STORE_MISMATCH, in the one error shape)
 * CALLED BY middleware/books-grant.js (every write a firm seat makes into a client's books, before the grant look) · routes/books-actions.js (rightStore: the carried id is required there)
 * FLOW      request ──▶ carried id (lowercase) ──▶ equals the store the request works in? ──▶ yes: on · no: 409, nothing stored, nothing logged as a look
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 * RULE      the store the request WORKS in comes from the grant row or the owner's own session, never from what the page carries; the carried id only proves the page is not stale.
 */
const STORE_HEADER = 'x-books-store';
const WORDS = 'This page is open on another store than the one you are working in. Nothing was saved. Open the store again.';

/** the store id the page says it is open on: the header; the body's store_id too ONLY where the caller says so (books-actions, whose body carries it: no other books door has a store_id key); '' when it carries none */
const carriedStore = (req, withBody) => String((req.headers && req.headers[STORE_HEADER]) || (withBody && req.body && req.body.store_id) || '').trim().toLowerCase();

/** true when the page carries a store id that is not `working` (or carries none and `required`) */
function mismatch(req, working, required) {
  const carried = carriedStore(req, required);
  if (!carried) return !!required;
  return carried !== String(working || '').trim().toLowerCase();
}

/** the problem pieces of the refusal: one wording, one code, the legacy keys beside it */
const refusal = () => ({ status: 409, code: 'STORE_MISMATCH', detail: WORDS, legacy: { error: WORDS, message: WORDS } });

module.exports = { STORE_HEADER, WORDS, carriedStore, mismatch, refusal };
