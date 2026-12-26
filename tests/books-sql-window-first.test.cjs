/**
 * books-sql-window-first.test.cjs — MIS SPEED (offline): the window's entries are found FIRST, and an entry's lines are tested by account id, never by a ledger_account join per entry.
 * WHY: on a real Postgres (7 years, 14,058 entries) the old shapes read the shop's whole book: soldByDay joined ledger_account once per entry (14,080 of 19,471 page reads), and the GST EXISTS / NOT EXISTS in
 * taxedIncomeLines · taxedOnlyLines · taxEntryLines read every GST line of every year (385 ms for a quarter, against 12). The answers are unchanged (fuzzed old against new on a real Postgres: reversals, opening entries,
 * two currencies, role-less ledgers: 41 comparisons, 0 differ). This test keeps the SHAPE: a later edit that puts the correlated EXISTS or the per-entry join back fails here.
 * Run: node tests/books-sql-window-first.test.cjs
 */
'use strict';
const path = require('path');
process.env.DATABASE_URL = '';
const S = require(path.join(__dirname, '..', 'lib', 'books-store.js'));
let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name); } };
const E = '11111111-1111-4111-8111-111111111111';
const texts = {};
const db = { query: async (text) => { texts[text.slice(0, 60)] = text; return { rows: [] }; } };

