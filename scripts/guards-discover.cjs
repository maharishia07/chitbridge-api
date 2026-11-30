/**
 * guards-discover.cjs — A NEW OFFLINE TEST ENROLS ITSELF: one marker line in its own header, no edit to any shared list (30 Nov 2026).
 * Why: every PR appended its tests to ONE list file (guards-list-4.cjs); each merge conflicted the next PR and each rebase cost a CI round (#1555 rebased 3 times).
 * The convention: a line `// @guard` in the first 3000 characters of tests/<name>.test.(js|cjs) says "run this in the offline guard set".
 * The four guards-list-N.cjs parts are FROZEN (tests/enrol-discovery.test.cjs holds their size): they keep running exactly as before, in order; discovered names follow, sorted.
 *
 * OWNER     cb-qa
 * OWNS      GUARD_MARKER and discoverGuards(testsDir, listed): the names of marked test files not already in the frozen list.
 * CALLED BY scripts/guards-list.cjs (the joined list) · tests/support/guards-list-text.cjs (the text the enrolment tests read) · tests/enrol-discovery.test.cjs
 * FLOW      tests/ listing ──▶ head of each *.test.(js|cjs) ──▶ marker found ──▶ minus the names already listed ──▶ sorted
 * CARD      qa/offline-guards
 */
'use strict';
const fs = require('fs');
const path = require('path');

/** a line that is only the marker, as a line comment (`// @guard`) */
const GUARD_MARKER = /^\s*\/\/\s*@guard\s*$/m;
const HEAD_BYTES = 3000;

/** @returns {boolean} does this file's head carry the marker */
function hasMarker(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    return GUARD_MARKER.test(buf.toString('utf8', 0, n));
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {string} testsDir @param {string[]} listed names already in the frozen list @returns {string[]} marked test files not listed, sorted */
function discoverGuards(testsDir, listed) {
  const have = new Set(listed || []);
  return fs
    .readdirSync(testsDir)
    .filter((name) => /\.test\.(js|cjs)$/.test(name) && !have.has(name))
    .filter((name) => hasMarker(path.join(testsDir, name)))
    .sort();
}
module.exports = { GUARD_MARKER, HEAD_BYTES, hasMarker, discoverGuards };
