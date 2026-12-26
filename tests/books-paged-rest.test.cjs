// @guard
/**
 * tests/books-paged-rest.test.cjs - ?page= MOVES THE ROWS, and a cut list says so (ACC-316 daybook · ledger · cheques, ACC-291 tax ledger; 14 Dec 2026).
 *
 * OWNS      the proof of lib/books-store.js pageAfterOf/entryPage (page N starts after the last entry of page N-1: the Day book and the Ledger returned page 1 for any page before), chequesPage (OFFSET, the whole count
 *           in the same statement, a page past the end asks again, never a wrong 0), and lib/tax-ledger-page.js rowsPageOf (only the `rows` list is paged; total is EVERY row of the month; next = page + 1 or null).
 * CALLED BY the test library (api T1). No database, no network: db.query is a stand-in that records each statement and its arguments.
 * RED MUTATIONS each check names: (a) pageAfterOf returning null -> `page 2 starts after the last entry of page 1` fails (the page-1 rows came back); (b) OFFSET left out of chequesPage -> the offset check fails;
 *           (c) rowsPageOf slicing without + 1 -> `limit+1 rows gives next` fails; (d) total = the page's length -> the total check fails.
 */
'use strict';
const assert = require('assert');
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = ''; process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const Store = require('../lib/books-store');
const { rowsPageOf, ROWS_MAX } = require('../lib/tax-ledger-page');

let n = 0;
const check = async (name, fn) => { try { await fn(); n++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); process.exitCode = 1; } };
const ENT = '11111111-1111-4111-8111-111111111111', ACC = '22222222-2222-4222-8222-222222222222';

/** a stand-in db: the lookup (row_number) answers `lookup`, every other statement answers `rows`; every statement and its args are kept */
const dbOf = (lookup, rows) => {
  const seen = [];
  return { seen, query: async (sql, args) => { seen.push({ sql, args }); return /row_number\(\)/.test(sql) ? { rows: lookup } : { rows: rows || [] }; } };
};
/** Postgres refuses a statement given a value that no $n names (42P18, seen on sit-grund 14 Dec: the Day book's page 2 answered 500), and one that names a $n it was not given: the numbers named must be exactly 1..args.length */
const namedExactly = (sql, count) => {
  const named = Array.from(new Set((sql.match(/\$\d+/g) || []).map((word) => Number(word.slice(1))))).sort((a, b) => a - b);
  return JSON.stringify(named) === JSON.stringify(Array.from({ length: count }, (_, i) => i + 1));
};
const entriesOf = (db) => db.seen.filter((s) => !/row_number\(\)/.test(s.sql));

