'use strict';
// @guard
/**
 * board-coverage.test.cjs — a test enrolled by `// @guard` and not yet on the test board must not fail the board guard; a wholesale key mismatch must, in words.
 * OWNS      the fixture proof of tests/support/board-coverage.cjs and that junit-board reads the ONE joined list (scripts/guards-list.cjs).
 * CALLED BY scripts/guards-discover.cjs (this file carries the marker)
 * FLOW      fixture list + fixture board ──▶ boardCoverage ──▶ ok / message
 * CARD      qa/offline-guards
 */
const fs = require('fs');
const path = require('path');
const { boardCoverage, KEY } = require('./support/board-coverage.cjs');
const { GUARDS, LISTED } = require('../scripts/guards-list.cjs');
let fail = 0;
const check = (name, ok, extra) => { if (!ok) fail++; console.log((ok ? '  ok   ' : '  FAIL ') + name + (ok ? '' : ' ' + (extra || ''))); };

const files = [];
for (let i = 0; i < 20; i++) files.push('listed-' + i + '.test.cjs');
const board = new Set(files.map(KEY));
check('every guard on the board passes', boardCoverage(files, board).ok);
const withMarked = files.concat(['marked-new.test.cjs']);
const r1 = boardCoverage(withMarked, board);
check('a marked test not yet on the board passes and is named back', r1.ok && r1.off.length === 1 && r1.off[0] === 'marked-new.test.cjs');
const many = withMarked.concat(['a.test.cjs', 'b.test.cjs', 'c.test.cjs']);
check('several new tests still pass while most guards are on the board', boardCoverage(many, board).ok);
const wrong = boardCoverage(files, new Set(files.map((f) => 'other/' + f)));
check('a key scheme that matches nothing fails with the count and a name', !wrong.ok && /20 of 20 guards are not board cases/.test(wrong.message) && /listed-0\.test\.cjs/.test(wrong.message), wrong.message);
check('an empty list fails', !boardCoverage([], board).ok);
const jb = fs.readFileSync(path.join(__dirname, 'junit-board.test.js'), 'utf8');
check('junit-board reads the joined list and the shared coverage rule', /guards-list-text\.cjs/.test(jb) && /board-coverage\.cjs/.test(jb));
check('the joined list carries the marked tests after the frozen parts', GUARDS.length >= LISTED.length && GUARDS.indexOf('board-coverage.test.cjs') >= LISTED.length);
console.log(fail ? '\n' + fail + ' FAILED' : '\nall ok');
process.exitCode = fail ? 1 : 0;
