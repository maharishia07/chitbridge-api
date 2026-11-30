// @guard
'use strict';
/**
 * books-may-http.test.cjs — GUARD (REQ-ACTION-GRANT, cb-api sign-off 7270567405 A): GET /api/books/may is answered over real HTTP through the real router,
 * with a database that FAILS the test if it is touched and a grant `look` that FAILS if it is called, for every seat and for an acting firm seat.
 *
 * OWNS      the proof that the may read reads no database and writes no grant look row (replaces a source-regex check) · the status and shape of the answers over the wire (200 map, 422 INVALID_INPUT, 403 for a key)
 *           · that server.js mounts routes/books-may BEFORE routes/books (the books router's grant front never sees a /may request).
 * CALLED BY every-test-is-enrolled (the // @guard header)
 * FLOW      stubs: middleware/auth (a seat from a variable) · db (every call counted, then thrown) · lib/books-grant.look (counted, then thrown) → express app → fetch → assert
 * CARD      28-platform-and-operations/api-standard
 */
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const touched = { db: 0, look: 0 };
let seat = { identity: { identity_type: 'entity' }, api_key: null };

const stub = (rel, exports) => { const file = require.resolve(path.join(root, rel)); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
const dbStub = new Proxy({}, { get: (_t, name) => (name === '__esModule' || typeof name === 'symbol' ? undefined : (...args) => { touched.db++; throw new Error('the may read touched the database: ' + String(name) + '(' + args.length + ' args)'); }) });
stub('db/index.js', dbStub);
stub('middleware/auth.js', Object.assign((req, _res, next) => { Object.assign(req, seat); next(); }, { entityOf: () => 'shop-1' }));
const grants = require('../lib/books-grant');
const countedLook = () => { touched.look++; throw new Error('the may read wrote a grant look'); };
grants.look = countedLook;

const express = require('express');
const router = require('../routes/books-may');
let failed = 0, passed = 0;
const check = (ok, text) => { if (ok) passed++; else { failed++; console.log('  FAIL ' + text); } };

const owner = { identity: { identity_type: 'entity' }, api_key: null };
const person = (hat, level) => ({ identity: { identity_type: 'actor', parent_entity_id: 'shop-1', hat, access_level: level }, api_key: null });
const SEATS = { owner, accountant: person('manager', 'editor'), counter: person('act', 'editor'), viewer: person('view_only', 'viewer') };

const app = express();
app.use('/api/books', router);
const server = app.listen(0, async () => {
  const base = 'http://127.0.0.1:' + server.address().port + '/api/books/may';
  const ask = async (query, headers) => { const res = await fetch(base + query, { headers: headers || {} }); return { status: res.status, body: await res.json() }; };
  try {
    for (const [name, who] of Object.entries(SEATS)) {
      seat = who;
      for (const screen of ['assets', 'accruals', 'access', 'bas']) {
        const out = await ask('?screen=' + screen);
        check(out.status === 200 && out.body.may && Object.keys(out.body.may).length >= 3, name + ' ' + screen + ': 200 with a may map over HTTP (' + out.status + ')');
        check(Object.values(out.body.may || {}).every((a) => typeof a.ok === 'boolean' && typeof a.show === 'boolean' && (a.ok || a.why)), name + ' ' + screen + ': every answer is { ok, show } with a sentence when refused');
      }
    }
    seat = owner;
    const acting = await ask('?screen=assets', { 'x-books-for': 'client-1', 'x-books-role': 'adviser' });
    check(acting.status === 200 && acting.body.may['POST /assets'].ok === false && acting.body.may['GET /assets'].ok === true, 'an acting adviser (X-Books-For) is answered over HTTP: reads yes, writes greyed');
    const auditor = await ask('?screen=assets', { 'x-books-for': 'client-1' });
    check(auditor.status === 200 && auditor.body.may['POST /assets'].show === false, 'an acting auditor: writes not drawn');
    for (const bad of ['', '?screen=nope', '?keys=POST%20/nothing', '?screen=assets&extra=1', '?screen=assets&keys=GET%20/assets']) {
      const out = await ask(bad);
      check(out.status === 422 && out.body.code === 'INVALID_INPUT' && out.body.status === 422 && !!out.body.detail, 'refused with the problem shape (422 INVALID_INPUT) for "' + bad + '"');
    }
    seat = { api_key: 'till-key', identity: null };
    const keyed = await ask('?screen=assets');
    check(keyed.status === 403 && keyed.body.code === 'SIGN_IN_FOR_LEDGER', 'a key-bearer is refused 403 SIGN_IN_FOR_LEDGER');
    check(touched.db === 0, 'the database was touched ' + touched.db + ' times over all of those calls (0 required)');
    check(touched.look === 0, 'a grant look was written ' + touched.look + ' times over all of those calls (0 required)');
  } catch (error) {
    failed++;
    console.log('  FAIL threw: ' + error.message);
  } finally {
    server.close();
  }
  const mounts = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  check(mounts.indexOf("require('./routes/books-may')") > 0 && mounts.indexOf("require('./routes/books-may')") < mounts.indexOf("require('./routes/books')"), "server.js mounts routes/books-may BEFORE routes/books (the grant front of the books router never sees /may)");
  console.log(failed ? failed + ' failed, ' + passed + ' passed' : 'books-may-http: all ' + passed + ' passed');
  process.exitCode = failed ? 1 : 0;
});