(async () => {
  const sold = S.soldEntriesSql('$1', { from: '$2', to: '$3' });
  ok('the SOLD fragment resolves its account ids once (ids) and tests lines by id', /WITH ids AS/.test(sold) && /l\.account_id = ANY\(ids\.sold_ids\)/.test(sold));
  ok('the SOLD fragment does not join ledger_account per entry', !/JOIN ledger_account/.test(sold));
  ok('the SOLD fragment still finds the window first (OFFSET 0) and each entry\'s lines by LATERAL', /OFFSET 0\) h/.test(sold) && /CROSS JOIN LATERAL/.test(sold));
  const shapes = [['taxedIncomeLines', () => S.taxedIncomeLines(db, E, '2026-10-01', '2026-12-31', 'gst_collected', ['sales'])],
    ['taxedOnlyLines', () => S.taxedOnlyLines(db, E, '2026-10-01', '2026-12-31', 'gst_paid', ['purchases'])],
    ['taxEntryLines', () => S.taxEntryLines(db, E, '2026-10-01', '2026-12-31', ['gst_payment'], { tax: ['gst_collected'], money: ['cash'] })]];
  for (const [name, call] of shapes) {
    Object.keys(texts).forEach((k) => delete texts[k]);
    await call();
    const text = Object.values(texts)[0] || '';
    ok(name + ': the window of entries first (OFFSET 0), their lines by ONE array read of the entry index', /OFFSET 0\)/.test(text) && /l\.entry_id = ANY\(ARRAY\(SELECT entry_id FROM win\)\)/.test(text));
    ok(name + ': no correlated EXISTS and no per-entry LATERAL over the shop\'s lines (RETURNS SPEED: on a book with no statistics yet each entry read every line, 15 s)', !/EXISTS \(SELECT 1 FROM journal_line/.test(text) && !/CROSS JOIN LATERAL/.test(text));
  }
  /* SPD-63: a one-row id list that is CROSS JOINed to lines is re-worked once PER LINE unless it is materialised (4,421 ms against 384 on 41,894 lines) */
  const plain = ['books-store.js', 'books-store-source-tax.js'].filter((file) => /\bids AS \(/.test(require('fs').readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8')));
  ok('every id list of the tax and day reads is MATERIALIZED', plain.length === 0);
  /* RETURNS SPEED: entryLines over a whole window (no page, no account, no party) reads its lines by one array read and joins the entry by its key */
  Object.keys(texts).forEach((k) => delete texts[k]);
  await S.entryLines(db, E, '2026-10-01', '2026-12-31', null, null);
  const whole = Object.values(texts)[0] || '';
  /* SPD-67: each line reads its entry by the key. A join of the lines to the window's own set (two materialised sets, no index) is walked lines x entries: that form must fail here. */
  const byKey = (text) => /FROM ln l JOIN LATERAL \(SELECT h\.\*[^]*?FROM journal_entry h [^]*?WHERE h\.entry_id = l\.entry_id OFFSET 0\) h ON true/.test(text) && !/JOIN win\b/.test(text);
  ok('entryLines (whole window): its lines by one array read, each line reads its entry by the key, never a join to the window set', /l\.entry_id = ANY\(ARRAY\(SELECT entry_id FROM win\)\)/.test(whole) && byKey(whole));
  ok('entryLines (whole window): no date test on the joined entry (it would restart the plan at the entry date index)', !/AND h\.posting_date >= \$2::date/.test(whole.slice(whole.indexOf('FROM ln l'))));
  Object.keys(texts).forEach((k) => delete texts[k]);
  await S.entryLines(db, E, '2026-10-01', '2026-12-31', null, null, { limit: 10 });
  const shapeOf = () => { const text = Object.values(texts)[0] || ''; return { text, body: text.slice(text.indexOf('FROM ln l')) }; };
  ok('entryLines (a page): a window too, its ids first and their lines by one array read (ACC-645)', /l\.entry_id = ANY\(ARRAY\(SELECT entry_id FROM win\)\)/.test(shapeOf().text) && byKey(shapeOf().text) && !/AND h\.posting_date >= \$2::date/.test(shapeOf().body));
  for (const [name, account, party] of [['one account, no page', E, null], ['one party, no page (the statement)', null, E]]) {
    Object.keys(texts).forEach((k) => delete texts[k]);
    await S.entryLines(db, E, '2026-10-01', '2026-12-31', account, party);
    ok('entryLines (' + name + '): a window too, the account filter read once inside it', /h\.entry_id = ANY\(ARRAY\(SELECT q\.entry_id FROM journal_line q/.test(shapeOf().text) && /l\.entry_id = ANY\(ARRAY\(SELECT entry_id FROM win\)\)/.test(shapeOf().text));
  }
  /* SPD-67: a shop the database has not counted is believed to hold one row; a join from the shop's side is then walked row by row. Each entry's reversal is looked up per entry, on the entries of the range. */
  const perEntry = /FROM journal_entry h LEFT JOIN LATERAL \(SELECT x\.entry_no[^]*?x\.reverses_entry_id = h\.entry_id ORDER BY x\.created_at LIMIT 1\) rv ON true/;
  for (const [name, call] of [['ledgerLines (a range)', () => S.ledgerLines(db, E, '2026-10-01', '2026-12-31', null)], ['ledgerLines (one party)', () => S.ledgerLines(db, E, '2026-10-01', '2026-12-31', E)],
    ['entryLines', () => S.entryLines(db, E, '2026-10-01', '2026-12-31', null, null)], ['entryLinesOfEvents (the tax return)', () => require(path.join(__dirname, '..', 'lib', 'books-store-gstclass.js')).entryLinesOfEvents(db, E, '2026-10-01', '2026-12-31', ['purchase'])]]) {
    Object.keys(texts).forEach((k) => delete texts[k]);
    await call();
    const text = Object.values(texts)[0] || '';
    ok(name + ': the reversal of each entry is looked up per entry, never a list of every reversal joined to every line', perEntry.test(text) && !/DISTINCT ON \(x\.reverses_entry_id\)/.test(text));
  }
  for (const [name, party] of [['a range', null], ['one party', E]]) {
    Object.keys(texts).forEach((k) => delete texts[k]);
    await S.ledgerLines(db, E, '2026-10-01', '2026-12-31', party);
    const text = Object.values(texts)[0] || '';
    ok('ledgerLines (' + name + '): the entries first, their lines by one array read, each line reads its entry by the key', /OFFSET 0\)/.test(text) && /l\.entry_id = ANY\(ARRAY\(SELECT entry_id FROM win\)\)/.test(text) && byKey(text));
  }
  /* SPEED (laneSpeedBooks, 5 Dec): a payment posted from a bank line is matched through ONE small set read once (bank_pay); the table joined with 'pay:' || payment_id on its other side was scanned whole once per line (sit-grund, 6,710 lines: 1.4 of 2.3 s) */
  ok('entryLines (whole window): the bank payments are read once as bank_pay and the lines match them by hash', /WITH bank_pay AS MATERIALIZED \(SELECT payment_id, client_ref FROM books_payment WHERE entity_id = \$1 AND client_ref LIKE 'bank:%'\)/.test(whole) && /LEFT JOIN bank_pay pay ON h\.source_ref LIKE 'pay:%'/.test(whole));
  ok('entryLines (whole window): books_payment is never joined to each line', !/LEFT JOIN books_payment pay/.test(whole));
  Object.keys(texts).forEach((k) => delete texts[k]);
  await S.entryLines(db, E, '2026-10-01', '2026-12-31', null, null, { limit: 10 });
  ok('entryLines (a page): the same bank_pay set, not a per-line join', /LEFT JOIN bank_pay pay/.test(Object.values(texts)[0] || '') && !/LEFT JOIN books_payment pay/.test(Object.values(texts)[0] || ''));
  /* the returns of one cash view read the books' lines ONCE (books-credit-waits linesUpTo): 14.4 s to 2.7 s on the AU full-year shop, same answer */
  const CW = require(path.join(__dirname, '..', 'lib', 'books-credit-waits.js'));
  let reads = 0;
  const lined = { query: async () => { reads++; return { rows: [{ entry_id: 'a', posting_date: '2026-01-10', line_no: 1 }, { entry_id: 'b', posting_date: '2026-05-02', line_no: 1 }, { entry_id: 'c', posting_date: '2026-11-20', line_no: 1 }] }; } };
  const kept = await CW.withKeptReads(lined, async () => [await CW.linesUpTo(lined, E, '2025-07-01', '2026-12-31'), await CW.linesUpTo(lined, E, '2025-07-01', '2026-06-30'), await CW.linesUpTo(lined, E, '2025-07-01', '2026-12-31')]);
  ok('withKeptReads: three returns of one view, ONE read of the books lines', reads === 1);
  ok('withKeptReads: a narrower return is cut from the kept read by posting day, in order', kept[0].length === 3 && kept[1].map((x) => x.entry_id).join() === 'a,b' && kept[2].length === 3);
  reads = 0;
  await CW.linesUpTo(lined, E, '2025-07-01', '2026-12-31'); await CW.linesUpTo(lined, E, '2025-07-01', '2026-06-30');
  ok('linesUpTo outside withKeptReads (a read after a write must see the write): every call reads', reads === 2);
  console.log('\n   ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
