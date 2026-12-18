// @guard
'use strict';
/**
 * tests/fw06-home-todo-rows.test.cjs - FW-06 (walk 18 Dec 2026): Home said "Nothing needs you" while To do listed 3 rows (advice to send, books start, cash-basis ground).
 * OWNS      both directions: a quiet card with To do rows is needs_you (never nothing_waiting, todo_rows = the To do's count, one line says it); a quiet card with an empty To do, or only a counter still trading today, stays quiet;
 *           a To do read that fails leaves the cheap answer; a card whose gaps could not be read (null) is never made "all done"; the line is added only when no other line is red.
 * CALLED BY scripts/guards.cjs, CI. Offline: pure helpers and a fake rowsFor.
 * TRACE     lib/home-facts-todo.js · lib/books-needs.js withTodoRows
 * CARD      28-platform-and-operations/home-facts
 */
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const path = require('path');
const API = path.join(__dirname, '..');
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: async () => ({ rows: [], rowCount: 0 }), withEntity: async (entity, fn) => fn({ query: async () => ({ rows: [], rowCount: 0 }) }) } };
const Needs = require(path.join(API, 'lib', 'books-needs')), Home = require(path.join(API, 'lib', 'home-facts-todo')), Todo = require(path.join(API, 'lib', 'books-todo'));
let fail = 0;
const ok = (name, cond) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name); };
require(path.join(API, 'lib', 'shop-clock')).today = () => '2026-12-18';
const plural = (n, one) => n + ' ' + one + (n === 1 ? '' : 's');
const quiet = Needs.cardState(0, 0, { no_tax_invoice: 0, no_file: 0, no_source: 0, open_queries: 0 });
const WALK = [{ kind: 'advices_to_send', count: 1 }, { kind: 'books_start_outside', count: 1 }, { kind: 'cash_basis_ground', count: 1 }];
(async () => {
  ok('the starting point: the cheap state alone is quiet (that was the walk\'s "Nothing needs you")', quiet.nothing_waiting === true && quiet.state === 'in_use');
  const walk = Needs.withTodoRows(quiet, WALK);
  ok('the walk: 3 To do rows -> needs_you, nothing_waiting false', walk.state === 'needs_you' && walk.nothing_waiting === false);
  ok('an empty To do stays quiet', Needs.withTodoRows(quiet, []).state === 'in_use');
  ok('only a counter still trading today (cash_bills_waiting) is no ask', Needs.withTodoRows(quiet, [{ kind: 'cash_bills_waiting', count: 4 }]).state === 'in_use');
  ok('a To do read that failed (null) leaves the cheap answer; refused: never turned to needs_you', Needs.withTodoRows(quiet, null).state === 'in_use');
  const unread = Needs.cardState(0, 0, null);
  ok('gaps that could not be read are never made "all done" by an empty To do (fail closed)', Needs.withTodoRows(unread, []).nothing_waiting === null);
  const was = Todo.rowsFor;
  Todo.rowsFor = async () => WALK;
  const joined = await Home.cardWithTodo({ entity: 'e', req: null }, { timezone: 'Australia/Sydney' }, quiet);
  ok('cardWithTodo reads the To do rows once and joins them', joined.card.state === 'needs_you' && joined.todoRows.length === 3);
  ok('the one line says the To do count when nothing else is red', JSON.stringify(Home.todoLine(joined.card, joined.todoRows, [{ text: 'Checked {when}' }], plural)) === JSON.stringify([{ text: '3 things on your To do', value: 3, tone: 'dn' }]));
  ok('no second line when another line is already red', Home.todoLine(joined.card, joined.todoRows, [{ text: '5 entries to fix', tone: 'dn' }], plural).length === 0);
  Todo.rowsFor = async () => null;
  const failed = await Home.cardWithTodo({ entity: 'e', req: null }, { timezone: 'Australia/Sydney' }, quiet);
  ok('a failed To do read: the card still answers quiet, no line', failed.card.state === 'in_use' && Home.todoLine(failed.card, failed.todoRows, [], plural).length === 0);
  Todo.rowsFor = was;
  console.log(fail ? 'FW-06 home todo rows: FAILED ' + fail : 'FW-06 home todo rows: all ok');
  process.exitCode = fail ? 1 : 0;
})().catch((err) => { console.log('FAIL ' + err.stack); process.exitCode = 1; });
