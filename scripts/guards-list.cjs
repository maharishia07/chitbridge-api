/**
 * guards-list.cjs — THE OFFLINE GUARD LIST, joined (moved out of scripts/guards.cjs, 22 Nov 2026, filesize ratchet).
 *
 * OWNER     cb-qa
 * OWNS      GUARDS: the declared offline test files (no DB, no network, no server), in run order; the entries live in guards-list-1..4.cjs (each under 500 lines).
 * CALLED BY scripts/guards.cjs (the one entry that reads GUARDS).
 * FLOW      guards-list-1..4.cjs (frozen) ──▶ concatenated in order ──▶ + marked tests (guards-discover.cjs) ──▶ GUARDS ──▶ filtered by existence in scripts/guards.cjs
 * CARD      qa/offline-guards
 */
'use strict';
const path = require('path');
const { discoverGuards } = require('./guards-discover.cjs');
/** the four frozen parts, in order (never add to them: put `// @guard` in the new test's header, scripts/guards-discover.cjs) */
const LISTED = [].concat(require('./guards-list-1.cjs').GUARDS_PART, require('./guards-list-2.cjs').GUARDS_PART, require('./guards-list-3.cjs').GUARDS_PART, require('./guards-list-4.cjs').GUARDS_PART);
/** then every marked test file not listed, sorted */
const GUARDS = LISTED.concat(discoverGuards(path.join(__dirname, '..', 'tests'), LISTED));
module.exports = { GUARDS, LISTED };
