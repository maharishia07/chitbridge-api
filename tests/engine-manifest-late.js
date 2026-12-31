'use strict';
/**
 * engine-manifest-late.js - the Compliance list's INFRA_LIBS entries, taken in by tests/engine-manifest-l16.js.
 * OWNER  cb-capability
 */
module.exports.INFRA = [
  /* the Compliance list (26 Dec): rows and counts over figures already decided, a paper's history, two moved blocks; no tax or money rule */
  'days-left.js', 'compliance-register.js', 'paper-history.js', 'books-todo-papers.js', 'readiness-gather.js', 'governance-doors.js', 'readiness-applies.js',
  'folded-clearances.js', /* moved out of routes/chits.js: the sender's held clearances copied onto a chit; no rule of its own */
  /* payroll 1e (cb-people): pay per person and per run read from the rows, a run redone or taken back with the advance following, who a payment was for; the sums are books-money-ops', no tax or money rule of their own */
  'pay-run-money.js', 'pay-run-redo.js', 'pay-run-people.js',
  'pay-run-list.js' /* the past pay runs read: figures already posted and named, added up by the helpers above; no tax or money rule of its own */
];
