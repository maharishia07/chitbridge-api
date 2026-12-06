#!/usr/bin/env node
'use strict';
/*
 * tools/middleware-error-capture.cjs — error capture of everything that refuses BEFORE or AROUND a route, as a number (Athi, 6 Dec 2026: "now middleware").
 * OWNER     cb-api
 * OWNS      the one measure of the middleware layer: of every exit that sends a non-2xx (or hands a failure on) in the middleware files, how many go through the one
 *           writer lib/problem.js (problem · build · fromError · internalSpec) or to the one final handler (next(err)) — and whether the final handler and the
 *           process-level handlers exist. A raw res.status(4xx|5xx).json / sendStatus / writeHead / res.end is NOT captured unless the ALLOWED table names it and says why.
 * CALLED BY tests/middleware-error-capture.test.cjs (pins 100%) · `node tools/middleware-error-capture.cjs [--list]` by hand
 * FLOW      CLASSES (a class of refusal → the files that make it) ──▶ each file read line by line (comments skipped) ──▶ every exit classed captured / raw
 *           ──▶ the structural checks (final handler, 404, process handlers) ──▶ N/M per class and in all
 *           Sibling of tools/circle-error-capture.cjs (the route layer). Two files, two layers, one idea: a refusal is a problem() with a registered code.
 * CARD      28-platform-and-operations/api-standard
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

/** a class of refusal → the files that make it (the middleware layer; routes are measured by circle-error-capture) */
const CLASSES = {
  'sign-in and session (401)': ['middleware/auth.js', 'middleware/auth-first.js', 'middleware/auth-preview.js', 'middleware/customer-auth.js'],
  'role, access and shop context (403)': ['middleware/hat-gate.js', 'middleware/books-grant.js', 'lib/job-read-guard.js', 'lib/id-guard.js'],
  'body and input (400, 413, 422)': ['middleware/validate.js', 'lib/input-hygiene.js'],
  'rate limit and load (429, 503)': ['lib/rate-limit.js', 'lib/limits.js', 'lib/own-limiters.js'],
  'cors and preflight (403)': ['routes/preflight.js'],
  'replay and caching (409, 422)': ['middleware/idempotency.js', 'middleware/no-store-signed-in.js'],
  'the server: unknown route, final handler': ['server.js']
};

/** a raw exit that is allowed, with the reason: replaying an answer that was already stored (it was a problem or a success when it was made) */
const ALLOWED = [{ file: 'middleware/idempotency.js', includes: 'held.response', why: 'replays the answer stored under the key; that answer was written by problem() or by the route' }];

/** the status written in a res.status(...) call: a number, or null when it is computed */
const statusOf = (text) => (/^\s*(\d{3})\s*$/.test(text) ? Number(text) : null);

