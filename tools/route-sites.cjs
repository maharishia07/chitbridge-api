'use strict';
/*
 * tools/route-sites.cjs — where every route of the real app sits and which codes its own body names: { key, file, line, codes }.
 * OWNER     cb-api
 * OWNS      the ONE in-memory route scan the error-code register reads (tools/error-codes.cjs routesOf). Before this file routesOf read docs/api-register.json from the checkout, which a
 *           feature PR must leave at its merge-base (tools/generated-guard.cjs), so on a feature branch raised_by was built from a stale file and lost or added routes (#1483, 29 Nov 2026).
 * CALLED BY tools/error-codes.cjs · tools/api-register.cjs (seeds the scan it has just built, so the check does not build the app twice)
 * FLOW      the real app, loaded once with a stubbed database (api-register.buildRegister, required lazily: api-register requires error-codes, so no load-time cycle)
 *           ──▶ sitesFromRegister ──▶ kept for the process. A root that is NOT this repo (the fake repos of tests/error-trace.test.cjs) has no app: its own docs/api-register.json is the fixture.
 * CARD      28-platform-and-operations/api-standard
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let kept = null;

/** the rows of a register → [{ key, file, line, codes }] (codes: those the register followed into helpers, a subset the call graph reaches too) */
const sitesFromRegister = (register) => ((register && register.routes) || []).map((route) => ({ key: route.key, file: route.file, line: route.line, codes: (route.errors && route.errors.codes) || [] }));

/** api-register.cjs hands over the register it has just built from the code, so a later check in the same process reads THAT, never a file */
function seed(register) {
  kept = sitesFromRegister(register);
}

/** sitesOf(root) → [{ key, file, line, codes }]: this repo = read from the code (in memory, once per process); any other root = its committed docs/api-register.json (a test fixture) */
function sitesOf(root) {
  const base = path.resolve(root || ROOT);
  if (base !== ROOT) {
    const file = path.join(base, 'docs', 'api-register.json');
    return fs.existsSync(file) ? sitesFromRegister(JSON.parse(fs.readFileSync(file, 'utf8'))) : [];
  }
  if (!kept) kept = sitesFromRegister(require('./api-register.cjs').buildRegister());
  return kept;
}

module.exports = { sitesOf, sitesFromRegister, seed };
