#!/usr/bin/env node
'use strict';
// @guard
/**
 * tests/one-version-modules.test.cjs — UNIT 14/bank-and-books: the rule, the refusal and the fail-closed answer of the seven modules the joined version added.
 * CARD   16-finance/bank-reconciliation-and-bank-rail
 * No database and no server: the db door and each neighbour a case needs are stood in for, the module under test is the real one.
 */
const path = require('path');
const API = path.join(__dirname, '..');

let failed = 0;
const ok = (name, pass, said) => {
  if (!pass) failed++;
  console.log((pass ? '  ok   ' : '  FAIL ') + name + (pass ? '' : ' · ' + (said === undefined ? '' : JSON.stringify(said))));
};
const at = (rel) => require.resolve(path.join(API, rel));
const stand = (rel, exports) => { require.cache[at(rel)] = { id: at(rel), filename: at(rel), loaded: true, exports }; };
/** stand in for some modules while `run` goes, then take them out again */
const standing = async (stubs, run) => {
  const before = Object.keys(stubs).map((rel) => [rel, require.cache[at(rel)]]);
  Object.entries(stubs).forEach(([rel, exports]) => stand(rel, exports));
  try { return await run(); } finally { before.forEach(([rel, was]) => { if (was) require.cache[at(rel)] = was; else delete require.cache[at(rel)]; }); }
};
/** the refusal a call gives, or null when it went through */
const refusalFrom = async (run) => { try { await run(); return null; } catch (failure) { return failure; } };
const rows = (list) => ({ rows: list });
const downHandle = { query: async () => { throw new Error('database unavailable'); } };
stand('db', { query: downHandle.query, withEntity: async (_entity, run) => run(downHandle) });

async function bankLineAccept() {
  console.log('lib/bank-line-accept');
  const accept = require(at('lib/bank-line-accept.js'));
  const line = 'bank:' + 'a'.repeat(24) + '-1';
  ok('a mark with no bank line claims nothing', accept.bankLineOfMark({}) === null);
  ok('a statement line reference is kept', accept.bankLineOfMark({ bank_line: line }) === line);
  ok('anything else is refused', !!(await refusalFrom(() => accept.bankLineOfMark({ bank_line: 'bank:short' }))));
  let claimed = 0;
  const failure = await standing({
    'lib/books-store.js': { lockSourceRef: async () => {} },
    'lib/bank-source-ref.js': { entryKeysOf: () => ['J-1'], liveEntryOfBankLine: async () => ({ entry_id: 'other', source_ref: line }) },
    'lib/books-event-guard.js': { lineTaken: (entry) => Object.assign(new Error('taken'), { code: 'BANK_LINE_TAKEN', entry_id: entry.entry_id }) },
    'lib/bank-line-claim.js': { accept: async () => { claimed++; return null; }, release: async () => {} }
  }, () => refusalFrom(() => accept.holdAccepted({ query: async () => rows([{ entry_id: 'mine', entry_no: 'J-1', source_ref: null }]) }, 'shop', [{ act: 'accept', bank_line: line }], {})));
  ok('a line another entry already answers is refused, and no claim is written', !!failure && failure.code === 'BANK_LINE_TAKEN' && claimed === 0, failure && failure.message);
}

async function bankLogLines() {
  console.log('lib/bank-log-lines');
  const log = require(at('lib/bank-log-lines.js'));
  const account = { account_id: 'bank-1' }, context = { pack: {}, currency: 'AUD' };
  ok('no posted rows: nothing is read', JSON.stringify(await log.detail(downHandle, 'shop', account, [], context)) === '[]');
  ok('an unavailable read is an error, never a half answer', !!(await refusalFrom(() => log.detail(downHandle, 'shop', account, [{ entry_no: 'J-1' }], context))));
  const handle = { query: async () => rows([{ entry_no: 'J-1', entry_id: 'e1', code: '6000', name: 'Rent', dr_minor: '500', cr_minor: '0' }]) };
  const answer = await standing({
    'lib/bank-rules-rows.js': { ruleOfEntries: async () => new Map([['e1', 'rule-9']]) },
    'lib/books-evidence.js': { flaggedAmong: async () => [] },
    'lib/books-store.js': { accounts: async () => [] },
    'lib/books-suspense.js': { itemsAsAt: async () => ({ items: [{ entry_no: 'J-2', open_minor: 100 }] }) }
  }, () => log.detail(handle, 'shop', account, [{ entry_no: 'J-1' }, { entry_no: 'J-2' }], context));
  ok('a row a rule posted says so, with its ledgers in whole minor units', answer[0].by === 'rule' && answer[0].rule_id === 'rule-9' && answer[0].ledgers[0].dr_minor === 500, answer[0]);
  ok('a row by hand with an open suspense item says both', answer[1].by === 'hand' && answer[1].suspense_open === true, answer[1]);
}

