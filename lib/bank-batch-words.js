// @stage tested
// CALLED BY lib/bank-batch.js (the list's reasons) and lib/bank-batch-run.js
// @stage-note [BOOKS · BANK] Why a line of a batch waits, in words. A rule's own reasons come from lib/bank-rules-post.
'use strict';
// CARD  16-finance/bank-reconciliation-and-bank-rail
/**
 * lib/bank-batch-words.js - the reasons a batch line waits
 * OWNS      sentenceFor(reason) → the sentence; the batch's own reasons, on top of the rules' WAITS
 * OWNER     cb-finance
 * RISK      low (words only)
 */
const BATCH_REASONS = {
  NO_RULE: 'No rule posts this line: answer it on the Bank page.',
  RULES_OFF: 'Rules do not post here: answer it on the Bank page.',
  TAKEN_BACK: 'Posted once and taken back: answer it on the Bank page.',
  REPEATED: 'The same line is in this file more than once and another statement covers these days: check it on the Bank page.',
  FAILED: 'This line could not be added after three tries: add it on the Bank page.'
};

/** the sentence of one reason */
const sentenceFor = (reason) => BATCH_REASONS[reason] || require('./bank-rules-post').WAITS[reason] || BATCH_REASONS.NO_RULE;

module.exports = { sentenceFor, BATCH_REASONS };
