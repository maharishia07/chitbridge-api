'use strict';
/**
 * tests/drift-r8-bank-one-day.test.cjs - DRIFT R8 (29 Nov 2026), bank_rec_log: the day a bank sign-off claims ("signed to") has ONE definition, lib/bank-rec-log evidenceFields.signed_to
 * (the earlier of period_to and statement_end; period_to alone where no end was recorded). The Bank page, trial balance, Home card, To do and the practice list all read it.
 * Hand cases (rows as LATEST_SQL gives them): A legacy row, no statement_to: signed to = period_to (2026-10-31). B statement_to 2026-10-25 < period_to 2026-10-31: signed to 2026-10-25.
 * C statement_to after period_to: period_to. D two accounts (AUD 700 to 06-30, AUD 35432 to 10-25): two rows kept, headline sum 36132 AUD to the EARLIEST day 06-30; an AUD and a USD row are never added (unexplained_minor null, two lines).
 * E practice bankOf and the Home statement day read the same day as unexplainedOf. F LATEST_SQL gains statement_to only when asked (withEnd), nothing else changes.
 * Break check: put dayOf(row.period_to) back in unexplainedOf and B, D, E fail.   Run: node tests/drift-r8-bank-one-day.test.cjs
 */
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = '';
const assert = require('assert');
const LOG = require('../lib/bank-rec-log');
const PRAC = require('../lib/books-practice');
let n = 0; const ok = (what, cond) => { assert.ok(cond, what); n++; console.log('   ok   ' + what); };
const row = (extra) => Object.assign({ account_id: 'a1', seq: 1, period_to: '2026-10-31', difference_minor: 35432, currency: 'AUD' }, extra);
ok('A legacy row: signed to = period_to', LOG.unexplainedOf([row()]).to === '2026-10-31');
ok('B statement_to earlier than period_to wins', LOG.unexplainedOf([row({ statement_to: '2026-10-25' })]).to === '2026-10-25');
ok('C statement_to after period_to never extends the claim', LOG.unexplainedOf([row({ statement_to: '2026-11-20' })]).to === '2026-10-31');
const two = LOG.unexplainedOf([row({ account_id: 'a1', period_to: '2026-06-30', difference_minor: 700 }), row({ account_id: 'a2', statement_to: '2026-10-25' })]);
ok('D two accounts stay two rows, each with its own day', two.accounts.length === 2 && two.accounts[0].to === '2026-06-30' && two.accounts[1].to === '2026-10-25');
ok('D one currency: headline 36132 AUD, to the earliest day', two.unexplained_minor === 36132 && two.currency === 'AUD' && two.to === '2026-06-30');
const mix = LOG.unexplainedOf([row(), row({ account_id: 'a2', currency: 'USD', difference_minor: 500 })]);
ok('D two currencies are never added', mix.unexplained_minor === null && mix.by_currency.length === 2);
ok('E practice reconciled_to is the same signed_to', PRAC.bankOf({ accounts: 1, rows: [row({ statement_to: '2026-10-25' })], any: [] }).reconciled_to === '2026-10-25');
ok('E practice with no statement_to (legacy) = period_to', PRAC.bankOf({ accounts: 1, rows: [row({ statement_to: null })], any: [] }).reconciled_to === '2026-10-31');
const plain = LOG.LATEST_SQL('$1'), withEnd = LOG.LATEST_SQL('$1', null, true);
ok('F LATEST_SQL without the flag has no statement_to', !/statement_to/.test(plain) && plain === LOG.LATEST_SQL('$1', null, false));
ok('F with the flag it only adds statement_to in the two select lists', withEnd.replace(/ c\.statement_to::text AS statement_to,/, '').replace(/ b\.statement_to,/, '') === plain);
const home = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'home-facts-bank.js'), 'utf8');
ok('E Home card reads evidenceFields.signed_to, not period_to', /evidenceFields\(row\)\.signed_to/.test(home) && !/statementDay = row\.period_to/.test(home));
console.log('  ' + n + ' checks, 0 failed');
