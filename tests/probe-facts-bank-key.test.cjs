/**
 * tests/probe-facts-bank-key.test.cjs - bankfix3 (P2 facts_bank=null): the one-reader probe Q1 must read the Home Bank fact where the door carries the figure.
 * The door (home-facts-bank.statementLines) sets figures.statement.difference_minor to null BY DESIGN while the one rule has lines, and carries the A$148.50 as figures.status.moved_minor.
 * Red when the probe reads only statement.difference_minor (null on sit-au 30 Nov). Run: node tests/probe-facts-bank-key.test.cjs
 */
'use strict';
const fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
const HF = require(API + '/lib/home-facts-bank'), BL = require(API + '/lib/bank-rec-log');
let fail = 0;
const ok = (n, c) => { console.log((c ? '   ok   ' : '   FAIL ') + n); if (!c) fail++; };
const row = { seq: 303, account_id: 'A', period_to: '2026-11-28', difference_minor: 0, closing_bank_minor: 2121250, closing_books_minor: 2121250, currency: 'AUD', made_at: '2026-11-29T01:00:00Z', moved_minor: 14850, moved_signed_minor: 14850, earlier_untied_n: 0, earlier_untied_minor: 0 };
const card = HF.statementLines(row, [{ account_id: 'A', code: '1500', name: 'Main account', role: 'bank' }], null, BL.unexplainedOf([row]));
ok('door: statement.difference_minor is null while the one rule speaks', card.figures.statement.difference_minor === null);
ok('door: figures.status.moved_minor carries 14850', card.figures.status && card.figures.status.moved_minor === 14850);
const probe = fs.readFileSync(API + '/scripts/sit-probe-one-reader.sh', 'utf8');
ok('probe Q1 reads figures.status.moved_minor for facts_bank', /factsBankMinor/.test(probe) && /status\.moved_minor/.test(probe));
ok('probe no longer reads statement.difference_minor alone for facts_bank', !/\['facts_bank', \(\(\(got\.facts_bank/.test(probe));
console.log(fail ? 'FAILED ' + fail : 'ALL PASS'); process.exit(fail ? 1 : 0);
