'use strict';
/**
 * OWNS      boardCoverage(files, boardKeys): which offline guards the test board (data/test-cases.json) does not list yet, and whether that is only lag or a broken key scheme.
 * CALLED BY tests/junit-board.test.js · tests/board-coverage.test.cjs
 * FLOW      guard file names (the ONE joined list) ──▶ keyed `chitbridge-api/tests/<file>` ──▶ not in the board ──▶ named back; fails only when half or more are missing (the key scheme is wrong)
 * CARD      qa/offline-guards
 */
const KEY = (file) => 'chitbridge-api/tests/' + file;
/** a fraction of 1/2: a new test not yet on the board is lag the board rebuild fixes (recorded as not_on_board); half missing means the keys no longer match */
const MAX_OFF_SHARE = 0.5;

/** @param {string[]} files guard names @param {Set<string>} boardKeys case keys @returns {{off: string[], ok: boolean, message: string}} */
function boardCoverage(files, boardKeys) {
  const off = files.filter((f) => !boardKeys.has(KEY(f)));
  const ok = files.length > 0 && off.length < files.length * MAX_OFF_SHARE;
  const message = off.length + ' of ' + files.length + ' guards are not board cases (key scheme chitbridge-api/tests/<file>); first: ' + off.slice(0, 5).join(', ');
  return { off, ok, message };
}
module.exports = { KEY, MAX_OFF_SHARE, boardCoverage };
