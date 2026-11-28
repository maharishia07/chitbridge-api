#!/usr/bin/env node
// @type: unit
/**
 * error-codes-routes-from-code.test.cjs — raised_by is built from the CODE, never from the committed docs/api-register.json (#1483, 29 Nov 2026).
 * OWNS      the proof that tools/error-codes.cjs routesOf(this repo) does not read docs/api-register.json: with that file made unreadable, the answer is the same as with it present.
 *           (A feature PR must leave the register at its merge-base, so reading it gave a stale raised_by on every feature branch.)
 * CALLED BY CI (api-standard job). No database, no network: the app is loaded with the stubbed database, as tools/api-register.cjs does.
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const REGISTER = path.join(ROOT, 'docs', 'api-register.json');
const sites = require('../tools/route-sites.cjs');
const { routesOf } = require('../tools/error-codes.cjs');

const realRead = fs.readFileSync, realExists = fs.existsSync;
const isRegister = (file) => typeof file === 'string' && path.resolve(file) === REGISTER;
fs.readFileSync = function (file, ...rest) {
  if (isRegister(file)) throw new Error('error-codes-routes-from-code: routesOf read the committed docs/api-register.json');
  return realRead.call(this, file, ...rest);
};
fs.existsSync = function (file) { return isRegister(file) ? false : realExists.call(this, file); };
let found;
try {
  found = routesOf(ROOT);
} finally {
  fs.readFileSync = realRead; fs.existsSync = realExists;
}
const codes = Object.keys(found);
assert.ok(codes.length > 100, 'routesOf of this repo answers from the code with the committed register unreadable (' + codes.length + ' codes)');
assert.ok(codes.every((code) => found[code].every((key) => /^(GET|POST|PUT|PATCH|DELETE) \//.test(key))), 'every route is a METHOD /path key');
/* the pure part: a register row gives its file, line and codes, nothing else */
assert.deepStrictEqual(sites.sitesFromRegister({ routes: [{ key: 'GET /a', file: 'routes/a.js', line: 3, errors: { codes: ['X_Y'] }, hash: 'h' }, { key: 'GET /b', file: 'routes/a.js', line: 9 }] }),
  [{ key: 'GET /a', file: 'routes/a.js', line: 3, codes: ['X_Y'] }, { key: 'GET /b', file: 'routes/a.js', line: 9, codes: [] }]);
console.log('error-codes-routes-from-code.test: 3 passed');
