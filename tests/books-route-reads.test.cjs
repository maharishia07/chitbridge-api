#!/usr/bin/env node
// @guard
/**
 * books-route-reads.test.cjs — the three read steps lifted out of routes/books.js (ledger, party statement, balance sheet): unit, refusal and fail closed
 *
 * OWNS      lib/books-ledger-read.js · lib/books-statement-read.js · lib/books-bs-read.js: the range a ledger asks for, an unknown account or party answers nothing (refusal),
 *           a failing read is thrown to the route (fail closed: nothing half answered). The answers' bytes are held by the golden of tests/api-problem-books.test.cjs.
 * CALLED BY scripts/guards.cjs · CI. No database, no network: the stores are stand-ins.
 * FLOW      require each module → drive its steps with stand-in reads → assert the refusal and the failure
 */
'use strict';
const assert = require('assert');
const ledgerRead = require('../lib/books-ledger-read');
const statementRead = require('../lib/books-statement-read');
const balanceSheetRead = require('../lib/books-bs-read');
const Store = require('../lib/books-store');
const BooksLib = require('../lib/books');

let checks = 0;
const ok = (label, condition) => {
  checks++;
  if (!condition) {
    console.log('  FAIL  ' + label);
    process.exitCode = 1;
  } else console.log('  ok    ' + label);
};

(async () => {
  const currencyWas = BooksLib.curOf;
  BooksLib.curOf = () => 'INR'; /* the shop's money, as the setting would say */
  const dates = { to: () => '2026-03-31', from: (req, to) => to.slice(0, 4) + '-01-01' };
  const asked = ledgerRead.askedOf({ query: { party: 'not-a-uuid' }, books: { currency: 'INR' } }, dates);
  ok('unit: a ledger asks the shop day, the year start and no party for a value that is no id', asked.to === '2026-03-31' && asked.from === '2026-01-01' && asked.party === null);
  const party = '22222222-2222-4222-8222-222222222222';
  ok('unit: a party id is kept', ledgerRead.askedOf({ query: { party }, books: {} }, dates).party === party);

  const accountsWas = Store.accounts;
  Store.accounts = async () => [{ code: '1300', role: 'debtors', account_id: 'a1' }];
  const unknown = await ledgerRead.readLedger({}, 'shop', { params: { account: '9999' }, query: {}, books: {} }, asked);
  ok('refusal: an account that is not in the chart answers nothing (the route says 404)', unknown.out === null && unknown.markSide === null);
  Store.accounts = async () => { throw new Error('db down'); };
  let thrown = null;
  try { await ledgerRead.readLedger({}, 'shop', { params: { account: '1300' }, query: {}, books: {} }, asked); } catch (err) { thrown = err; }
  ok('fail closed: a failing chart read is thrown to the route, nothing half answered', thrown && thrown.message === 'db down');
  Store.accounts = accountsWas;

  const knownWas = BooksLib.knownParty;
  BooksLib.knownParty = async () => false;
  ok('refusal: a party the shop does not know has no statement (the route says 404)', (await statementRead.readStatement({}, 'shop', party, '2026-01-01', '2026-03-31')) === null);
  BooksLib.knownParty = async () => { throw new Error('db down'); };
  thrown = null;
  try { await statementRead.readStatement({}, 'shop', party, '2026-01-01', '2026-03-31'); } catch (err) { thrown = err; }
  ok('fail closed: a failing party read is thrown to the route', thrown && thrown.message === 'db down');
  BooksLib.knownParty = knownWas;

  Store.accounts = async () => { throw new Error('db down'); };
  thrown = null;
  try { await balanceSheetRead.readBalanceSheet({}, { req: { books: {} }, entity: 'shop', currency: 'INR', asOf: '2026-03-31', groupsOf: () => [] }); } catch (err) { thrown = err; }
  ok('fail closed: a balance sheet whose chart cannot be read is thrown, not answered empty', thrown && thrown.message === 'db down');
  Store.accounts = accountsWas;

  BooksLib.curOf = currencyWas;
  console.log('\n' + checks + ' checks');
})().catch((err) => { console.error(err); process.exitCode = 1; });
