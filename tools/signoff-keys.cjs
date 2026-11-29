#!/usr/bin/env node
'use strict';
// CALLED BY tools/api-register.cjs (readSignoffs) and tests/api-signoffs-no-duplicate-keys.test.cjs
// CARD  28-platform-and-operations/api-standard
/**
 * tools/signoff-keys.cjs - a JSON hand file may not carry the same key twice in one object.
 * OWNER     cb-api
 * OWNS      duplicateKeys(text): every key that appears more than once in the same object, at any depth (JSON.parse keeps the LAST row silently, so after a batch
 *           merge left two rows for one route the first sign-off was lost and a signed route read partial: found on #1509, 29 Nov 2026);
 *           refuseDuplicates(file): throws in words naming each repeated key, for the register tool to call before it reads docs/api-signoffs.json.
 * FLOW      text ──▶ scan strings and braces ──▶ one key set per open object ──▶ the repeated keys, in file order
 */
const fs = require('fs');

/** the string that opens at `start` (the index of its opening quote): its raw text and the index of its closing quote */
function stringAt(text, start) {
  let end = start + 1, raw = '';
  while (end < text.length && text[end] !== '"') {
    if (text[end] === '\\') { raw += text[end]; end++; }
    raw += text[end];
    end++;
  }
  return { raw, end };
}

/** true when the next non-space character at or after `from` is a colon (the string before it is a key, not a value) */
function colonFollows(text, from) {
  let at = from;
  while (at < text.length && /\s/.test(text[at])) at++;
  return text[at] === ':';
}

/** remember a key in the innermost open object; a second sighting is pushed to `found` with the line it repeats on */
function noteKey(openObjects, key, line, found) {
  const keys = openObjects[openObjects.length - 1];
  if (keys.has(key)) found.push({ key, line });
  keys.add(key);
}

/** [{ key, line }] for every key seen a second time inside the same object (line = the 1-based line of the repeat) */
function duplicateKeys(text) {
  const source = String(text), openObjects = [], found = [];
  let line = 1;
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (char === '\n') line++;
    else if (char === '{') openObjects.push(new Set());
    else if (char === '}') openObjects.pop();
    else if (char === '"') {
      const string = stringAt(source, at);
      if (openObjects.length && colonFollows(source, string.end + 1)) noteKey(openObjects, string.raw, line, found);
      at = string.end;
    }
  }
  return found;
}

/** throws when the file at `file` repeats a key; a missing file is left to the caller */
function refuseDuplicates(file) {
  if (!fs.existsSync(file)) return;
  const repeated = duplicateKeys(fs.readFileSync(file, 'utf8'));
  if (repeated.length) throw new Error(file + ': the same key twice in one object (JSON.parse would keep only the last): ' + repeated.map((one) => '"' + one.key + '" (line ' + one.line + ')').join(', ') + ' - keep one row per key');
}

module.exports = { duplicateKeys, refuseDuplicates };
