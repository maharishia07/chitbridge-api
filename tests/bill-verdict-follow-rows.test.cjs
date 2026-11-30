// @guard
/**
 * bill-verdict-follow-rows.test.cjs — the bill verdict (lib/bill-owed), the journal reads (lib/bill-reads) and the follow-up rows (lib/books-follow-rows), rule by rule. Offline: no database.
 * Unit per rule · the refusal path (a failed read is [], a bill the books do not hold has no figure, never a zero) · fail closed (no books: the step decides as before). Run: node tests/bill-verdict-follow-rows.test.cjs
 * CARD 16-finance/collections-and-dues
 */
'use strict';
const assert = require('assert');
const path = require('path');
const API = path.join(__dirname, '..');
const Owed = require(path.join(API, 'lib', 'bill-owed'));
const Reads = require(path.join(API, 'lib', 'bill-reads'));
const FollowRows = require(path.join(API, 'lib', 'books-follow-rows'));
let pass = 0;
const ok = (name, cond) => { assert.ok(cond, name); pass++; console.log('ok  ' + name); };

const held = (owed, face) => ({ on: true, in_books: { owed_minor: owed, amount_minor: face, date: '2026-10-01', party_id: 'p1', party_uncovered_minor: 0 } });
const withOwed = Owed.verdict({ books: held(21800, 74800) }, 'received', 'closed');
ok('a bill the books still owe is open and part paid, even when its step is closed', withOwed.open === true && withOwed.paid === false && withOwed.part_paid === true && withOwed.owed_minor === 21800 && withOwed.of_minor === 74800);
const settled = Owed.verdict({ books: held(0, 74800) }, 'received', 'received');
ok('a bill the books say is settled is off the list and paid', settled.open === false && settled.paid === true && settled.part_paid === false);
const notHeld = Owed.verdict({ books: { on: true, in_books: null } }, 'received', 'received');
ok('a received bill the books do not hold yet is off the list, waiting to post, with no figure', notHeld.open === false && notHeld.waiting_to_post === true && notHeld.owed_minor === null);
ok('an issued bill the books do not hold keeps its step', Owed.verdict({ books: { on: true, in_books: null } }, 'issued', 'received').open === true);
const noBooks = Owed.verdict({ money: { settled: true } }, 'received', 'received');
ok('no books: the step decides and the money fact says paid', noBooks.open === true && noBooks.paid === true && noBooks.owed_minor === null && noBooks.waiting_to_post === false);
ok('factOf: unread books are undefined, a chit with no row is in_books null', Owed.factOf(null, 'c') === undefined && Owed.factOf({ on: true, byChit: new Map() }, 'c').in_books === null);

(async () => {
  const calls = [];
  const runQuery = async (sql) => { calls.push(sql); return [{ chit_id: 'c1' }]; };
  const quiet = async (fn, fallback) => { try { return await fn(); } catch (e) { return fallback; } };
  const [posted, covered] = await Reads.postedAndCovered(runQuery, quiet, 'e1', ['c1']);
  ok('postedAndCovered reads the journal twice and returns both row sets', calls.length === 2 && posted.length === 1 && covered.length === 1);
  const [lostPosted, lostCovered] = await Reads.postedAndCovered(async () => { throw new Error('no table'); }, quiet, 'e1', ['c1']);
  ok('a failed read costs only its own fact: [] for each', lostPosted.length === 0 && lostCovered.length === 0);

  const rowsOf = FollowRows(() => ({ AGE_FOLLOWUP: [['not_due'], ['d0_30'], ['d31_60'], ['d61_90'], ['d90_plus']] }));
  ok('followKeys is the engine list in order', rowsOf.followKeys().join() === 'not_due,d0_30,d31_60,d61_90,d90_plus');
  const follow = { ageing: { by_party: { p1: { undisputed: { d0_30: 100, d31_60: 50 }, disputed: { d31_60: 25 } } } }, no_terms_by_party: { p2: 70 } };
  const row = rowsOf.followRow(follow, 'p1');
  ok('followRow adds undisputed and disputed per bucket and names the worst late one', row.d31_60 === 75 && row.d0_30 === 100 && row.worst === 'd31_60' && row.terms === 'ok');
  ok('a party with no ageing is all zero, worst null; no terms flags not_set', rowsOf.followRow(follow, 'none').worst === null && rowsOf.followRow(follow, 'p2').terms === 'not_set');
  const total = rowsOf.followTotal([{ follow_up: row }, { follow_up: null }, { follow_up: rowsOf.followRow(follow, 'p2') }]);
  ok('followTotal adds each row key by key and skips a row with none', total.d0_30 === 100 && total.d31_60 === 75 && total.no_terms_minor === 70 && total.terms === 'not_set');
  console.log(pass + ' checks');
})().catch((e) => { console.error('FAIL', e.message); process.exitCode = 1; });