(async () => {
  await check('page 2 starts after the last entry of page 1 (RED: pageAfterOf returns null)', async () => {
    const db = dbOf([{ posting_date: '2026-04-10', entry_no: 'SV/000003' }]);
    const got = await Store.entryPage(db, ENT, '2026-04-01', '2026-04-30', null, null, { limit: 3, page: 2 });
    const lookup = db.seen.find((s) => /row_number\(\)/.test(s.sql));
    assert.ok(lookup, 'page 2 asked for the cursor of the page before it');
    assert.strictEqual(lookup.args[lookup.args.length - 1], 3, 'it reads row number (page - 1) x limit = 3');
    assert.deepStrictEqual(got.after, { date: '2026-04-10', no: 'SV/000003' });
    const page = entriesOf(db)[0];
    assert.ok(page.args.includes('2026-04-10') && page.args.includes('SV/000003'), 'the page statement runs AFTER that cursor: ' + JSON.stringify(page.args));
    assert.ok(/\(p\.posting_date, p\.entry_no\) > /.test(page.sql), 'oldest first reads past the cursor');
  });
  await check('newest first (desc) reads the cursor in the same order and the page below it', async () => {
    const db = dbOf([{ posting_date: '2026-04-20', entry_no: 'SV/000009' }]);
    await Store.entryPage(db, ENT, '2026-04-01', '2026-04-30', null, null, { limit: 5, page: 3, desc: true });
    const lookup = db.seen.find((s) => /row_number\(\)/.test(s.sql));
    assert.ok(/ORDER BY p\.posting_date DESC, p\.entry_no DESC/.test(lookup.sql), 'the lookup orders as the page does');
    assert.strictEqual(lookup.args[lookup.args.length - 1], 10, 'row (3 - 1) x 5 = 10');
    assert.ok(/\(p\.posting_date, p\.entry_no\) < /.test(entriesOf(db)[0].sql));
  });
  await check('the page SQL part (lib/books-store-page.js) holds the maximum the store still exports, and a named set of entries is capped at it', () => {
    const Page = require('../lib/books-store-page')({ max: Store.PAGE_MAX, default: Store.PAGE_DEFAULT });
    assert.deepStrictEqual([Store.PAGE_MAX, Store.PAGE_DEFAULT], [500, 100]);
    const args = [];
    const fragment = Page.pageSql(args, { entries: Array.from({ length: Store.PAGE_MAX + 5 }, (_, i) => 'e' + i) }, null, null);
    assert.ok(/h\.entry_id = ANY\(\$1::uuid\[\]\)/.test(fragment) && args[0].length === Store.PAGE_MAX, 'the entries asked for are cut at the page maximum');
    assert.strictEqual(Page.directionOf({ desc: true }), ' DESC'); assert.strictEqual(Page.directionOf({}), '');
  });
  await check('every value sent is named in the statement, for each paged read (RED: the lookup sends the account and party values a Day book never names)', async () => {
    const PARTY = '33333333-3333-4333-8333-333333333333';
    const asks = [{ limit: 5, page: 2 }, { limit: 5, page: 3, desc: true }, { limit: 5, page: 2, noOpening: true }, { limit: 5 }, { limit: 5, after: { date: '2026-04-05', no: 'SV/000001' } }];
    let statements = 0;
    for (const [account, party] of [[null, null], [ACC, null], [null, PARTY], [ACC, PARTY]]) {
      for (const ask of asks) {
        const db = dbOf([{ posting_date: '2026-04-10', entry_no: 'SV/000003' }]);
        await Store.entryPage(db, ENT, '2026-04-01', '2026-04-30', account, party, ask);
        db.seen.forEach((sent) => { statements++; assert.ok(namedExactly(sent.sql, sent.args.length), 'sent ' + sent.args.length + ' values for ' + JSON.stringify([account, party, ask]) + ': ' + sent.sql.slice(0, 200)); });
      }
    }
    const cheques = dbOf([], []);
    await Store.chequesPage(cheques, ENT, false, 2, null, 4);
    cheques.seen.forEach((sent) => { statements++; assert.ok(namedExactly(sent.sql, sent.args.length), 'cheques: ' + sent.sql.slice(0, 200)); });
    assert.ok(statements >= 30,'the lookups were really read: ' + statements);
  });
  await check('page 1, a sent cursor (?after=) and a named set of entries need no lookup, and a sent cursor wins', async () => {
    for (const pg of [{ limit: 3, page: 1 }, { limit: 3 }, { limit: 3, page: 4, after: { date: '2026-04-05', no: 'SV/000001' } }]) {
      const db = dbOf([]);
      await Store.entryPage(db, ENT, '2026-04-01', '2026-04-30', null, null, pg);
      assert.ok(!db.seen.some((s) => /row_number\(\)/.test(s.sql)), 'no lookup for ' + JSON.stringify(pg));
    }
  });
  await check('the lookup reads the same account and party filter as the page (a ledger page 2 is that ledger\'s page 2)', async () => {
    const db = dbOf([{ posting_date: '2026-04-10', entry_no: 'SV/000003' }]);
    await Store.entryPage(db, ENT, '2026-04-01', '2026-04-30', ACC, null, { limit: 3, page: 2 });
    const lookup = db.seen.find((s) => /row_number\(\)/.test(s.sql));
    assert.ok(/p\.entry_id = ANY\(ARRAY\(SELECT q\.entry_id FROM journal_line q/.test(lookup.sql) && lookup.args[3] === ACC, 'the account filter is in the lookup, read once'); /* ACC-645 */
  });
  await check('a page past the end has a cursor of the last entry, so it is empty, never page 1; an empty range has none', async () => {
    const past = dbOf([{ posting_date: '2026-04-30', entry_no: 'SV/000042' }]);
    const got = await Store.entryPage(past, ENT, '2026-04-01', '2026-04-30', null, null, { limit: 3, page: 99 });
    assert.deepStrictEqual(got.after, { date: '2026-04-30', no: 'SV/000042' });
    assert.ok(/LEAST\(/.test(past.seen[0].sql), 'LEAST(offset, count): the last entry when the page is beyond the end');
    const none = await Store.entryPage(dbOf([]), ENT, '2026-04-01', '2026-04-30', null, null, { limit: 3, page: 2 });
    assert.strictEqual(none.after, null);
  });
  await check('chequesPage reads LIMIT and OFFSET, orders with a tie-break, carries the whole count and drops the helper column (RED: OFFSET left out)', async () => {
    const rows = [{ payment_id: 'p3', amount_minor: '300', total_rows: 7 }, { payment_id: 'p4', amount_minor: '400', total_rows: 7 }];
    const db = dbOf([], rows);
    const got = await Store.chequesPage(db, ENT, false, 2, null, 4);
    const sent = db.seen[0];
    assert.ok(/LIMIT \$3 OFFSET \$5/.test(sent.sql) && /c\.payment_id LIMIT/.test(sent.sql), 'LIMIT, OFFSET and the payment_id tie-break');
    assert.deepStrictEqual([sent.args[2], sent.args[4]], [2, 4]);
    assert.strictEqual(got.total, 7); assert.deepStrictEqual(got.rows.map((r) => Object.keys(r).sort()), [['amount_minor', 'payment_id'], ['amount_minor', 'payment_id']]);
    assert.deepStrictEqual(got.rows.map((r) => r.amount_minor), [300, 400]);
  });
  await check('chequesPage past the end asks for the count again, never a wrong 0; cheques() is page 1 and answers the plain list', async () => {
    let calls = 0;
    const db = { query: async (sql, args) => { calls++; return { rows: args[4] > 0 ? [] : [{ payment_id: 'p1', amount_minor: '5', total_rows: 3 }] }; } };
    const past = await Store.chequesPage(db, ENT, true, 2, null, 6);
    assert.strictEqual(past.rows.length, 0); assert.strictEqual(past.total, 3); assert.strictEqual(calls, 2);
    const plain = await Store.cheques({ query: async () => ({ rows: [{ payment_id: 'p1', amount_minor: '5', total_rows: 1 }] }) }, ENT, false, 200);
    assert.deepStrictEqual(plain, [{ payment_id: 'p1', amount_minor: 5 }]);
  });

  const month = (count) => Array.from({ length: count }, (_, i) => ({ chit_id: 'c' + (i + 1) }));
  await check('chequeListOf: one row per cheque with the engine\'s next steps, reminders from the same rows (the list moved out of the route unchanged)', async () => {
    const accounts = Store.accounts, items = Store.items;
    Store.accounts = async () => [{ role: 'debtors', account_id: 'a-debtors' }, { role: 'creditors', account_id: 'a-creditors' }];
    Store.items = async () => [];
    try {
      const rows = [
        { payment_id: 'p1', party_id: 'x1', direction: 'in', amount_minor: 500, currency: 'INR', cheque_no: '000123', cheque_date: '2026-12-20', received_at: '2026-12-10', status: null },
        { payment_id: 'p2', party_id: 'x2', direction: 'out', amount_minor: 900, currency: 'INR', reference: 'r', status: 'deposited' }
      ];
      const got = await require('../lib/books-cheques-list').chequeListOf({ query: async () => ({ rows: [] }) }, ENT, rows, { remind: { on: true, lead_days: 7 }, day: '2026-12-14' });
      assert.deepStrictEqual(got.list.map((r) => [r.payment_id, r.direction, r.amount_minor, r.status]), [['p1', 'in', 500, 'received'], ['p2', 'out', 900, 'deposited']]);
      assert.ok(got.list.every((r) => Array.isArray(r.next) && 'cheque_bank' in r && 'name' in r) && Array.isArray(got.pdc));
    } finally { Store.accounts = accounts; Store.items = items; }
  });
  await check('a page word that is not a number is never refused: page reads 1, a limit of 0 reads 1 (tax rows)', () => {
    const got = rowsPageOf(month(3), { limit: '0', page: 'abc' });
    assert.deepStrictEqual([got.page, got.limit, got.rows.length, got.total], [1, 1, 1, 3]);
  });
  await check('tax rows: limit+1 rows gives next, exactly limit gives null, total is every row (RED: slice without + 1, total = page length)', () => {
    const first = rowsPageOf(month(6), { limit: '5' });
    assert.deepStrictEqual([first.rows.length, first.total, first.page, first.limit, first.next], [5, 6, 1, 5, 2]);
    const exact = rowsPageOf(month(5), { limit: '5' });
    assert.deepStrictEqual([exact.rows.length, exact.total, exact.next], [5, 5, null]);
  });
  await check('tax rows: following next reaches every row once, in order; page 2 is the rest', () => {
    const all = month(11), seen = [];
    let query = { limit: '4' };
    for (let hop = 0; hop < 10; hop++) {
      const got = rowsPageOf(all, query);
      seen.push(...got.rows.map((r) => r.chit_id));
      assert.strictEqual(got.total, 11, 'total on every page');
      if (got.next == null) break;
      query = { limit: '4', page: String(got.next) };
    }
    assert.deepStrictEqual(seen, all.map((r) => r.chit_id));
  });
  await check('tax rows: nothing asked = ONE page of 200 that SAYS it was cut (total, next, limit); a month under 200 is whole, next null', () => {
    const big = rowsPageOf(month(ROWS_MAX + 30), {});
    assert.deepStrictEqual([big.rows.length, big.total, big.limit, big.next, big.page], [ROWS_MAX, ROWS_MAX + 30, ROWS_MAX, 2, 1]);
    const small = rowsPageOf(month(12), {});
    assert.deepStrictEqual([small.rows.length, small.total, small.next], [12, 12, null]);
    assert.deepStrictEqual(small.cap, {});
  });
  await check('tax rows: a limit past the maximum is the maximum and says capped; a page past the end is empty with the true total', () => {
    const over = rowsPageOf(month(ROWS_MAX + 1), { limit: '5000' });
    assert.strictEqual(over.limit, ROWS_MAX); assert.strictEqual(over.rows.length, ROWS_MAX); assert.strictEqual(over.cap.capped, true);
    const past = rowsPageOf(month(3), { limit: '2', page: '9' });
    assert.deepStrictEqual([past.rows.length, past.total, past.next], [0, 3, null]);
  });
  await check('the tax ledger route totals the WHOLE month: output, itc, net and count are read from the ledger, only `rows` from the page', () => {
    const text = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'tax.js'), 'utf8');
    const route = text.slice(text.indexOf("router.get('/ledger'"), text.indexOf('/* ACC-266 C5: a copy that fails'));
    assert.ok(/output: ledger\.output/.test(route) && /itc: ledger\.itc/.test(route) && /net: ledger\.net/.test(route) && /count: ledger\.count/.test(route), 'figures come from ledger');
    assert.ok(/rowsPageOf\(ledger\.rows, req\.query\)/.test(route) && /rows: paged\.rows\.map/.test(route), 'the page is of the rows list only');
    assert.ok(!/paged\.rows\.(reduce|filter)/.test(route), 'no figure is summed from the page');
  });
  console.log('\n' + n + ' checks');
})();
