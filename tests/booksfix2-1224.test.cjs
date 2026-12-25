// @guard
'use strict';
/**
 * tests/booksfix2-1224.test.cjs — two findings of the 24 Dec 2026 walks (lane booksfix2-1224), each in both directions.
 * OWNS      (4) RETURNS PERIOD: GET /api/books/returns?period=2026-12&frequency=quarterly answered 2026-Q1 with no word. A period NAMED is that period, or a refusal
 *               (RETURN_PERIOD_UNKNOWN, the code the page already reads); no period named keeps the one default.
 *           (2) REVERSAL EVIDENCE: the BAS strip said "1 no receipt" for a reversal entry. A reversal is never a "no receipt" / "no file" gap of its own (the count's SQL and the
 *               row's chip read ONE rule: journal_entry.reverses_entry_id), and its chip lists the files of the entry it reverses; an ordinary entry with nothing behind it still counts.
 * CALLED BY scripts/guards.cjs, CI. Offline: a fake handle answers the reads.
 * TRACE     lib/books-return-notes.js (namedPeriod) · lib/books-period.js (choosePeriod) · lib/books-evidence.js (kindsOf, reversesOf, evidenceOf, attach)
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const path = require('path');
const API = path.join(__dirname, '..');
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: async () => ({ rows: [], rowCount: 0 }), withEntity: async (entity, fn) => fn({ query: async () => ({ rows: [], rowCount: 0 }) }) } };
const { choosePeriod } = require(path.join(API, 'lib', 'books-period'));
const Evidence = require(path.join(API, 'lib', 'books-evidence'));
let fail = 0;
const ok = (name, cond, info) => { if (!cond) fail++; console.log((cond ? '   ok   ' : '   FAIL ') + name + (cond || info === undefined ? '' : ' :: ' + JSON.stringify(info))); };
const refusalOf = (run) => { try { run(); return null; } catch (thrown) { return thrown; } };

/* ── (4) the walk's own ask: the quarterly table of an AU shop on 24 Dec 2026, asked for the MONTH 2026-12 ── */
const TODAY = '2026-12-24';
const quarter = (period, start, end) => ({ period, start, end, ended: end <= TODAY, closed: false });
const QUARTERS = [quarter('2026-Q1', '2026-07-01', '2026-09-30'), quarter('2026-Q2', '2026-10-01', '2026-12-31'), quarter('2027-Q3', '2027-01-01', '2027-03-31')];
const asked = refusalOf(() => choosePeriod(QUARTERS, { period: '2026-12', frequency: 'quarterly' }, null, TODAY));
ok('(4) a month asked of a quarterly table is refused: it answered 2026-Q1 before', !!asked && asked.code === 'RETURN_PERIOD_UNKNOWN' && asked.refused === true, asked && asked.message);
ok('(4) the refusal names the period that was asked and says nothing was read', !!asked && /^2026-12 is not one of this business's return periods, so no return was read for it\./.test(asked.message), asked && asked.message);
ok('(4) a period of the table is answered as asked', choosePeriod(QUARTERS, { period: '2026-Q2' }, null, TODAY).period === '2026-Q2' && choosePeriod(QUARTERS, { period: '2027-Q3' }, null, TODAY).period === '2027-Q3');
ok('(4) no period named: the one default (the earliest ended, unclosed period) stands', choosePeriod(QUARTERS, {}, null, TODAY).period === '2026-Q1' && choosePeriod(QUARTERS, { period: '' }, null, TODAY).period === '2026-Q1' && choosePeriod(QUARTERS, { period: '   ' }, null, TODAY).period === '2026-Q1');
ok('(4) a day asked still names its own period', choosePeriod(QUARTERS, {}, '2026-11-02', TODAY).period === '2026-Q2');
const hostile = refusalOf(() => choosePeriod(QUARTERS, { period: '<img src=x onerror=1>' }, null, TODAY));
ok('(4) an id that is not shaped like a period is refused and never said back', !!hostile && hostile.code === 'RETURN_PERIOD_UNKNOWN' && !/[<>=]/.test(hostile.message) && /^That period is not one/.test(hostile.message), hostile && hostile.message);
const twice = refusalOf(() => choosePeriod(QUARTERS, { period: ['2026-Q1', '2026-Q2'] }, null, TODAY));
ok('(4) two periods in one ask are refused (never the first, never the default)', !!twice && twice.code === 'RETURN_PERIOD_UNKNOWN');
const near = refusalOf(() => choosePeriod(QUARTERS, { period: '2026-q1' }, null, TODAY));
ok('(4) a near miss (2026-q1) is refused: an id is matched exactly', !!near && near.code === 'RETURN_PERIOD_UNKNOWN');

/* ── (2) a reversal and the evidence states ── */
const src = require('fs').readFileSync(path.join(API, 'lib', 'books-evidence.js'), 'utf8');
ok('(2) the no-receipt count leaves a reversal out', /nodoc: `\$\{NOT_OPENING\} AND \$\{NOT_REVERSAL\} AND /.test(src) && src.includes("const NOT_REVERSAL = 'je.reverses_entry_id IS NULL';"));
ok('(2) the no-file count leaves a reversal out', /none: `\$\{NOT_OPENING\} AND \$\{NOT_REVERSAL\} AND /.test(src));
ok('(2) the ask counts (no tax invoice, open query) are not narrowed: a query on a reversal is still an ask', !/flag: [^,\n]*NOT_REVERSAL/.test(src) && !/query: [^,\n]*NOT_REVERSAL/.test(src) && !/needs: [^\n]*NOT_REVERSAL/.test(src));

(async () => {
  const storage = require(path.join(API, 'lib', 'storage'));
  const asks = [];
  /* the receipt sits on the ORIGINAL manual journal (e-orig); the reversal (e-rev) and a second, bare journal (e-bare) hold nothing of their own */
  storage.listForChits = async () => [];
  storage.listForEntries = async (ids) => { asks.push(ids.slice().sort()); return ids.includes('e-orig') ? [{ entry_id: 'e-orig', id: 'f1', name: 'receipt.pdf', mime: 'application/pdf', size: 10 }] : []; };
  storage.hasEntryColumns = async () => true;
  const handle = { query: async () => ({ rows: [] }) };
  const dayBook = (id, reverses, reversedBy) => ({ item: { entry_id: id, reverses_entry_id: reverses || null }, chit_id: null, ref: null, entry: { entry_id: id, event_type: reverses ? 'reversal' : 'manual', reverses_entry_id: reverses || null, reversed_by_id: reversedBy || null }, lines: [] });
  const items = [dayBook('e-orig', null, 'e-rev'), dayBook('e-rev', 'e-orig'), dayBook('e-bare'), dayBook('e-rev2', 'e-bare')];
  await Evidence.attach(handle, items, { flag: false });
  const [orig, rev, bare, rev2] = items.map((x) => x.item.evidence);
  ok('(2) the reversal says it is one, and lists the receipt of the entry it reverses', rev.reversal === true && rev.count === 1 && rev.files[0].id === 'f1', rev);
  ok('(2) the original keeps its own receipt and is no reversal', orig.count === 1 && orig.reversal === undefined, orig);
  ok('(2) an ordinary journal with nothing behind it is still a gap (no key, no file, no document)', bare.reversal === undefined && bare.count === 0 && bare.doc === null, bare);
  ok('(2) the reversal of an entry with no receipt holds none either, and is still marked a reversal (the gap is counted once, on the original)', rev2.reversal === true && rev2.count === 0, rev2);
  ok('(2) ONE read of the entry files for the page, the reversed entries asked in it', asks.length === 1 && ['e-bare', 'e-orig', 'e-rev', 'e-rev2'].every((id) => asks[0].includes(id)), asks);
  /* the ledger's shape: the line itself carries reverses_entry_id (no `entry`) */
  const ledger = [{ item: { entry_id: 'e-rev', reverses_entry_id: 'e-orig' }, chit_id: null, ref: null }, { item: { entry_id: 'e-bare', reverses_entry_id: null }, chit_id: null, ref: null }];
  await Evidence.attach(handle, ledger, { flag: false });
  ok('(2) a ledger line of a reversal reads the same rule', ledger[0].item.evidence.reversal === true && ledger[0].item.evidence.count === 1 && ledger[1].item.evidence.reversal === undefined);
  /* (4b) cb-critic: periodDue feeds STORED closed-period ids into taxReturn. An id the shop's table no longer lists (books start or registration day moved) is one period with no due; it never ends the whole list */
  const periods = require(path.join(API, 'lib', 'books-period')), cash = require(path.join(API, 'lib', 'books-cashflow-return')), books = require(path.join(API, 'lib', 'books')), heads = require(path.join(API, 'lib', 'books-remit-heads'));
  const kept = { closeSpan: periods.closeSpan, taxReturn: periods.taxReturn, closed: cash.closedReturnsOf, held: cash.heldQuery, packOf: books.packOf };
  let thrown = Object.assign(new Error('2025-Q9 is not one of this business\'s return periods'), { code: 'RETURN_PERIOD_UNKNOWN', refused: true });
  Object.assign(periods, { closeSpan: () => ({ key: 'k', label: 'l' }), taxReturn: async () => { throw thrown; } });
  Object.assign(cash, { closedReturnsOf: async () => ['2025-Q9', '2025-Q8'], heldQuery: async () => ({}) }); books.packOf = () => ({ currency: 'AUD', payHeads: ['gst'] });
  const one = await heads.periodDue({}, 'ent', {}, '2025-Q9');
  ok('(4b) a stored period the table no longer lists is answered { ok: false, why } with the refusal words', one.ok === false && /not one of this business/.test(one.why || ''), one);
  const list = await heads.lodgedCandidates({}, 'ent', {}).then((rows) => rows, (failure) => ({ threw: failure.message }));
  ok('(4b) the lodged list skips such periods and still answers (it used to read another period in silence; a throw would end bankPayment)', Array.isArray(list) && list.length === 0, list);
  thrown = new Error('db down');
  const other = await heads.periodDue({}, 'ent', {}, '2025-Q9').then(() => null, (failure) => failure.message);
  ok('(4b) any other failure is still thrown, never swallowed as an unknown period', other === 'db down', other);
  Object.assign(periods, { closeSpan: kept.closeSpan, taxReturn: kept.taxReturn }); Object.assign(cash, { closedReturnsOf: kept.closed, heldQuery: kept.held }); books.packOf = kept.packOf;
  console.log(fail ? 'booksfix2-1224: FAILED ' + fail : 'booksfix2-1224: all ok');
  process.exitCode = fail ? 1 : 0;
})();
