// @guard
/* tests/list-controls-dues-1204.test.cjs: GET /api/books/dues and GET /api/books/dues/ids take their search and sort from the one register (lib/list-controls, REQ-1133 section 14), the first circle list on the controls.
 * CARD      28-platform-and-operations/page-limit
 * HAND CASES: both routes are one handler (duesRoute) so the page and the ids read the same set; the search and sort run AFTER the seat's cut (a hidden figure never orders the rows) and BEFORE the one page is cut; the totals beside the page stay the whole set's;
 * the register row names id, search and sort keys for the route; the contract carries q and sort on GET /dues and the closed ids answer with both coded refusals on GET /dues/ids; no route of its own sort or q reading is added (the guard test). Reads the source: no DB. */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
let fail = 0;
const t = (name, fn) => { try { fn(); console.log('  ok  ' + name); } catch (e) { fail++; console.log('  FAIL ' + name + '\n      ' + e.message); } };
const books = read('routes/books.js'), contract = read('lib/books-contract.js');
t('one handler serves the page and the ids', () => {
  assert.ok(/const duesRoute = \(idsOnly\) => async \(req, res\) => \{/.test(books));
  assert.ok(/router\.get\('\/dues', auth, moneyReader, onDues, \.\.\.checked\('GET \/dues'\), duesRoute\(false\)\);/.test(books));
  assert.ok(/router\.get\('\/dues\/ids', auth, moneyReader, onDues, \.\.\.checked\('GET \/dues\/ids'\), \(req, res\) => duesRoute\(true\)\(req, res\)\.catch\(\(err\) => problem\(req, res, refusalOf\(err, req\)\)\)\);/.test(books), 'the ids door is the same duesRoute(true), with its error shape visible on the route');
});
t('the search and sort run after the seat cut and before the page is cut', () => {
  const at = books.indexOf('const whole = await forReader('), apply = books.indexOf('const matched = ListControls.apply(DUES_ROUTE, Dues.listOf(whole.parties, req.query), req.query)'), page = books.indexOf('Dues.pageOfParties(matched');
  assert.ok(at > 0 && apply > at && page > apply, 'order: whole, then the owing filter inside apply, then the page');
  assert.ok(!/Dues\.pageOfParties\(whole\.parties/.test(books), 'the page is cut from the matched rows, never the whole set');
});
t('the totals beside the page are the whole set (the page answer spreads `whole`)', () => assert.ok(/Object\.assign\(\{\}, whole, Dues\.pageOfParties\(matched/.test(books)));
t('the register row names the dues route: id, search and sort keys', () => {
  const row = require('../lib/list-controls').REGISTER['GET /api/books/dues'];
  assert.ok(row && row.id === 'party_id' && row.search.includes('name') && row.sorts.name && row.sorts.balance_minor, 'row');
});
t('the contract: q and sort on GET /dues, the closed ids answer and both refusals on GET /dues/ids', () => {
  assert.ok(/'GET \/dues': \{[^\n]*query: \['asOf', 'side', 'finance', 'control', 'q', 'sort', 'limit', 'after', 'page'\]\.concat\('pattern', 'owing', 'late', 'list', 'band', 'pay_after', 'pay_limit', 'by_day', 'count', 'by', 'every', 'bill_nos'\)/.test(contract)); /* by_day: the Credit calendar's read of the same route (8cecf6564) · count, by, every: what was owed at each period's end (ed70d1696) */
  const line = (contract.split('\n').find((l) => l.startsWith("  'GET /dues/ids'")) || '');
  assert.ok(line && /SORT_NOT_ALLOWED/.test(line) && /TOO_MANY_TO_SELECT/.test(line) && /object\(\['ids', 'total'\]/.test(line));
});
t('the books refusal mapper keeps the two list codes (not the generic BOOKS_REFUSED)', () => {
  const { refusalOf } = require('../lib/books-contract'), LC = require('../lib/list-controls');
  for (const [fn, code] of [[() => LC.sortOf('GET /api/books/dues', { sort: 'password' }), 'SORT_NOT_ALLOWED'], [() => LC.idsOf('GET /api/books/dues', new Array(LC.ID_LIST_MAX + 1).fill({ party_id: 'x' })), 'TOO_MANY_TO_SELECT']]) {
    let err = null; try { fn(); } catch (e) { err = e; }
    const out = refusalOf(err, { id: 'r1', headers: {}, path: '/x' });
    assert.strictEqual(out.status, 422); assert.strictEqual(out.code, code);
  }
});
console.log(fail ? fail + ' failed' : 'all ok');
process.exitCode = fail ? 1 : 0;