/** a line without its comment tail and string-only comment lines (a line that starts a comment is skipped whole) */
function codeOf(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return '';
  return line.replace(/\/\*.*?\*\//g, '').replace(/\s\/\/ .*$/, '');
}

const PROBLEM_CALL = /\b(problem|fromError|build)\(\s*(req|res)/;
const REFUSED_CALL = /\b(refusedWith|refused|refuse|answerBusy|answerTimedOut|limitedHandler)\(/;
const NEXT_ERR = /\bnext\(\s*(err|e|error|bodyError|failure)\s*\)|\.then\([^)]*,\s*next\s*\)|\(err\)\s*=>\s*\(err\s*\?\s*next\(err\)/;
const RAW_STATUS = /\bres\.status\(([^)]*)\)\s*\.(json|send|end)\(|\bres\.sendStatus\(|\bres\.writeHead\(\s*(\d+)|\bres\.end\(\s*JSON\.stringify/;

/** every exit in one file: [{ file, line, kind: problem|refused|next-err|raw, captured, why? }] */
function exitsOf(file, root) {
  const text = fs.readFileSync(path.join(root || ROOT, file), 'utf8');
  const exits = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = codeOf(raw);
    if (!line) return;
    const place = { file, line: index + 1 };
    const rawMatch = RAW_STATUS.exec(line);
    if (rawMatch) {
      const status = rawMatch[1] !== undefined ? statusOf(rawMatch[1]) : rawMatch[3] ? Number(rawMatch[3]) : null;
      if (status !== null && status < 400) return; /* a success or a redirect is not a refusal */
      if (/res\.end\(\s*JSON\.stringify\(body\)/.test(line) && /build\(req/.test(text)) { exits.push({ ...place, kind: 'build', captured: true }); return; } /* limits.js: the 503 body is lib/problem.build */
      const allowed = ALLOWED.find((item) => item.file === file && line.includes(item.includes));
      exits.push({ ...place, kind: 'raw', captured: Boolean(allowed), why: allowed ? allowed.why : undefined, text: line.trim().slice(0, 100) });
      return;
    }
    if (PROBLEM_CALL.test(line)) exits.push({ ...place, kind: 'problem', captured: true });
    else if (REFUSED_CALL.test(line) && !/^\s*(const|function|let)\b/.test(line) && !/=>\s*problem\(/.test(line) && /\breturn\b|\(req,\s*res/.test(line)) exits.push({ ...place, kind: 'refused', captured: true });
    else if (NEXT_ERR.test(line)) exits.push({ ...place, kind: 'next-err', captured: true });
  });
  return exits;
}

/** the structural facts the exits rest on: a check is { name, ok } and counts as one exit of its class */
function structure(root) {
  const read = (file) => fs.readFileSync(path.join(root || ROOT, file), 'utf8');
  const server = read('server.js');
  const finalHandler = /app\.use\(\(err, req, res, next\)\s*=>\s*\{[\s\S]*fromError\(req, res, err/.test(server);
  const unknownRoute = /app\.use\(\(req, res\)\s*=>\s*\{[\s\S]{0,300}code: 'NOT_FOUND'/.test(server);
  const processFaults = /process-faults/.test(server) && fs.existsSync(path.join(root || ROOT, 'lib', 'process-faults.js'));
  return [
    { cls: 'the server: unknown route, final handler', name: 'the final error handler answers an uncaught throw through fromError (500 INTERNAL, request id, the real error only in the log)', ok: finalHandler },
    { cls: 'the server: unknown route, final handler', name: 'an unknown route answers 404 NOT_FOUND through problem()', ok: unknownRoute },
    { cls: 'the server: unknown route, final handler', name: 'unhandledRejection and uncaughtException are logged with a code (lib/process-faults.js, installed by server.js)', ok: processFaults }
  ];
}

/** every code literal in the middleware files is a row of the register (docs/error-codes.json) */
function unregisteredCodes(root) {
  const register = JSON.parse(fs.readFileSync(path.join(root || ROOT, 'docs', 'error-codes.json'), 'utf8'));
  const known = new Set((Array.isArray(register) ? register : register.codes || []).map((row) => row.code));
  const missing = new Set();
  Object.values(CLASSES).flat().forEach((file) => {
    const text = fs.readFileSync(path.join(root || ROOT, file), 'utf8');
    for (const hit of text.matchAll(/code:\s*'([A-Z][A-Z0-9_]+)'/g)) if (!known.has(hit[1])) missing.add(hit[1] + ' (' + file + ')');
  });
  return [...missing];
}

/** an ALLOWED entry that no line matches any more is stale: it would excuse nothing and hide a rename, so the test fails on it */
function staleAllowed(root) {
  return ALLOWED.filter((item) => !exitsOf(item.file, root).some((exit) => exit.kind === 'raw' && exit.captured && exit.why === item.why)).map((item) => item.file + ' · ' + item.includes);
}

const EMPTY_CATCH = /catch\s*(?:\(\s*\w*\s*\))?\s*\{\s*\}/g;

/** the measure: { byClass: { name: { captured, total } }, captured, total, raw[], unregistered[], emptyCatches } */
function measure(root) {
  const byClass = {};
  const raw = [];
  let emptyCatches = 0;
  for (const [name, files] of Object.entries(CLASSES)) {
    byClass[name] = { captured: 0, total: 0 };
    for (const file of files) {
      emptyCatches += (fs.readFileSync(path.join(root || ROOT, file), 'utf8').match(EMPTY_CATCH) || []).length;
      for (const exit of exitsOf(file, root)) {
        byClass[name].total++;
        if (exit.captured) byClass[name].captured++;
        else raw.push(exit);
      }
    }
  }
  for (const check of structure(root)) {
    byClass[check.cls].total++;
    if (check.ok) byClass[check.cls].captured++;
    else raw.push({ file: 'server.js', line: 0, kind: 'missing', text: check.name });
  }
  const captured = Object.values(byClass).reduce((sum, item) => sum + item.captured, 0);
  const total = Object.values(byClass).reduce((sum, item) => sum + item.total, 0);
  return { byClass, captured, total, raw, unregistered: unregisteredCodes(root), stale: staleAllowed(root), emptyCatches };
}

const percent = (part, whole) => (whole ? Math.round((1000 * part) / whole) / 10 : 100);

if (require.main === module) {
  const result = measure();
  console.log(`middleware exits ${result.captured}/${result.total} (${percent(result.captured, result.total)}%) · raw or missing ${result.raw.length} · unregistered codes ${result.unregistered.length} · empty catches ${result.emptyCatches}`);
  if (process.argv.includes('--list')) {
    Object.entries(result.byClass).forEach(([name, item]) => console.log(`  ${name}: ${item.captured}/${item.total} (${percent(item.captured, item.total)}%)`));
    result.raw.forEach((exit) => console.log(`  NOT CAPTURED ${exit.file}:${exit.line} ${exit.text || ''}`));
    result.unregistered.forEach((code) => console.log('  UNREGISTERED ' + code));
  }
}

module.exports = { staleAllowed, CLASSES, ALLOWED, exitsOf, structure, measure, percent };
