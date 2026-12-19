#!/usr/bin/env node
'use strict';
/*
 * tools/circle-error-capture.cjs — error capture of the auditor circle's routes, as a number (the owner, 6 Dec 2026: "100 percent error capture for the circle").
 * OWNER     cb-api
 * OWNS      the one measure: of the circle routes, how many answer every refusal through problem() (error_shape), under a registered code
 *           (codes_registered), with a known code set (the register's own codes, or the codes the static trace tools/error-trace.cjs reaches through the mapper
 *           the catch hands off to: crmFault, refusalOf — a code is known only if it is literal in a function or table the route reaches, never guessed) — and how many empty catches sit in their files.
 * CALLED BY tests/circle-error-capture.test.cjs (pins it) · `node tools/circle-error-capture.cjs [--list]` by hand
 * FLOW      docs/api-register.json (derived, one row per route) ──▶ the rows whose path CIRCLE_ROUTE names (tools/error-codes.cjs, the one definition)
 *           ──▶ per column: routes met / routes ──▶ the unknown-code routes listed ──▶ empty catches counted in the files those routes live in
 * CARD      28-platform-and-operations/api-standard
 */
const fs = require('fs');
const path = require('path');
const { CIRCLE_ROUTE, routesOf } = require('./error-codes.cjs');

const ROOT = path.resolve(__dirname, '..');
/** the circle routes CIRCLE_ROUTE does not name: the tax ledger and GSTR, the firm practice list (Athi list of 6 Dec) */
const CIRCLE_EXTRA = /\/(tax\/(gstr|ledger)|books-grants\/practice)(\/|:|$)/i;
const EMPTY_CATCH = /catch\s*(?:\(\s*\w*\s*\))?\s*\{\s*\}/g;

/** the circle's routes, read from the derived register (never typed here) */
function circleRoutes(root) {
  const register = JSON.parse(fs.readFileSync(path.join(root || ROOT, 'docs', 'api-register.json'), 'utf8'));
  return register.routes.filter((route) => CIRCLE_ROUTE.test(route.path) || CIRCLE_EXTRA.test(route.path));
}

/** the measure: { routes, shape, registered, known, unknown[], files, emptyCatches } — each count out of `routes` */
function measure(root) {
  const routes = circleRoutes(root);
  const traced = new Set();
  Object.values(routesOf(root)).forEach((keys) => keys.forEach((key) => traced.add(key)));
  const unknown = routes.filter((route) => !route.errors.codes.length && !traced.has(route.key)).map((route) => route.key);
  const files = [...new Set(routes.map((route) => route.file))];
  let emptyCatches = 0;
  for (const file of files) emptyCatches += (fs.readFileSync(path.join(root || ROOT, file), 'utf8').match(EMPTY_CATCH) || []).length;
  return {
    routes: routes.length,
    shape: routes.filter((route) => route.columns.error_shape).length,
    registered: routes.filter((route) => route.columns.codes_registered).length,
    known: routes.length - unknown.length,
    unknown,
    files: files.length,
    emptyCatches
  };
}

const percent = (part, whole) => (whole ? Math.round((1000 * part) / whole) / 10 : 100);

if (require.main === module) {
  const capture = measure();
  console.log(`circle routes ${capture.routes} · one problem() shape ${capture.shape} (${percent(capture.shape, capture.routes)}%) · registered codes ${capture.registered} (${percent(capture.registered, capture.routes)}%) · known code set ${capture.known} (${percent(capture.known, capture.routes)}%) · empty catches ${capture.emptyCatches} in ${capture.files} files`);
  if (process.argv.includes('--list')) capture.unknown.forEach((key) => console.log('  unknown code set: ' + key));
}

module.exports = { circleRoutes, measure, percent };
