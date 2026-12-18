// @guard
/**
 * tests/books-todo-count.test.cjs — FW-06 (d): HOME NEVER SAYS "NOTHING WAITING" WHILE TO DO HAS ROWS (2026-12-18).
 *
 * OWNS      the proof that GET /todo?count=1 (lib/books-needs todoCountFor) is the SAME todo() call as the list and the SAME nothingWaiting rule, both directions;
 *           that the Home card's figures.todo is a code only for a seat that may read it (lib/home-waiting todoAskOf); that a seat that cannot accept a held entry is not counted its held entries (the card = the To do).
 * CALLED BY the test library (api T1). Run: node tests/books-todo-count.test.cjs
 * FLOW      stub books-todo.todo with named rows -> todoCountFor -> { rows, nothing_waiting } compared with todo().length and nothingWaiting; todoAskOf over stubbed seats
 * CARD      26-reporting-mis-and-bi/home-facts
 */
'use strict';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };

(async () => {
  const todo = require(path.join(API, 'lib', 'books-todo')), needs = require(path.join(API, 'lib', 'books-needs'));
  const real = todo.todo;
  const asked = [];
  const rowsOf = (kinds) => async (...args) => { asked.push(args); return kinds.map((kind) => ({ kind, count: 1, words: kind })); };
  const owner = { identity: { identity_type: 'entity', identity_id: 'e1' } };
  try {
    /* a fresh cash-basis shop: ONE row (receipts with no invoice) -> the count is 1 and it is NOT nothing waiting */
    todo.todo = rowsOf(['receipts_unlinked']);
    let answer = await needs.todoCountFor('e1', owner, {});
    ok('a shop with one To do row: rows 1, nothing_waiting false', answer.rows === 1 && answer.nothing_waiting === false);
    ok('the count is the list length and the Day book rule, from the same todo() call', answer.rows === (await todo.todo()).length && answer.nothing_waiting === needs.nothingWaiting(await todo.todo(), null));
    /* the other direction: only cash_bills_waiting is a row, and the rule still says nothing waiting */
    todo.todo = rowsOf(['cash_bills_waiting']);
    answer = await needs.todoCountFor('e1', owner, {});
    ok('only cash bills waiting: rows 1, nothing_waiting true (a count is not the verdict)', answer.rows === 1 && answer.nothing_waiting === true);
    todo.todo = rowsOf([]);
    answer = await needs.todoCountFor('e1', owner, {});
    ok('no rows: 0 and nothing waiting', answer.rows === 0 && answer.nothing_waiting === true);
    todo.todo = rowsOf(['evidence_gaps']);
    ok('an evidence gap is a row: not nothing waiting', (await needs.todoCountFor('e1', owner, {})).nothing_waiting === false);
    ok('the count reads the To do through todo(), for the entity', asked.length > 0 && asked.filter((args) => args.length).every((args) => args[0] === 'e1'));
  } finally { todo.todo = real; }

  /* the seat codes */
  const wait = require(path.join(API, 'lib', 'home-waiting')), seatCut = require(path.join(API, 'lib', 'seat-cut')), noMoney = seatCut.noMoney;
  try {
    seatCut.noMoney = async () => false;
    ok('an owner seat: ask', (await wait.todoAskOf(owner)) === 'ask');
    ok('an internal read with no request: none', (await wait.todoAskOf(null)) === 'none');
    ok('the auditor seat: none (the To do refuses it)', (await wait.todoAskOf({ identity: { acting_preset: 'auditor' } })) === 'none');
    seatCut.noMoney = async () => true;
    ok('a no-money seat: none', (await wait.todoAskOf(owner)) === 'none');
  } finally { seatCut.noMoney = noMoney; }

  /* the held-entries mismatch: the card counts what the To do shows the seat */
  const store = require(path.join(API, 'lib', 'books-store')), action = require(path.join(API, 'lib', 'books-action'));
  const wasCount = store.waitingCount, wasHeld = action.waitingForOwner;
  try {
    store.waitingCount = async () => ({ total: 2, accept: 2, add_supplier: 0, record: 0 });
    action.waitingForOwner = async () => ({ total: 3 });
    ok('the owner is counted the held entries', (await wait.waitingWithHeld({}, 'e1', true)).held === 3);
    ok('a seat that cannot accept them (mayOk false) is not', (await wait.waitingWithHeld({}, 'e1', false)).held === 0);
  } finally { store.waitingCount = wasCount; action.waitingForOwner = wasHeld; }

  /* the route and the contract name the count */
  const route = fs.readFileSync(path.join(API, 'routes', 'books.js'), 'utf8'), contract = fs.readFileSync(path.join(API, 'lib', 'books-contract.js'), 'utf8');
  ok('GET /todo answers ?count=1 through todoCountFor', /req\.query\.count === '1' \? await require\('\.\.\/lib\/books-needs'\)\.todoCountFor/.test(route));
  ok('the contract declares the count query', /'GET \/todo':[^\n]*query: \['count'\]/.test(contract));
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('FAIL threw ' + (e && e.stack || e)); process.exitCode = 1; });
