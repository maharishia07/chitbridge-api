// @stage tested
// @stage-note [BOOKS · MOVE IN · FILE NOT LOADED] a file that fails to import is said so plainly: which words, which code, and that the books are incomplete until it loads.
'use strict';
/**
 * lib/move-in-not-loaded.js — THE ANSWER WHEN A MOVE-IN FILE DID NOT LOAD (P1, PM/verify/BOOKS-RERUN-2026-12-19.md: three xero3 files timed out at 15 s and answered a bare 500, the books stayed short and nobody was told).
 * OWNS      the one mapping of a failed import to its problem spec: a fault a retry can fix (statement timeout, lost connection, deadlock, serialization) is 503 MOVE_IN_NOT_LOADED; any other fault stays the logged 500 INTERNAL; a refusal on purpose (4xx) is left as it is
 * CALLED BY routes/books.js POST /move-in/import (the catch) · tests/movein-not-loaded-1219.test.cjs
 * FLOW      failure → refusalOf(failure) (the ledger's mapper) → 4xx: kept · retryable: 503 + the register's words · else: the 500 it already was
 * CARD      14-accounting/move-in-from-xero-quickbooks
 * OWNER     cb-connect
 * RISK      money
 * The web page adds the file's name and "your books are incomplete until it loads" to ANY failed press (cap-move-in.js miImport), including a network failure that never reaches this file.
 */
const { refusalOf } = require('./books-contract');
const { known } = require('./knownerr');
const CODE = 'MOVE_IN_NOT_LOADED';
const RETRYABLE_SQLSTATE = /^(40001|40P01)$/; /* serialization failure, deadlock: a second try is a fresh run (57014 and the lost-connection classes are knownerr's) */
const WORDS = 'This file did not load, so your books are incomplete until it does.';
/** true when a second try of the same file can succeed: the statement ran past its cap, the connection died, the database chose a victim */
const retryable = (failure) => Boolean(failure) && (RETRYABLE_SQLSTATE.test(String(failure.code || '')) || (known(failure) || {}).status === 503);
/** the problem spec for the import route's catch: the ledger's own answer, except that a retryable fault says the file did not load */
function importFailure(failure, req) {
  if (failure && failure.code === 'IMPORT_RUNNING') { const wait = 30; return { status: 409, code: 'IMPORT_RUNNING', detail: String(failure.message), hint: 'Wait for the running import to finish, then send the file again.', params: { retry_after_seconds: wait }, legacy: { error: 'Import running', message: String(failure.message), code: 'IMPORT_RUNNING' } }; } /* BAS-X3-NONDET-1: a second import of one shop is turned away at once; Retry-After from params */
  const spec = refusalOf(failure, req);
  if (spec.status < 500 || !retryable(failure)) return spec;
  return { status: 503, code: CODE, detail: WORDS, hint: 'Try the same file again.', legacy: { error: WORDS, message: WORDS, code: CODE } };
}
/** the dry run's catch (A0-12): the same retryable faults answer the register's own 503 words (statement timeout, busy pool, a place not given in time) instead of a bare 500; nothing was written, so no "books incomplete" sentence */
function previewFailure(failure, req) {
  const spec = refusalOf(failure, req);
  const said = spec.status >= 500 && retryable(failure) ? known(failure) : null;
  if (!said) return spec;
  return { status: 503, code: said.body.code, detail: said.body.message, hint: said.body.hint, legacy: said.body };
}
module.exports = { importFailure, previewFailure, retryable, CODE, WORDS };
