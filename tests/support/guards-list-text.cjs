'use strict';
/**
 * OWNS      the text of the offline guard list for the tests that check enrolment by reading source: the entries of scripts/guards-list-1..4.cjs joined under one `const GUARDS = [ ... ];`.
 * CALLED BY every-test-is-enrolled, junit-board, filesize-ratchet, readability-guard, junk-fuzz, sec-75-entity-schemas.
 * FLOW      the four part files ──▶ their entries only ──▶ + the marked tests ──▶ one array text; a missing part throws (readFileSync), never an empty list
 * CARD      qa/offline-guards
 */
const fs = require('fs');
const path = require('path');
const PARTS = ['guards-list-1.cjs', 'guards-list-2.cjs', 'guards-list-3.cjs', 'guards-list-4.cjs'];
/** @returns {string} a comment line, 'const GUARDS = [' + every entry line of the three parts + '\n];' */
function guardsListText() {
  const bodies = PARTS.map((part) => {
    const text = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', part), 'utf8');
    const from = text.indexOf('const GUARDS_PART = [') + 'const GUARDS_PART = ['.length;
    return text.slice(from, text.indexOf('\n];', from));
  });
  const { GUARDS, LISTED } = require('../../scripts/guards-list.cjs');
  /* the marked tests (// @guard, scripts/guards-discover.cjs) count as listed: one line each, after the frozen parts */
  const marked = GUARDS.slice(LISTED.length).map((name) => "\n  '" + name + "',").join('');
  return '/* the offline guard list, parts 1..4 joined, then the marked tests */\nconst GUARDS = [' + bodies.join('') + marked + '\n];\n';
}
module.exports = { guardsListText };
