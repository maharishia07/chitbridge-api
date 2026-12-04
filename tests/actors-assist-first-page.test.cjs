// @guard
/* tests/actors-assist-first-page.test.cjs: GET /actors/:id/tasks, GET /actors/access-events, GET /assist/catalogue-mine and GET /assist/erp-handoffs answer ONE default page when nothing is asked (PG finish batch 3, 4 Dec 2026).
 * HAND CASES: each list reaches the client through firstPageOf (a server max, nothing asked = the first 50), never pageArgs on the bare query (nothing asked = every row, register column paged_read whole_when_unasked).
 * Reads the route source, as relationships-first-page does: no DB. Left whole on purpose: GET /actors (its assign-bar reader needs a page loop first) and GET /assist/questions (the api layer's {ok, data} unwrap drops the total). */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'routes', name), 'utf8');
const CASES = [
  ['actors.js', "router.get('/:id/tasks'"],
  ['actors.js', "router.get('/access-events'"],
  ['assist.js', "router.get('/catalogue-mine'"],
  ['assist.js', "router.get('/erp-handoffs'"]
];
let fail = 0;
for (const [file, anchor] of CASES) {
  try {
    const source = read(file), at = source.indexOf(anchor);
    assert.ok(at >= 0, 'route not found: ' + anchor);
    const body = source.slice(at, at + 900);
    assert.ok(/const pg = PL\.firstPageOf\(req\.query/.test(body), 'pages through firstPageOf');
    assert.ok(!/pageArgs\(req\.query/.test(body), 'does not read the bare query through pageArgs');
    console.log('  ok  ' + file + ' ' + anchor);
  } catch (e) { fail++; console.log('  FAIL ' + file + ' ' + anchor + '\n      ' + e.message); }
}
console.log(fail ? fail + ' failed' : 'all ok');
process.exitCode = fail ? 1 : 0;
