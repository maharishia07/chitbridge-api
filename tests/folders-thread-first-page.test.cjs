// @guard
/* tests/folders-thread-first-page.test.cjs: GET /folders, /folders/:id/chits, /folders/rules, /folders/messages and GET /chits/:chit_id/messages answer ONE default page when nothing is asked (PG finish batch 2, 4 Dec 2026).
 * HAND CASES: each list reaches the client through firstPageOf (a server max, nothing asked = the first page), never pageArgs on the bare query (nothing asked = every row, register column paged_read whole_when_unasked).
 * Reads the route source, as relationships-first-page does: no DB. The web half is chitbridge-web folders-thread-lists-follow-pages. */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'routes', name), 'utf8');
const CASES = [
  ['folders.js', "PL.pageOut('folders'"],
  ['folders.js', 'const pg = PL.'],
  ['folders.js', "PL.pageOut('rules'"],
  ['folders-inbox.js', "pageLimit.pageOut('messages'"],
  ['chits.js', "PAGE_LIMIT.pageOut('messages', result.rows"]
];
let fail = 0;
for (const [file, anchor] of CASES) {
  try {
    const source = read(file), at = source.indexOf(anchor);
    assert.ok(at >= 0, 'list not found: ' + anchor);
    const call = source.slice(at, at + 200);
    assert.ok(/firstPageOf\(req\.query/.test(call), 'pages through firstPageOf');
    assert.ok(!/pageArgs\(req\.query/.test(call), 'does not read the bare query through pageArgs');
    console.log('  ok  ' + file + ' ' + anchor);
  } catch (e) { fail++; console.log('  FAIL ' + file + ' ' + anchor + '\n      ' + e.message); }
}
console.log(fail ? fail + ' failed' : 'all ok');
process.exitCode = fail ? 1 : 0;
