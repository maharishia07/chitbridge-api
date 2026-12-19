#!/usr/bin/env node
'use strict';
/*
 * tools/middleware-error-capture.cjs — error capture of everything that refuses BEFORE or AROUND a route, as a number (the owner, 6 Dec 2026: "now middleware").
 * OWNER     cb-api
 * RISK      security
 * OWNS      the one measure of the middleware layer: of every exit that sends a non-2xx (or hands a failure on) in the middleware files, how many go through the one
 *           writer lib/problem.js (problem · build · fromError · internalSpec) or to the one final handler (next(err)) — and whether the final handler, the unknown-route
 *           answer and the process-level handlers exist. A raw res.status(4xx|5xx).json / sendStatus / writeHead / res.end is NOT captured unless the ALLOWED table names it and says why.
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

const CARRIAGE_RETURN = String.fromCharCode(13);
const LINE_FEED = String.fromCharCode(10);
const PROBLEM_CALL = /\b(problem|fromError|build)\(\s*(req|res)/;
const REFUSED_CALL = /\b(refusedWith|refused|refuse|answerBusy|answerTimedOut|limitedHandler)\(/;
const DECLARATION = /^\s*(const|function|let)\b/;
const NEXT_ERR = /\bnext\(\s*(err|e|error|bodyError|failure)\s*\)|\.then\([^)]*,\s*next\s*\)|\(err\)\s*=>\s*\(err\s*\?\s*next\(err\)/;
const RAW_STATUS = /\bres\.status\(([^)]*)\)\s*\.(json|send|end)\(|\bres\.sendStatus\(|\bres\.writeHead\(\s*(\d+)|\bres\.end\(\s*JSON\.stringify/;
const EMPTY_CATCH = /catch\s*(?:\(\s*\w*\s*\))?\s*\{\s*\}/g;

/** the status written in a res.status(...) call: a number, or null when it is computed */
const statusOf = (text) => (/^\s*(\d{3})\s*$/.test(text) ? Number(text) : null);

/** a line without its comment tail; a line that starts a comment is skipped whole */
function codeOf(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return '';
  return line.replace(/\/\*.*?\*\//g, '').replace(/\s\/\/ .*$/, '');
}

/** the raw exit on a line, as { kind, captured, why, text } — or null when the line is a success, a redirect or no raw exit; `fileText` says whether the file builds its body with lib/problem.build */
function rawExitOf(file, line, fileText) {
  const found = RAW_STATUS.exec(line);
  if (!found) return null;
  const status = found[1] !== undefined ? statusOf(found[1]) : found[3] ? Number(found[3]) : null;
  if (status !== null && status < 400) return null; /* a success or a redirect is not a refusal */
  if (/res\.end\(\s*JSON\.stringify\(body\)/.test(line) && /build\(req/.test(fileText)) return { kind: 'build', captured: true }; /* limits.js: the 503 body is lib/problem.build */
  const allowed = ALLOWED.find((item) => item.file === file && line.includes(item.includes));
  return { kind: 'raw', captured: Boolean(allowed), why: allowed ? allowed.why : undefined, text: line.trim().slice(0, 100) };
}

/** the exit on a line that is not raw: through the one writer, a refusal helper, or handed to the final handler; else null */
function writerExitOf(line) {
  if (PROBLEM_CALL.test(line)) return { kind: 'problem', captured: true };
  const helper = REFUSED_CALL.test(line) && !DECLARATION.test(line) && !/=>\s*problem\(/.test(line) && /\breturn\b|\(req,\s*res/.test(line);
  if (helper) return { kind: 'refused', captured: true };
  return NEXT_ERR.test(line) ? { kind: 'next-err', captured: true } : null;
}

/** every exit in one file: [{ file, line, kind: problem|refused|next-err|build|raw, captured, why? }] */
function exitsOf(file, root) {
  const fileText = fs.readFileSync(path.join(root || ROOT, file), 'utf8');
  const exits = [];
  fileText.split(LINE_FEED).forEach((sourceLine, index) => {
    const line = codeOf(sourceLine.split(CARRIAGE_RETURN).join(''));
    if (!line) return;
    const exit = rawExitOf(file, line, fileText) || (RAW_STATUS.test(line) ? null : writerExitOf(line));
    if (exit) exits.push({ file, line: index + 1, ...exit });
  });
  return exits;
}

/** the structural facts the exits rest on: a check is { refusalClass, name, ok } and counts as one exit of its class */
function structure(root) {
  const base = root || ROOT;
  const server = fs.readFileSync(path.join(base, 'server.js'), 'utf8');
  const finalHandler = /app\.use\(\(err, req, res, next\)\s*=>\s*\{[\s\S]*fromError\(req, res, err/.test(server);
  const unknownRoute = /app\.use\(\(req, res\)\s*=>\s*\{[\s\S]{0,300}code: 'NOT_FOUND'/.test(server);
  const processFaults = /process-faults/.test(server) && fs.existsSync(path.join(base, 'lib', 'process-faults.js'));
  const refusalClass = 'the server: unknown route, final handler';
  const asyncRoutes = /lib\/async-routes'\)\.install\(\)/.test(server) && fs.existsSync(path.join(base, 'lib', 'async-routes.js'));
  return [
    { refusalClass, name: 'a rejected async handler reaches the final handler (lib/async-routes.js, installed by server.js), never a hung request', ok: asyncRoutes },
    { refusalClass, name: 'the final error handler answers an uncaught throw through fromError (500 INTERNAL, request id, the real error only in the log)', ok: finalHandler },
    { refusalClass, name: 'an unknown route answers 404 NOT_FOUND through problem()', ok: unknownRoute },
    { refusalClass, name: 'unhandledRejection and uncaughtException are logged with a code (lib/process-faults.js, installed by server.js)', ok: processFaults }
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

/** add a file's exits to its class's count; an exit that is not captured is kept for the list */
function tally(counts, exits, notCaptured) {
  exits.forEach((exit) => {
    counts.total++;
    if (exit.captured) counts.captured++;
    else notCaptured.push(exit);
  });
}

/** the measure: { byClass: { name: { captured, total } }, captured, total, raw[], unregistered[], stale[], emptyCatches } */
function measure(root) {
  const byClass = {};
  const notCaptured = [];
  let emptyCatches = 0;
  for (const [name, files] of Object.entries(CLASSES)) {
    byClass[name] = { captured: 0, total: 0 };
    for (const file of files) {
      emptyCatches += (fs.readFileSync(path.join(root || ROOT, file), 'utf8').match(EMPTY_CATCH) || []).length;
      tally(byClass[name], exitsOf(file, root), notCaptured);
    }
  }
  for (const check of structure(root)) {
    byClass[check.refusalClass].total++;
    if (check.ok) byClass[check.refusalClass].captured++;
    else notCaptured.push({ file: 'server.js', line: 0, kind: 'missing', text: check.name });
  }
  const captured = Object.values(byClass).reduce((sum, item) => sum + item.captured, 0);
  const total = Object.values(byClass).reduce((sum, item) => sum + item.total, 0);
  return { byClass, captured, total, raw: notCaptured, unregistered: unregisteredCodes(root), stale: staleAllowed(root), emptyCatches };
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

module.exports = { CLASSES, ALLOWED, exitsOf, structure, staleAllowed, measure, percent };
