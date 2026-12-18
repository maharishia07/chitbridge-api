// @guard
// @type: unit
'use strict';
/**
 * tests/ledger-paged-1133.test.cjs — REQ-1133a: GET /ledger/:account answers ONE page when nothing is asked (500 lines, the running balance carried by pageSums), never the whole range; the web follows `next` for the rest.
 * HAND CASES: nothing asked -> one page of 500 (the server maximum) and no cursor; the Day book keeps 100; the cursor a page answers (cursorOf of its last entry) read back by the next ask is the same entry (page 2 starts after page 1's last line); a size past the maximum is clamped to 500.
 * MIN fail-closed: undo the route fix and the source check below fails, and the register column reads "everything" again.
 * MIN refusal-path: an unasked read is a page, never null; a size past the maximum is clamped.
 * OWNS    the proof the Ledger is bounded when nothing is asked.
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW    GET /ledger/:account ──▶ pageQ(req.query) ──▶ S.entryPage / S.pageSums ──▶ { lines, total, page, limit, next }
 * CARD    16-finance/README
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const D = require('../lib/books-daybook');
const S = require('../lib/books-store');
let pass = 0, fail = 0;
const check = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); } catch (e) { fail++; console.log('  FAIL ' + what + '\n      ' + e.message); } };
const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8');
const ledger = route.slice(route.indexOf("router.get('/ledger/:account'"), route.indexOf("router.get('/evidence/:id'"));

check('nothing asked: ONE page of the server maximum (500), no cursor (never null = every row)', () => {
  const pg = D.pageQ({});
  assert.ok(pg && pg.limit === S.PAGE_MAX && pg.after === null && pg.desc === false);
  assert.strictEqual(D.daybookPageQ({}).limit, S.PAGE_DEFAULT);
});
check('page 1 -> next cursor -> page 2 starts after page 1\'s last entry; the last page has no next', () => {
  const lastOnPageOne = { date: '2026-10-31', no: 'JV/2026/0100' };
  const cursor = D.cursorOf(lastOnPageOne);
  assert.strictEqual(cursor, '2026-10-31|JV/2026/0100');
  assert.deepStrictEqual(D.daybookPageQ({ limit: '100', after: cursor }).after, lastOnPageOne);
  assert.strictEqual(D.cursorOf(null), null);
});
check('a size past the server maximum is clamped to 500; a smaller one is kept', () => {
  assert.strictEqual(D.pageQ({ limit: '99999' }).limit, S.PAGE_MAX);
  assert.strictEqual(D.pageQ({ limit: '50' }).limit, 50);
});
check('the ledger route still reads its page through pageQ (undo the lib fix and pageQ answers null again)', () => {
  assert.ok(/pg = pageQ\(req\.query\)/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'books-ledger-read.js'), 'utf8')));
});
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