async function actionBody() {
  console.log('lib/books-action-body');
  await standing({ 'lib/books-action.js': { refusal: (code, status, words) => Object.assign(new Error(words), { code, status }) } }, async () => {
    const { bodyOf } = require(at('lib/books-action-body.js'));
    const codeOf = async (kind, body) => { const failure = await refusalFrom(() => bodyOf(kind, body)); return failure && failure.code; };
    const lines = [{ account: '6000', dr_minor: 1 }, { account: '1000', cr_minor: 1 }];
    ok('a journal that names a party is refused', (await codeOf('journal', { date: '2026-12-01', lines: [{ party_id: 'p' }, lines[1]] })) === 'ACTION_PARTY_NOT_IN_V1');
    ok('a journal of one line, or with no date, is refused', (await codeOf('journal', { date: '2026-12-01', lines: [lines[0]] })) === 'ACTION_BODY_INVALID' && (await codeOf('journal', { lines })) === 'ACTION_BODY_INVALID');
    ok('a suspense clearing is refused on any other kind', (await codeOf('reverse', { clears_suspense: 'J-1' })) === 'ACTION_BODY_INVALID');
    ok('opening a locked month needs a reason', (await codeOf('unlock', { fy: '2026-27', period: 1 })) === 'ACTION_BODY_INVALID');
    const reverse = bodyOf('reverse', { entry_id: '11111111-1111-1111-1111-111111111111', reason: ' wrong ledger ', extra: 'x' });
    ok('only the whitelisted fields are held', JSON.stringify(Object.keys(reverse)) === '["entry_id","reason"]' && reverse.reason === 'wrong ledger', reverse);
    ok('a body that is not an object is refused', (await codeOf('year', 'x')) === 'ACTION_BODY_INVALID');
  });
}

async function todoSuspense() {
  console.log('lib/books-todo-suspense');
  const todo = require(at('lib/books-todo-suspense.js'));
  const added = [];
  todo.addSuspense((...row) => added.push(row), { count: 0 });
  todo.addSuspense((...row) => added.push(row), null);
  ok('nothing in Suspense, no row', added.length === 0);
  todo.addSuspense((...row) => added.push(row), { count: 1, amount: null });
  ok('one item says one, and no amount where none is given', added[0][2] === '1 item is in Suspense. Say what it is.', added[0]);
  const open = await standing({
    'lib/books.js': { curOf: () => 'AUD', chartOf: async () => ({ chart: [] }) },
    'lib/books-suspense.js': { itemsAsAt: async () => ({ items: [{ open_minor: 100 }, { open_minor: 0 }] }) },
    'lib/cost.js': { isCostBlind: async () => true }
  }, () => todo.openItems({}, 'shop', {}, {}));
  ok('a reader who may not see costs gets the count and never the amount', open.count === 1 && open.amount === null, open);
}

async function correctTies() {
  console.log('lib/books-correct-ties');
  const bank = { account_id: 'b', role: 'bank', code: '1100' };
  const entry = (minor) => ({ posting_date: '2026-12-01', lines: [{ account_id: 'b', dr_minor: 0, cr_minor: minor }, { account_id: 'x', dr_minor: minor, cr_minor: 0 }] });
  await standing({ 'lib/books-store.js': { accounts: async () => [bank] }, 'lib/books-evidence.js': { flaggedAmong: async () => ['e1'] } }, async () => {
    const ties = require(at('lib/books-correct-ties.js'));
    ok('an untied entry may change its amount', (await refusalFrom(() => ties.refuseIfLineMoves({}, 'shop', entry(100), entry(90), { tied: false }))) === null);
    ok('a tied entry keeping bank, side, amount and day goes through', (await refusalFrom(() => ties.refuseIfLineMoves({}, 'shop', entry(100), entry(100), { tied: true }))) === null);
    const moved = await refusalFrom(() => ties.refuseIfLineMoves({}, 'shop', entry(100), entry(90), { tied: true }));
    ok('a tied entry may never change the bank amount', !!moved && moved.code === ties.MOVES_CODE && moved.status === 409, moved && moved.code);
    ok('an entry made from a document is refused', !!(await refusalFrom(() => ties.refuseBefore({}, 'shop', { source_ref: 'chit:1' }, {}, {}, 'AUD'))));
    const paid = await refusalFrom(() => ties.refuseBefore({}, 'shop', { source_ref: 'pay:1' }, { ownRef: 'bank:x' }, {}, 'AUD'));
    ok('a payment taken from a bank line is refused', !!paid && paid.code === ties.MOVES_CODE, paid && paid.code);
    ok('a tax credit still waiting for its invoice is refused', !!(await refusalFrom(() => ties.refuseBefore({}, 'shop', { entry_id: 'e1' }, {}, {}, 'AUD'))));
  });
}

