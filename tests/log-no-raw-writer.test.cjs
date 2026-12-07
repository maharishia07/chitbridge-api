#!/usr/bin/env node
// @type: unit
// @guard
/**
 * log-no-raw-writer.test.cjs — SEC-206: a new logger path cannot bypass the one redactor.
 *
 * OWNER     cb-security
 * OWNS      (a) lib/logger.js writes only through lib/log-redact.js; (b) server.js installs the console wrap before any other module; (c) no NEW raw console/stdout/stderr writer in routes, lib, middleware, db — a ratchet on tests/log-no-raw-writer.baseline.json (counts per file; it may only shrink; use log.* from lib/logger.js).
 * CALLED BY scripts/guards.cjs · CI. Reads source only.
 * FLOW      read the source files ──▶ count raw writers per file ──▶ compare with the baseline ──▶ fail by name
 * CARD      28-platform-and-operations/logging-and-observability-db-watch
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const BASE = path.join(__dirname, 'log-no-raw-writer.baseline.json');
const RAW = /\bconsole\.(log|info|warn|error)\s*\(|\bprocess\.std(?:out|err)\.write\s*\(/g;
let fail = 0;
let checks = 0;
const ok = (cond, label) => { checks += 1; if (!cond) { fail += 1; console.error('FAIL ' + label); } };

/** raw writers per file under routes, lib, middleware, db (the redactor and the logger themselves are the one allowed place) */
function countsOf() {
  const counts = {};
  const walk = (here) => {
    if (!fs.existsSync(here)) return;
    for (const entry of fs.readdirSync(here, { withFileTypes: true })) {
      const full = path.join(here, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(js|cjs)$/.test(entry.name)) continue;
      const rel = path.relative(ROOT, full).split(path.sep).join('/');
      const n = (fs.readFileSync(full, 'utf8').match(RAW) || []).length;
      if (n && !/^lib\/(logger|log-redact)\.js$/.test(rel)) counts[rel] = n;
    }
  };
  for (const folder of ['routes', 'lib', 'middleware', 'db']) walk(path.join(ROOT, folder));
  return counts;
}

const logger = fs.readFileSync(path.join(ROOT, 'lib', 'logger.js'), 'utf8');
ok(/require\('\.\/log-redact'\)/.test(logger) && /redactor\.redact\(/.test(logger) && /redactor\.installConsole\(\)/.test(logger), 'lib/logger.js writes through lib/log-redact.js (redact + installConsole)');
ok(!/console\.(log|error)\(line\)/.test(logger), 'lib/logger.js does not write a line with a bare console call');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const wrapAt = server.indexOf("require('./lib/log-redact').installConsole()");
ok(wrapAt > 0 && wrapAt < server.indexOf("require('express')"), 'server.js installs the console wrap before express and every other module');

const now = countsOf();
const base = JSON.parse(fs.readFileSync(BASE, 'utf8'));
for (const file of Object.keys(now)) ok(now[file] <= (base[file] || 0), file + ' has ' + now[file] + ' raw console/stdio writes, baseline ' + (base[file] || 0) + ': use log.warn/error from lib/logger.js (the one redactor)');
for (const file of Object.keys(base)) ok((now[file] || 0) >= base[file], file + ' is on the baseline with ' + base[file] + ' but now has ' + (now[file] || 0) + ': lower the baseline row (ratchet)');
console.log(fail ? fail + ' FAILED' : 'log-no-raw-writer: ' + checks + ' checks pass · ' + Object.keys(now).length + ' files on the ratchet');
process.exitCode = fail ? 1 : 0;
