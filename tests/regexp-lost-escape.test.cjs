#!/usr/bin/env node
// @guard
// @type: guard
/**
 * regexp-lost-escape.test.cjs — a pattern built from a quoted string keeps its escapes (24 Dec 2026).
 *
 * OWNS      a quoted '\b' is a BACKSPACE, not a word edge, and a quoted '\s' is the letter s: such a pattern matches nothing, so a check built on it can never fail.
 *           BREAK CASES, both on develop until 24 Dec: one-reader-tables (a write in a waived file) and scalecode (a scale brand in the engine).
 *           Write the escape twice ('\\b'), or use a /pattern/ or String.raw. LIMIT: it reads one line at a time, so a string made on an earlier line is not seen.
 * CALLED BY scripts/guards.cjs · CI. Reads files only.
 * FLOW      planted lines → the finder must see each fault and leave good lines alone → every own js/cjs file → no fault left
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const fs = require('fs');
const path = require('path');

const API = path.join(__dirname, '..');
const FOLDERS = ['lib', 'routes', 'middleware', 'db', 'src', 'scripts', 'tools', 'tests'];
const CALL = 'RegExp(';
const LOST = /^\\[bBsSdDwW.]/;

/** where a quoted text or a /pattern/ that opens at `start` ends (the end of the line when it does not), and whether it holds a lone escape */
function quotedFrom(line, start) {
  let lost = false;
  for (let at = start + 1; at < line.length; at++) {
    if (line[at] === '\\') {
      lost = lost || LOST.test(line.slice(at, at + 2));
      at++;
    } else if (line[at] === line[start]) return { end: at, lost };
  }
  return { end: line.length, lost };
}
/** does the call whose bracket opens at `open` hold a quoted text with a lone escape? A /pattern/ and a String.raw keep theirs */
function callLoses(line, open) {
  let depth = 0;
  for (let at = open; at < line.length; at++) {
    const mark = line[at];
    if (mark === '(') depth++;
    else if (mark === ')' && --depth === 0) return false;
    else if ('\'"`'.includes(mark) || (mark === '/' && /[(,=]\s*$/.test(line.slice(0, at)))) {
      const quoted = quotedFrom(line, at);
      if (quoted.lost && mark !== '/' && !/String\.raw$/.test(line.slice(0, at))) return true;
      at = quoted.end;
    }
  }
  return false;
}
/** does this line build a pattern from a text that lost an escape? */
function losesEscape(line) {
  for (let at = line.indexOf(CALL); at >= 0; at = line.indexOf(CALL, at + 1)) if (callLoses(line, at + CALL.length - 1)) return true;
  return false;
}
/** every own script under a folder */
function scriptsUnder(folder) {
  const here = path.join(API, folder);
  if (!fs.existsSync(here)) return [];
  return fs.readdirSync(here, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : scriptsUnder(folder + '/' + entry.name);
    return /\.(js|cjs|mjs)$/.test(entry.name) ? [folder + '/' + entry.name] : [];
  });
}

let passed = 0;
let failed = 0;
const check = (name, holds, found) => {
  if (holds) passed++;
  else failed++;
  console.log((holds ? '  ok   ' : '  FAIL ') + name + (holds ? '' : '\n       ' + found));
};

/* the planted lines get the call's name in two parts, so this file does not find itself */
const call = (inside) => 'const found = new Reg' + 'Exp(' + inside + ').test(text);';
const raw = String.raw;
const FAULTS = [raw`'\b' + word + '\b', 'i'`, raw`'(INSERT\s+INTO|UPDATE)\s+' + table`, raw`"^\d+$"`, raw`'^' + rate + '(\.0+)?$'`, '`' + raw`\w+x` + '`'];
const GOOD = [raw`'\\b' + word + '\\b', 'i'`, raw`/\bword\b/, 'g'`, 'String.raw`' + raw`\bword\b` + '`', raw`text.replace(/\s+/g, ' ')`, raw`'a\nb'`, raw`"it's " + word`];
FAULTS.forEach((inside) => check('seen: ' + inside, losesEscape(call(inside)), 'the finder missed it'));
GOOD.forEach((inside) => check('left alone: ' + inside, !losesEscape(call(inside)), 'the finder called it a fault'));
check('a text after the call is not part of it', !losesEscape(call("'word'") + raw` const other = 'a\b';`), 'the finder read past the call');

const files = FOLDERS.flatMap(scriptsUnder);
check('the folders were read', files.length > 1000, files.length + ' files');
const faults = files.flatMap((file) => {
  const text = fs.readFileSync(path.join(API, file), 'utf8');
  return text.includes(CALL) ? text.split('\n').flatMap((line, index) => (losesEscape(line) ? [file + ':' + (index + 1)] : [])) : [];
});
check('no pattern in the api lost an escape', faults.length === 0, faults.join('\n       '));

console.log('\n  ' + (passed + failed) + ' checks, ' + failed + ' failed');
process.exitCode = failed ? 1 : 0;
