'use strict';
/**
 * tests/ledger-paged-1133.test.cjs — REQ-1133a: GET /ledger/:account answers ONE page when nothing is asked (100 lines, the running balance carried by pageSums), never the whole range; the web follows `next` for the rest.
 * HAND CASES: nothing asked -> limit 100, no cursor; the cursor a page answers (cursorOf of its last entry) read back by the next ask is the same entry (page 2 starts after page 1's last line); a size past the maximum is clamped to 500;
 *   the answer names `more` (true while next is set); the route source reads the ledger through Daybook.daybookPageQ (fails on the old pageQ, which answered null = every row).
 * MIN fail-closed: undo the route fix and the source check below fails, and the register column reads "everything" again.
 * MIN refusal-path: an unasked read is a page, never null; a size past the maximum is clamped.
 * OWNS    the proof the Ledger is bounded when nothing is asked.
 * CALLED BY scripts/guards.cjs · CI. Pure: no database.
 * FLOW    GET /ledger/:account ──▶ Daybook.daybookPageQ(req.query) ──▶ S.entryPage / S.pageSums ──▶ { lines, total, page, limit, next, more }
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

check('nothing asked: ONE default page, no cursor', () => {
  const pg = D.daybookPageQ({});
  assert.ok(pg && pg.limit === S.PAGE_DEFAULT && pg.after === null);
});
check('page 1 -> next cursor -> page 2 starts after page 1\'s last entry; the last page has no next', () => {
  const lastOnPageOne = { date: '2026-10-31', no: 'JV/2026/0100' };
  const cursor = D.cursorOf(lastOnPageOne);
  assert.strictEqual(cursor, '2026-10-31|JV/2026/0100');
  assert.deepStrictEqual(D.daybookPageQ({ limit: '100', after: cursor }).after, lastOnPageOne);
  assert.strictEqual(D.cursorOf(null), null);
});
check('a size past the server maximum is clamped to 500', () => {
  assert.strictEqual(D.daybookPageQ({ limit: '99999' }).limit, S.PAGE_MAX);
});
check('the ledger route reads its page through Daybook.daybookPageQ (the old pageQ answered null = every row)', () => {
  assert.ok(/Daybook\.daybookPageQ\(req\.query\)/.test(ledger), 'GET /ledger/:account no longer reads daybookPageQ');
  assert.ok(!/[^.\w]pageQ\(req\.query\)/.test(ledger), 'GET /ledger/:account reads pageQ again (null = every row)');
});
check('the answer names `more` beside `next` (the till shape: more + next)', () => {
  assert.ok(/more: p\.next != null/.test(ledger) && /more: out\.more/.test(ledger));
});
console.log(pass + ' passed, ' + fail + ' failed');
if (fail) process.exitCode = 1;
