#!/usr/bin/env node
// @guard
/**
 * page-size-clamp.test.cjs — API-STANDARD S47: a page size past the maximum is CLAMPED to it, never refused (decided 4 Dec 2026).
 *
 * OWNS      the guard that no route whose schema declares a page size (bounds.limit()) refuses ?limit= past 200, parametrised over every such route found on the loaded app,
 *           and the proof the guard bites: with the one clamp (bounds.clampedPageSize) undone, every one of those routes refuses again.
 * CALLED BY CI (tests/run-tests.js picks up *.test.cjs). No database: the real app's own schema checks behind a handler that answers the limit it was handed.
 * @guard
 * FLOW      loaded app → every route whose schema check names a page size → ?limit=201 / 500 / 99999 → 200 with limit 200 and the cap marker; a word and 0 stay refused
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const path = require('path');
const express = require('express');
const loader = require('../tools/load-app.cjs');
const bounds = require('../lib/bounds');
const { urlSchemaOf } = require('../middleware/validate');
const pageLimit = require('../lib/page-limit');

loader.stubDatabase(path.join(__dirname, '..'));
const loaded = loader.loadApp(path.join(__dirname, '..'));
const ROUTES = [];
loader.leavesOf(loaded, true).forEach((leaf) => {
  const found = leaf.fns.find((fn) => fn && fn.schemaOperation);
  const urlSchema = found && urlSchemaOf(found.schemaOperation);
  if (urlSchema && bounds.isPageSize(urlSchema.properties.limit)) ROUTES.push({ key: leaf.method + ' ' + leaf.path, method: leaf.method, check: found });
});
let failed = 0;
const check = (ok, what) => { if (!ok) failed += 1; console.log((ok ? 'ok     ' : 'FAILED ') + what); };

/** a value for each path argument the schema names: a uuid where it asks for one, a number where it asks for a whole number, else a plain word */
const fillerOf = (operation) => Object.fromEntries((operation.parameters || []).filter((item) => item.in === 'path').map((item) => [item.name, (item.schema && item.schema.pattern) ? '00000000-0000-4000-8000-000000000001' : (item.schema && item.schema.type === 'integer' ? '1' : 'x1')]));
const refused = (answer) => answer.status >= 400 && answer.status < 500;

/** the route's own schema check behind a handler that answers what it was handed */
async function ask(route, query) {
  const app = express();
  app.use(express.json());
  const filled = (req, res, next) => { req.params = fillerOf(route.check.schemaOperation); next(); };
  app[route.method.toLowerCase()]('/probe', filled, route.check, (req, res) => res.json({ limit: req.query.limit, capped: req.query[bounds.CLAMPED] === true, pager: pageLimit.pageArgs(req.query, 50, 200) }));
  const server = require('http').createServer(app).listen(0);
  try {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/probe?' + query, { method: route.method });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } finally { server.close(); }
}

async function main() {
  check(ROUTES.length >= 10, 'the loaded app names at least 10 routes with a page size (found ' + ROUTES.length + ')');
  for (const route of ROUTES) {
    for (const asked of ['201', '500', '99999']) {
      const answer = await ask(route, 'limit=' + asked);
      check(answer.status === 200 && answer.body.limit === '200' && answer.body.capped === true && answer.body.pager.limit === 200 && answer.body.pager.capped === true, route.key + ' ?limit=' + asked + ' is clamped to 200 and says capped (got ' + answer.status + ')');
    }
    check((await ask(route, 'limit=200')).body.capped === false, route.key + ' ?limit=200 is not called capped');
    check(refused(await ask(route, 'limit=abc')), route.key + ' a word is still refused');
    check(refused(await ask(route, 'limit=0')), route.key + ' 0 is still refused');
  }
  /* the guard bites: undo the one clamp and every route refuses 201 again */
  const real = bounds.clampedPageSize;
  bounds.clampedPageSize = () => null;
  try {
    for (const route of ROUTES) check(refused(await ask(route, 'limit=201')), 'with the clamp undone ' + route.key + ' refuses 201 (so the checks above would fail)');
  } finally { bounds.clampedPageSize = real; }
  console.log('\n' + (failed ? 'FAILURES above - ' + failed + ' failed' : 'all checks passed') + ' over ' + ROUTES.length + ' routes');
  process.exitCode = failed ? 1 : 0;
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
