// @guard
/* tests/connector-trace-first-page.test.cjs: GET /connectors, /connectors/:actorId/connections, /connectors/:actorId/receipts and GET /chits/trace/batches answer ONE default page when nothing is asked (PG finish batch 1, 4 Dec 2026).
 * HAND CASES: each list reaches the client through firstPageOf (a server max, nothing asked = the first 50), never pageArgs on the bare query (nothing asked = every row, register column paged_read whole_when_unasked).
 * Reads the route source, as relationships-first-page does: no DB. The web half is chitbridge-web connector-trace-lists-follow-pages. */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'routes', name), 'utf8');
const CASES = [
  ['connectors.js', "PL.pageOut('receipts'"],
  ['connectors.js', "PL.pageOut('connections'"],
  ['connectors.js', "PL.pageOut(\n        'connectors'"],
  ['chits-trace.js', "PAGE_LIMIT.pageOut('batches'"]
];
let fail = 0;
for (const [file, anchor] of CASES) {
  try {
    const source = read(file), at = source.indexOf(anchor);
    assert.ok(at >= 0, 'list not found: ' + anchor.replace(/\s+/g, ' '));
    const call = source.slice(at, at + 260);
    assert.ok(/firstPageOf\(req\.query/.test(call), 'pages through firstPageOf');
    assert.ok(!/pageArgs\(req\.query/.test(call), 'does not read the bare query through pageArgs');
    console.log('  ok  ' + file + ' ' + anchor.replace(/\s+/g, ' '));
  } catch (e) { fail++; console.log('  FAIL ' + file + '\n      ' + e.message); }
}
console.log(fail ? fail + ' failed' : 'all ok');
process.exitCode = fail ? 1 : 0;