async function duesPeriods() {
  console.log('lib/books-dues-periods');
  const periods = require(at('lib/books-dues-periods.js'));
  const read = [];
  const answer = await standing({
    'lib/books-tb-series.js': { periodsAsked: () => [{ from: '2026-01-01', to: '2026-01-31' }, { from: '2026-12-01', to: '2026-12-31', partial: true }] },
    'lib/books.js': {},
    'lib/books-start.js': { startOf: async () => '2026-06-01', isBefore: (day, start) => day < start },
    'lib/books-dues.js': { read: async (_h, _e, asked) => { read.push(asked.sides[0]); return { rows: [] }; }, agedTotals: (_rows, sides) => Object.fromEntries(sides.map((role) => [role === 'debtors' ? 'customer' : 'supplier', { total: 0 }])) },
    'lib/seat-cut.js': { blindOf: async () => true }
  }, () => periods.columnsOf({ query: { by: 'month' } }, 'shop', { asOf: '2026-12-31', sides: ['debtors', 'creditors'], currency: 'AUD' }));
  ok('a period that ended before the books began is said, not read', answer.columns[0].before_books === true && answer.columns[0].customer === null, answer.columns[0]);
  ok('a seat that may not see costs is never read the supplier side', answer.cost_hidden === true && answer.columns[1].supplier === null && !read.includes('creditors'), read);
}

async function ownTransfer() {
  console.log('lib/own-transfer');
  const own = require(at('lib/own-transfer.js'));
  const out = { ref: 'a', date: '2026-12-01', amount_minor: 500, currency: 'AUD' };
  const found = own.pairsOf([out], [{ ref: 'late', date: '2026-11-30', amount_minor: 500, currency: 'AUD' }, { ref: 'b', date: '2026-12-02', amount_minor: 500, currency: 'AUD' }]);
  ok('the same money arriving on the day it left or after pairs once; an earlier day never does', found.pairs.length === 1 && found.pairs[0].in.ref === 'b' && found.arrived_only.length === 1, found);
  ok('no move fields, nothing asked', own.askOf({}, 'contra') === null);
  ok('the move fields are refused off a move from a bank line, never ignored', !!(await refusalFrom(() => own.askOf({ same_entry: 'x' }, 'sale'))));
  ok('same_entry that is no id is refused', !!(await refusalFrom(() => own.askOf({ client_ref: 'bank:1', same_entry: 'x' }, 'contra'))));
  await standing({ 'lib/schema.js': { hasColumn: async () => false } }, async () => {
    ok('a book that cannot keep the side claims none', (await own.sideFor(downHandle, 'shop', 'e1', '1100')) === null);
    ok('and calls no replay another account', (await own.otherAccount(downHandle, 'shop', { ask: { line_account: '1100' } })) === false);
  });
  const closed = await standing({ 'lib/schema.js': { hasColumn: async () => true }, 'lib/books-store.js': { accounts: async () => { throw new Error('unavailable'); } } }, () => refusalFrom(() => own.sideFor(downHandle, 'shop', 'e1', '1100')));
  ok('an unavailable chart is an error, so nothing is claimed', !!closed);
}

async function bankTransfers() {
  console.log('lib/bank-transfers');
  const transfers = require(at('lib/bank-transfers.js'));
  const line = (ref, date, minor) => ({ ref, date, amount_minor: minor });
  const a = 'bank:' + 'a'.repeat(24) + '-1', b = 'bank:' + 'b'.repeat(24) + '-1';
  const pair = { from: '1100', to: '1101', out: line(a, '2026-12-01', 500), in: line(b, '2026-12-02', 500) };
  const short = Object.assign({}, pair, { in: line(b, '2026-12-02', 490) });
  ok('two sides that agree have no fault', transfers.pairFault(pair) === null);
  ok('one line cannot be both sides', /both sides/.test(transfers.pairFault(Object.assign({}, pair, { in: line(a, '2026-12-02', 500) }))));
  ok('amounts that differ are refused unless the fee is stated', !!transfers.pairFault(short) && transfers.pairFault(Object.assign({ fee_minor: 10 }, short), 'AUD') === null);
  ok('one side alone is refused unless it claims an entry already there', !!transfers.pairFault({ from: '1100', to: '1101', out: pair.out }) && transfers.pairFault({ from: '1100', to: '1101', out: pair.out, same_entry: 'e' }) === null);
  ok('a body with an unknown field is refused', !!(await refusalFrom(() => transfers.askOf({ currency: 'AUD', pairs: [pair], other: 1 }))));
  ok('a day that does not exist is refused before anything is read', !!(await refusalFrom(() => transfers.list(downHandle, 'shop', '2026-02-31', '2026-03-01', 'AUD'))));
  ok('a move in another money is refused and nothing is read', !!(await refusalFrom(() => transfers.accept({}, { currency: 'INR', pairs: [pair] }, { curOf: () => 'AUD', ctx: () => 'shop' }))));
}

(async () => {
  for (const run of [bankLineAccept, bankLogLines, actionBody, todoSuspense, correctTies, duesPeriods, ownTransfer, bankTransfers]) await run();
  console.log(failed ? failed + ' FAILED' : 'all passed');
  process.exitCode = failed ? 1 : 0;
})().catch((failure) => { console.log('FAIL threw: ' + (failure.stack || failure.message)); process.exitCode = 1; });
