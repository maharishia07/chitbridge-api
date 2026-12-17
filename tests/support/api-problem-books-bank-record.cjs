/**
 * tests/support/api-problem-books-bank-record.cjs — THE BANK RECORD SCENARIOS of tests/api-problem-books.test.cjs (FIN-70 and the sign-off re-open, R7-09/R8-04).
 * OWNS      BANK_ACCOUNT and BANK_RECORD: the bank reconciliation record's stand-in rows and one scenario per answer of its routes (marks, statements, log, re-open).
 * CALLED BY tests/api-problem-books.test.cjs (once, with the helpers the scenarios already hold); moved out so the test stays under its size baseline.
 * FLOW      record({ X, MOUNT, PARTY, SHOP, STAMP, DAY, HERE }) ──▶ { BANK_ACCOUNT, BANK_RECORD } ──▶ the scenario table
 * CARD      api-hardening/books
 */
'use strict';
const path = require('path');

module.exports = ({ X, MOUNT, PARTY, SHOP, STAMP, DAY, HERE }) => {
/* FIN-70: the bank reconciliation record: the lib is swapped (the stand-in db has no bank_rec_log); the stand-in chart has no bank ledger */
const BANK_ACCOUNT = { account_id: PARTY, code: '1510', name: 'Bank', role: 'bank', is_group: false };
const BANK_MARK = { id: PARTY, seq: 1, account_id: PARTY, kind: 'mark', line_key: '2026-09-30|D|10000|CHQ1', act: 'accept', how: 'ledger', entry_ids: ['JV-1#0'], chit_ids: [], note: null, attach_ref: null, file_hash: 'abc123', by: SHOP, at: STAMP };
const BANK_POSTED = { ref: 'bank:abc123abc123abc123abc123-1', entry_no: 'JV-2', posting_date: DAY, made_at: STAMP, made_by: 'Sam' };
const BANK_STATEMENT = { id: PARTY, seq: 2, account_id: PARTY, kind: 'statement', file_hash: 'abc123', period_from: '2026-09-01', period_to: DAY, opening_minor: 100000, closing_bank_minor: 150000, closing_books_minor: 150000, difference_minor: 0, currency: 'INR', tied: true, overtaken: false, overtaken_n: 0, legacy_difference_minor: null, by: SHOP, at: STAMP };
/* a sign-off that was re-opened (2026-11-29): kept whole, with who, when and why it was re-opened; it was signed with a difference before rule 4, so it carries the legacy words */
const BANK_REOPENED = Object.assign({}, BANK_STATEMENT, { seq: 1, difference_minor: 7500, legacy_difference_minor: 7500, reopened: { by: SHOP, by_name: 'Sam', by_firm: null, at: STAMP, why: 'Signed before rule 4 with a difference' } });
const BANK_REOPEN_REASON = (given) => require(path.join(HERE, 'lib', 'bank-rec-reopen')).reasonOf(given);
const BANK_MARK_KEY = (key) => require(path.join(HERE, 'lib', 'bank-rec-log')).markOf({ act: 'note', key, text: 'x' });
const BANK_REOPEN_BODY = { account: '1510', reason: 'Signed before rule 4 with a 75.00 difference' };
const BANK_REOPEN_URL = MOUNT + '/bank/statements/2/reopen';
const BANK_REOPEN_REFUSES = (reason, code, status, more) => ({ brl: { accountIn: () => BANK_ACCOUNT }, reopen: { reopen: async () => { throw Object.assign(require(path.join(HERE, 'lib', 'bank-rec-signoff')).refuse(reason, code, status), more || {}); } } });
const UNDO_URL = MOUNT + '/bank/statements/' + PARTY + '/undo';
const UNDO_BODY = { entry_ids: [PARTY], reason: 'Wrong file' };
const UNDO_READY = { schema: { hasTable: async () => true, hasColumn: async () => true } };
const UNDO_REFUSES = (code, status) => ({ undo: { undo: async () => { throw require(path.join(HERE, 'lib', 'bank-rec-signoff')).refuse('The entries of this statement changed since you looked, so nothing was undone.', code, status); } } });
const BANK_RECORD = [
  X('bank-marks-added', 'POST /api/books/bank/marks', 201, { body: { account: '1510', file_hash: 'abc123', marks: [{ act: 'accept', key: BANK_MARK.line_key, how: 'ledger', ledger: ['JV-1#0'] }] }, patch: { brl: { accountIn: () => BANK_ACCOUNT, appendMarks: async () => [BANK_MARK] } } }),
  X('bank-statement-signed', 'POST /api/books/bank/statements', 201, { body: { account: '1510', period_from: '2026-09-01', period_to: DAY, opening_minor: 100000, closing_bank_minor: 150000, closing_books_minor: 150000, difference_minor: 0, currency: 'INR', file_hash: 'abc123' }, patch: { brl: { accountIn: () => BANK_ACCOUNT, appendStatement: async () => BANK_STATEMENT } } }),
  X('bank-log-read', 'GET /api/books/bank/log', 200, { url: MOUNT + '/bank/log?account=1510', patch: { brl: { accountIn: () => BANK_ACCOUNT, read: async () => ({ marks: [BANK_MARK], statements: [BANK_STATEMENT], reopened_statements: [BANK_REOPENED], posted: [BANK_POSTED], exceptions: [{ code: 'POSTED_NOT_ACCEPTED', entry_id: PARTY, entry_no: 'JV-2', posting_date: DAY, amount_minor: 5000, currency: 'INR', file_hash: 'abc123', line_no: 3, why: 'Entry JV-2 was posted from a bank line, but no accept mark names it.' }] }) } } }),
  X('bank-log-before-migration', 'GET /api/books/bank/log', 503, { url: MOUNT + '/bank/log?account=1510', patch: { brl: { accountIn: () => BANK_ACCOUNT } } }), /* the real lib: the stand-in database has no table, so the shared record is not set up yet */
  X('bank-account-unknown', 'POST /api/books/bank/marks', 404, { body: { account: 'nope', marks: [{ act: 'undo', key: 'k' }] }, patch: { brl: { accountIn: () => null } } }),
  X('bank-marks-before-migration', 'POST /api/books/bank/marks', 503, { body: { account: '1510', marks: [{ act: 'undo', key: 'k' }] }, patch: { brl: { accountIn: () => BANK_ACCOUNT } } }), /* the real lib: no table in the stand-in database */
  X('bank-statement-before-migration', 'POST /api/books/bank/statements', 503, { body: { account: '1510', period_from: '2026-09-01', period_to: DAY, opening_minor: 100000, closing_bank_minor: 150000, closing_books_minor: 150000, difference_minor: 0, currency: 'INR', file_hash: 'abc123' }, patch: { brl: { accountIn: () => BANK_ACCOUNT } } }),
  X('bank-statement-other-currency', 'POST /api/books/bank/statements', 409, { body: { account: '1510', period_from: '2026-09-01', period_to: DAY, opening_minor: 100000, closing_bank_minor: 150000, closing_books_minor: 150000, difference_minor: 0, currency: 'INR', file_hash: 'abc123' }, patch: { brl: { accountIn: () => BANK_ACCOUNT, appendStatement: async () => { throw Object.assign(new Error('This statement is in USD but the account is kept in INR.'), { code: 'CURRENCY_MISMATCH', refused: true, status: 409, field: 'currency' }); } } } }),
  X('bank-statement-date-not-a-day', 'POST /api/books/bank/statements', 400, { body: { account: '1510', period_from: '2026-09-01', period_to: DAY, opening_minor: 100000, closing_bank_minor: 150000, closing_books_minor: 150000, difference_minor: 0, currency: 'INR', file_hash: 'abc123' }, patch: { brl: { accountIn: () => BANK_ACCOUNT, appendStatement: async () => { throw Object.assign(new Error('period_from is a date, YYYY-MM-DD.'), { code: 'DATE_INVALID', refused: true, status: 400, field: 'period_from' }); } } } }),
  X('bank-reopened', 'POST /api/books/bank/statements/:seq/reopen', 201, { url: BANK_REOPEN_URL, body: BANK_REOPEN_BODY, inWorlds: { brl: { accountIn: () => BANK_ACCOUNT, mustBeReady: async () => undefined } }, patch: { brl: { accountIn: () => BANK_ACCOUNT }, reopen: { reopen: async () => ({ seq: 2, period_from: '2026-09-01', period_to: DAY, reopened: BANK_REOPENED.reopened }) } } }),
  X('bank-reopen-account-unknown', 'POST /api/books/bank/statements/:seq/reopen', 404, { url: BANK_REOPEN_URL, body: { account: 'nope', reason: 'Signed before rule 4' }, patch: { brl: { accountIn: () => null } } }),
  X('bank-reopen-not-found', 'POST /api/books/bank/statements/:seq/reopen', 404, { url: BANK_REOPEN_URL, body: BANK_REOPEN_BODY, patch: BANK_REOPEN_REFUSES('That sign-off was not found on Bank.', 'BOOKS_NOT_FOUND', 404) }),
  X('bank-reopen-not-latest', 'POST /api/books/bank/statements/:seq/reopen', 409, { url: BANK_REOPEN_URL, body: BANK_REOPEN_BODY, patch: BANK_REOPEN_REFUSES('A later month is still signed off (to 2026-10-31). Re-open the latest sign-off first, then this one: nothing is undone behind your back.', 'BANK_SIGNOFF_NOT_LATEST', 409) }),
  X('bank-reopen-already', 'POST /api/books/bank/statements/:seq/reopen', 409, { url: BANK_REOPEN_URL, body: BANK_REOPEN_BODY, patch: BANK_REOPEN_REFUSES('This sign-off was already re-opened.', 'BANK_SIGNOFF_ALREADY_REOPENED', 409) }),
  X('bank-reopen-reason-missing', 'POST /api/books/bank/statements/:seq/reopen', 422, { url: BANK_REOPEN_URL, body: { account: '1510', reason: 'x' }, patch: { brl: { accountIn: () => BANK_ACCOUNT }, reopen: { reopen: async (db, e, account, seq, reason) => BANK_REOPEN_REASON(reason) } } }), /* the real reasonOf (3 to 500 characters) runs first in the write, before the stand-in database is asked */
  X('bank-reopen-before-migration', 'POST /api/books/bank/statements/:seq/reopen', 503, { url: BANK_REOPEN_URL, body: BANK_REOPEN_BODY, patch: { brl: { accountIn: () => BANK_ACCOUNT } } }), /* the real lib: no table in the stand-in database */
  X('bank-marks-reserved-key', 'POST /api/books/bank/marks', 422, { body: { account: '1510', marks: [{ act: 'note', key: 'reopen:2', text: 'x' }] }, patch: { brl: { accountIn: () => BANK_ACCOUNT, appendMarks: async (db, e, account, body) => BANK_MARK_KEY(body.marks[0].key) } } }), /* the real key test of lib/bank-rec-log (the prefix reopen: is the re-open door's own), run in front of the stand-in database */
  /* Undo this statement (b942): the door answered in every status it declares; the rules run in tests/bank-statement-undo.realstack.cjs on a real database. inWorlds: the box's table and column exist, so an unknown or another shop's id reaches the real read and is the one 404 */
  X('undo-statement-done', 'POST /api/books/bank/statements/:file_id/undo', 200, { url: UNDO_URL, body: UNDO_BODY, inWorlds: UNDO_READY, patch: { undo: { undo: async () => ({ ok: true, file_id: PARTY, reversed: [{ entry_no: 'JV-1', reversed_by: 'JV-2' }], words: 'Undone: 1 entry of oct.csv reversed. Nothing was deleted; each reversal is dated on the day of the entry it takes back.' }) } } }),
  X('undo-statement-unknown', 'POST /api/books/bank/statements/:file_id/undo', 404, { url: UNDO_URL, body: UNDO_BODY, inWorlds: UNDO_READY }),
  X('undo-statement-list-changed', 'POST /api/books/bank/statements/:file_id/undo', 409, { url: UNDO_URL, body: UNDO_BODY, patch: UNDO_REFUSES('UNDO_LIST_CHANGED', 409) }),
  X('undo-statement-reason-missing', 'POST /api/books/bank/statements/:file_id/undo', 422, { url: UNDO_URL, body: { entry_ids: [PARTY], reason: 'x' }, patch: { undo: { undo: async (db, e, id, input) => require(path.join(HERE, 'lib', 'bank-statement-undo')).inputOf(input) } } }), /* the real inputOf runs first, as the real undo does */
  X('undo-statement-before-migration', 'POST /api/books/bank/statements/:file_id/undo', 503, { url: UNDO_URL, body: UNDO_BODY }), /* the real lib: no column in the stand-in database */
  X('undo-dry-run-read', 'GET /api/books/bank/statements/:file_id/undo', 200, { url: UNDO_URL, inWorlds: UNDO_READY, patch: { undo: { dryRun: async () => ({ live: [{ entry_id: PARTY, entry_no: 'JV-1', date: DAY, total_minor: 2500, narration: 'Bank charge' }], not_linked: [{ entry_no: 'JV-3', why: 'before_undo' }], may: true, why: null }) } } }),
  X('undo-dry-run-unknown', 'GET /api/books/bank/statements/:file_id/undo', 404, { url: UNDO_URL, inWorlds: UNDO_READY }),
  X('undo-statement-fails', 'POST /api/books/bank/statements/:file_id/undo', 500, { url: UNDO_URL, body: UNDO_BODY, patch: { undo: { undo: async () => { throw new Error('relation "x" does not exist -- SELECT secret FROM vault'); } } } }), /* a fault nobody named answers 500 INTERNAL and says nothing of its cause */
  X('undo-dry-run-fails', 'GET /api/books/bank/statements/:file_id/undo', 500, { url: UNDO_URL, patch: { undo: { dryRun: async () => { throw new Error('relation "x" does not exist -- SELECT secret FROM vault'); } } } }),
  X('undo-dry-run-before-migration', 'GET /api/books/bank/statements/:file_id/undo', 503, { url: UNDO_URL }),
  X('bank-log-date-not-a-day', 'GET /api/books/bank/log', 400, { url: MOUNT + '/bank/log?account=1510&from=not-a-day', patch: { brl: { accountIn: () => BANK_ACCOUNT } } })
];
return { BANK_ACCOUNT, BANK_RECORD };
};
