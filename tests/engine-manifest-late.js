'use strict';
/**
 * engine-manifest-late.js - the Compliance list's INFRA_LIBS entries, taken in by tests/engine-manifest-l16.js.
 * OWNER  cb-capability
 */
module.exports.INFRA = [
  /* the Compliance list (26 Dec): rows and counts over figures already decided, a paper's history, two moved blocks; no tax or money rule */
  'days-left.js', 'compliance-register.js', 'paper-history.js', 'books-todo-papers.js', 'readiness-gather.js', 'governance-doors.js', 'readiness-applies.js',
  'folded-clearances.js', /* moved out of routes/chits.js: the sender's held clearances copied onto a chit; no rule of its own */
  /* batch upload of a bank statement (30 Dec): what is kept, the server's loop and its reasons; the posting rule stays lib/bank-rules-post */
  'bank-batch.js', 'bank-batch-run.js', 'bank-batch-words.js', 'bank-batch-route.js'
];
