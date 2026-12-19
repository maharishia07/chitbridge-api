#!/usr/bin/env node
// @type: contract
// @guard
/**
 * tests/middleware-error-capture.test.cjs — the middleware layer answers every refusal through the one writer: 100% of exits captured (the owner, 6 Dec 2026).
 *
 * OWNS      the pin on tools/middleware-error-capture.cjs: the real middleware files measure 100%, and a fixture with one raw exit of each kind
 *           (res.status(500).json, sendStatus, writeHead, res.end(JSON.stringify), a computed status) measures as NOT captured, so the pin is not hollow.
 * CALLED BY scripts/guards.cjs · CI. No database, no network.
 * FLOW      measure() on the repo ──▶ 100%, no raw exit, no unregistered code, no stale allowlist entry ──▶ exitsOf() on a fixture ──▶ every raw kind seen
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tool = require('../tools/middleware-error-capture.cjs');

const result = tool.measure();
assert.strictEqual(result.raw.length, 0, 'every middleware exit goes through problem(): ' + JSON.stringify(result.raw));
assert.strictEqual(result.captured, result.total, 'captured ' + result.captured + ' of ' + result.total);
assert.ok(result.total >= 60, 'the scan reads the middleware files (' + result.total + ' exits)');
assert.deepStrictEqual(result.unregistered, [], 'every code literal in the middleware is a register row');
assert.deepStrictEqual(result.stale, [], 'no stale allowlist entry');
assert.strictEqual(result.emptyCatches, 0, 'no empty catch in the middleware files');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-capture-'));
fs.mkdirSync(path.join(dir, 'middleware'));
fs.writeFileSync(path.join(dir, 'middleware', 'x.js'), [
  'module.exports = (req, res, next) => {',
  "  if (a) return res.status(500).json({ error: 'x' });",
  '  if (b) return res.sendStatus(403);',
  '  if (c) { res.writeHead(401); return next(); }',
  "  if (d) return res.end(JSON.stringify({ error: 'x' }));",
  "  if (e) return res.status(code).send('x');",
  "  if (g) return problem(req, res, { status: 403, code: 'X' });",
  "  return res.status(200).json({ ok: true });",
  '};'
].join('\n'));
const exits = tool.exitsOf('middleware/x.js', dir);
assert.strictEqual(exits.filter((exit) => exit.kind === 'raw' && !exit.captured).length, 5, 'five raw exits are seen: ' + JSON.stringify(exits));
assert.strictEqual(exits.filter((exit) => exit.kind === 'problem').length, 1, 'the problem() call is captured');
fs.rmSync(dir, { recursive: true, force: true });
console.log('middleware-error-capture: ok · 8 checks (' + result.captured + '/' + result.total + ' exits captured)');
