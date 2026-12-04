// @guard
/* tests/relationships-first-page.test.cjs: the party lists answer ONE default page when nothing is asked (PG finish, 4 Dec 2026): GET /relationships/customers, /suppliers and /suppliers/availability.
 * HAND CASES: each of the three handlers pages through PL.firstPageOf (a server max, nothing asked = the first 50), never PL.pageArgs on the bare query (nothing asked = every row, column paged_read "whole_when_unasked").
 * Reads the route source, as tests/supplier-list-scope.test.cjs does: no DB. The web half is chitbridge-web tests/api-every-page.test.cjs (every screen reads these through apiEveryPage). */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'relationships.js'), 'utf8');
const ROUTES = ["router.get('/suppliers', ", "router.get('/suppliers/availability', ", "router.get('/customers', "];
let fail = 0;
const handlerOf = (head) => {
  const at = source.indexOf(head);
  assert.ok(at >= 0, 'route not found: ' + head);
  const rest = source.slice(at + head.length);
  const next = rest.search(/\nrouter\.(get|post|put|patch|delete)\(|\n\/\/ @does /);
  return rest.slice(0, next < 0 ? rest.length : next);
};
for (const head of ROUTES) {
  try {
    const body = handlerOf(head);
    assert.ok(/PL\.firstPageOf\(req\.query/.test(body), 'pages through PL.firstPageOf');
    assert.ok(!/PL\.pageArgs\(req\.query/.test(body), 'does not read the bare query through PL.pageArgs (nothing asked = every row)');
    console.log('  ok  ' + head.trim());
  } catch (e) { fail++; console.log('  FAIL ' + head.trim() + '\n      ' + e.message); }
}
console.log(fail ? fail + ' failed' : 'all ok');
process.exitCode = fail ? 1 : 0;
