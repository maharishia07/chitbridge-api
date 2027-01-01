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
  'bank-batch.js', 'bank-batch-run.js','bank-batch-route.js',
  /* Bank settings (30 Dec): rows of the shop's own vault and its ledgers; no tax or money rule of a country */
  'bank-accounts.js' /* the one maintenance of the kept accounts: vault rows, ledger link, refusals */,
  'bank-checks.js' /* what does not add up between accounts, books and statements: sentences from facts already held */,
  'bank-facts.js' /* who reads and who changes a bank number: decided by the row's tag and the seat */,
  'bank-history.js' /* who changed which bank number: last fours into the history, on the save's own transaction */,
  'bank-limit.js' /* an agreed limit against a ledger balance: drawn, left, past; nothing posted and no total reads it */,
  'profile-import.js' /* moved out of routes/integrations.js: imported profile fields settled by the profile map */,
  'vault-locked.js' /* one writer's locked turn on the vault */,
  'sql-one-statement.js' /* is there more than one statement in an SQL text: asked by db/index.js before a batch read */,
  'books-bill-twins.js' /* two supplier bills under one number kept as two, marked; SQL on its own two tables and words, every figure the store's and the engines' */,
  /* payroll 1e (cb-people): pay per person and per run read from the rows, a run redone or taken back with the advance following, who a payment was for; the sums are books-money-ops', no tax or money rule of their own */
  'pay-run-money.js', 'pay-run-redo.js', 'pay-run-people.js',
  'pay-run-list.js' /* the past pay runs read: figures already posted and named, added up by the helpers above; no tax or money rule of its own */,
  'books-event-words.js' /* what each field of the entry grid is called, per kind: words only, no figure and no posting */,
  'chit-seller.js' /* the seller's country, zone and money in one read, split out of chit-proposal.js; no rule of its own */,
  'registration-hold.js' /* a registration that is not finished: the mark on the account and the proof its mailbox was confirmed; no chit, tax or money rule */,
  'token-claims.js' /* what a sign-in token says about a person who acts for a parent shop: names and the access level, read only; no chit, tax or money rule */,
  'owner-onboarding.js'/* what a proven mailbox sets up for an owner: the sign-up evidence, the constitution stamp, the default schema, the root link; moved out of routes/signin.js, no chit, tax or money rule */
];
