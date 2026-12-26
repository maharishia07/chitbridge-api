'use strict';
/**
 * engine-manifest-late.js - INFRA_LIBS entries listed after the manifest's own export (moved out of tests/engine-manifest.js so that it does not grow past its size).
 * OWNER  cb-capability
 */
module.exports.INFRA = [
  'entity-basis.js', /* biztype-1223: reads the declared legal form and says which basis it is and whether it takes drawings; a pack member decides, no rule here */
  /* the Compliance list (26 Dec): rows and counts over figures already decided, a paper's history, two moved blocks; no tax or money rule */
  'days-left.js', 'compliance-register.js', 'paper-history.js', 'books-todo-papers.js', 'readiness-gather.js', 'governance-doors.js', 'readiness-applies.js',
  'folded-clearances.js' /* moved out of routes/chits.js: the sender's held clearances copied onto a chit; no rule of its own */
];
