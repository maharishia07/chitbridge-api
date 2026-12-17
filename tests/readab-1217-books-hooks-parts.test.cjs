// @guard
/**
 * tests/readab-1217-books-hooks-parts.test.cjs — the unit evidence (DISCIPLINES §7) for the two part files split out of lib/books-hooks.js:
 * lib/books-hooks-receipt.js (a counter receipt's own waits) and lib/books-hooks-reverse.js (taking a posting back).
 * No database: a stand-in connection that is down, and the modules as they are.
 *
 * HAND-COMPUTED (each expectation is the rule's own sentence):
 *   receipt supplier   the seller's legal name wins, else the party's name, else "the supplier"; the input's party wins, else the seller on the rail, else nobody
 *   receipt waits      no invoice or no lines = a queue naming the bill; a taxed bill whose supplier state is unknown waits for their tax number; a missing, blank or unreadable total waits
 *   take-back          a refusal the books MEANT (refused, BOOKS_ · PERIOD_ · YEAR_) is told from a failure; with the database down nothing was taken back (fail closed: false, never a guess)
 * MIN unit-per-rule
 * MIN refusal-path
 * MIN fail-closed
 * CARD 16-finance/books-posting
 */
'use strict';
const path = require('path');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const API = path.join(__dirname, '..');

/* a database that is down: every entry point of db/index.js refuses */
const dbPath = require.resolve(path.join(API, 'db'));
const downError = Object.assign(new Error('the database is unavailable'), { code: 'ECONNREFUSED' });
const dbDown = new Proxy({}, { get: (_, name) => (name === '__esModule' ? false : async () => { throw downError; }) });
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: dbDown };

let pass = 0;
let fail = 0;
const check = (name, ok, extra) => {
  if (ok) pass++;
  else {
    fail++;
    console.log('  FAIL ' + name + (extra ? '\n       ' + extra : ''));
  }
};

const receipt = require(path.join(API, 'lib', 'books-hooks-receipt'));
const reverse = require(path.join(API, 'lib', 'books-hooks-reverse'));
const ENTITY = '11111111-1111-1111-1111-111111111111';

(async () => {
  /* receipt supplier */
  check('seller name wins', receipt.receiptSupplierName({ seller: { LglNm: ' Acme Ltd ' } }, { party: { name: 'Other' } }) === 'Acme Ltd');
  check('party name when no seller name', receipt.receiptSupplierName({}, { party: { name: 'Other' } }) === 'Other');
  check('"the supplier" when neither', receipt.receiptSupplierName({}, {}) === 'the supplier');
  check('input party wins', receipt.receiptSupplierOf({ party: 'p1' }, { seller: { entity_id: 's1' } }) === 'p1');
  check('seller on the rail next', receipt.receiptSupplierOf({}, { seller: { entity_id: 's1' } }) === 's1');
  check('nobody known = null', receipt.receiptSupplierOf({}, {}) === null);

  /* receipt waits */
  const noLines = receipt.receiptLinesWait(null, 'B1', 'Acme');
  check('no invoice waits, naming the bill', noLines && noLines.kind === 'queue' && /Bill B1 from Acme has no lines to post/.test(noLines.why));
  check('an empty ItemList waits', receipt.receiptLinesWait({ ItemList: [] }, 'B1', 'Acme').kind === 'queue');
  check('a bill with a line goes on', receipt.receiptLinesWait({ ItemList: [{}] }, 'B1', 'Acme') === null);
  const taxedUnknown = receipt.receiptUnreadableWait({ ItemList: [{ GstRt: 18 }], _cb: { supply: 'unknown', scheme: 'gst' } }, { total: 100 }, 'Acme', 'B1');
  check('a taxed bill with an unknown state waits for their tax number', taxedUnknown && taxedUnknown.wait === 'state' && /GST but their state is not known/.test(taxedUnknown.why));
  check('an untaxed bill with an unknown supply goes on', receipt.receiptUnreadableWait({ ItemList: [{ GstRt: 0 }], _cb: { supply: 'unknown' } }, { total: 100 }, 'Acme', 'B1') === null);
  for (const total of [undefined, null, '', 'abc']) {
    const wait = receipt.receiptUnreadableWait({ ItemList: [{}] }, { total }, 'Acme', 'B1');
    check('an unreadable total (' + String(total) + ') waits', wait && wait.kind === 'queue' && /no readable total/.test(wait.why));
  }
  check('a readable total goes on', receipt.receiptUnreadableWait({ ItemList: [{}] }, { total: '100.50' }, 'Acme', 'B1') === null);

  /* take-back */
  check('a refused error is a refusal the books meant', reverse.isBooksRefusal({ refused: true }) === true);
  check('BOOKS_ / PERIOD_ / YEAR_ codes are refusals', ['BOOKS_LOCKED', 'PERIOD_CLOSED', 'YEAR_CLOSED'].every((code) => reverse.isBooksRefusal({ code }) === true));
  check('a plain failure is not a refusal', reverse.isBooksRefusal(new Error('boom')) === false && reverse.isBooksRefusal(null) === false);
  check('with the database down nothing was taken back (fail closed)', (await reverse.wasTakenBack(ENTITY, 'chit-1', null)) === false);
  const off = await reverse.chitWithdrawn(null, ENTITY, 'chit-1', 'void', 'u');
  check('with the books unread a withdrawn chit answers off, not a guess', off && off.off === true);

  console.log(fail ? 'FAIL ' + fail + ' (' + pass + ' passed)' : 'PASS ' + pass + ' checks');
  process.exitCode = fail ? 1 : 0;
})().catch((error) => {
  console.log('CRASH ' + (error && error.stack));
  process.exitCode = 1;
});
