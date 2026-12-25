// @guard
/**
 * amend-reason-kept.test.cjs — ACC-210b (the bill half): the reason typed on a correction is never cut; over the one length (500) it is refused in words, before anything is written.
 * UNIT      lib/amend.js prepare · record, through lib/books-reason.js keep
 * CARD      01-rail-core-the-chit/amend-reprice-costs
 * It goes red when: a reason is cut again (it was cut at 300 without a word) · 501 characters are accepted · the refusal does not name both numbers · the database is asked before the refusal.
 */
'use strict';
const path = require('path');
const kit = require('./lib/cat-proof-kit.cjs');
const { ok, done, API } = kit;
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
let asked = 0;
const touched = async () => { asked++; throw new Error('the database was asked'); };
kit.mock('db', { query: touched, withEntity: touched, onEntity: touched, withTransaction: touched, trySavepoint: touched, pool: { query: touched } });
const amend = require(path.join(API, 'lib', 'amend'));
const edit = (reason) => [{ line_index: 0, line: { particulars: 'Rice', quantity: 1 }, reason_code: 'other', reason }];
const kept = (reason) => amend.prepare(edit(reason))[0].reason;

(async () => {
  console.log('\nACC-210b · the reason on a correction is kept whole or refused');
  const words500 = 'r'.repeat(499) + 'Z';
  ok('500 characters are kept, the last one too (it was cut at 300)', kept(words500) === words500, String(kept(words500)).length + ' kept');
  ok('spaces around it are trimmed and do not count', kept('  ' + words500 + '  ') === words500);
  ok('no reason, a blank one and only spaces are no reason', kept(undefined) === null && kept('') === null && kept('   ') === null);
  let refusal = null;
  try { await amend.record('E1', 'C1', edit('r'.repeat(501)), {}); } catch (e) { refusal = e; }
  ok('501 characters are refused: 400 AMEND_REASON_TOO_LONG', refusal && refusal.status === 400 && refusal.code === 'AMEND_REASON_TOO_LONG', String(refusal && (refusal.code || refusal.message)));
  ok('…in words that name both numbers', /501/.test(refusal && refusal.message) && /500/.test(refusal && refusal.message), refusal && refusal.message);
  ok('…before the database is asked anything', asked === 0, asked + ' asked');
  const row = require(path.join(API, 'docs', 'error-codes.json')).codes.filter((one) => one.code === 'AMEND_REASON_TOO_LONG');
  ok('the code is registered once, 400, with a sentence and a hint', row.length === 1 && row[0].status === '400' && !!row[0].shopkeeper && !!row[0].hint, JSON.stringify(row));
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
