/**
 * tests/bank-figure-parity.test.cjs - BANK HARD (the owner 29 Nov, bar 3): every door that answers "what does the bank statement leave unexplained" gives the SAME figure, on the same sign-off rows.
 * ONE READER: lib/bank-rec-log.unexplainedOf over the newest signed row of EACH account (LATEST_SQL). Doors compared: unexplained() (GET /bank/statement-files, To do), books-todo.addBankUnexplained,
 * books-practice.bankOf (the practice list and its health counts), the trial balance bank line (tbBankOf), the as-at line (asAtOf), and the Home Bank card (home-facts-bank.bankCard, the REAL function).
 * ROOT CAUSE it guards: the Home card read bankLog.latest() = ONE row (the newest period end of ANY account) and said "Nothing unexplained" while To do said A$5.00, once a second bank account carried a difference.
 * HAND-COMPUTED (AUD, today 29 Nov 2026): account A signed Oct 1-31, difference 0 (newest period end 2026-10-31); account B signed Sep 1-30, difference 500 (an old sign-off made before rule 4, 29 Nov).
 *   Every door: A 0, B 500, total 500 (A$5.00), one currency. Two-currency case: A 0 AUD, B 500 AUD, C 300 USD -> by currency [AUD 500, USD 300], never 800.
 *   Single account A alone with difference 0: every door says nothing unexplained. No sign-off in an unbroken run (count 0): the Home card keeps its own no-run words, never "Nothing unexplained".
 * Red on origin/develop (the card read latest() only: A$0 "Nothing unexplained"); green with the fix. Run: node tests/bank-figure-parity.test.cjs
 */
'use strict';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
const BL = require(API + '/lib/bank-rec-log'), BS = require(API + '/lib/books-store'), HF = require(API + '/lib/home-facts-bank'), PR = require(API + '/lib/books-practice'), TD = require(API + '/lib/books-todo');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const row = (account, to, diff, currency, seq) => ({ account_id: account, seq, period_to: to, difference_minor: diff, closing_bank_minor: 100000, closing_books_minor: 100000, currency: currency || 'AUD', made_at: '2026-11-29T01:00:00Z' });
const chart = [{ account_id: 'A', code: '1500', name: 'Main account', role: 'bank' }, { account_id: 'B', code: '1510', name: 'Savings', role: 'bank' }, { account_id: 'C', code: '1520', name: 'USD account', role: 'bank' }];
const helpers = { withEntity: async (e, fn) => fn({}), notProvisioned: () => false, toNumber: Number, plural: (n, a, b) => n + ' ' + (n === 1 ? a : b), notStarted: () => ({}) };

/** every door's answer on one set of LATEST_SQL rows: { door: [[currency, minor] ...] } sorted, so the doors compare as text */
async function doors(rows) {
  const by = (list) => list.map((x) => x.currency + ':' + x.unexplained_minor).sort().join(',');
  const wasLatest = BL.latest, wasUnsigned = BL.unsigned, wasUnexplained = BL.unexplained, wasAccounts = BS.accounts, wasSigned = BL.signedAccounts;
  const newest = rows.slice().sort((a, b) => String(b.period_to).localeCompare(String(a.period_to)) || b.seq - a.seq)[0] || null;
  BL.latest = async () => newest; BL.unsigned = async () => null; BS.accounts = async () => chart; BL.signedAccounts = async () => rows.map((r) => ({ account_id: r.account_id }));
  BL.unexplained = async () => Object.assign(BL.unexplainedOf(rows), { no_run: false, words: null });
  const out = {};
  try {
    const one = await BL.unexplained({}, 'e1');
    out.reader = by(one.by_currency);
    const todo = []; TD.addBankUnexplained((key, n, said, act, items) => todo.push(...items), one);
    out.todo = by(todo);
    out.practice = by(PR.bankOf({ accounts: rows.length, rows }).by_currency);
    /* the trial balance's bank line speaks of one day: each account asked on ITS OWN signed day, then summed per currency as the other doors do */
    const tbLines = rows.map((r) => BL.tbBankOf([r], [r], r.period_to, [], chart, 'AUD')).reduce((acc, list) => acc.concat(list), []).filter((l) => l.state === 'unexplained');
    const tbBy = new Map(); tbLines.forEach((l) => tbBy.set(l.currency, (tbBy.get(l.currency) || 0) + l.unexplained_minor));
    out.tb = by([...tbBy].map(([currency, unexplained_minor]) => ({ currency, unexplained_minor })));
    const card = await HF.bankCard({ entity: 'e1' }, helpers);
    out.home_lines = card.lines.slice(1).map((l) => (l.money ? l.money.currency + ':' + l.value : l.text)).sort().join(',');
    out.home = card.lines.slice(1).filter((l) => l.money).map((l) => l.money.currency + ':' + l.value).sort().join(',');
  } finally { BL.latest = wasLatest; BL.unsigned = wasUnsigned; BL.unexplained = wasUnexplained; BS.accounts = wasAccounts; BL.signedAccounts = wasSigned; }
  return out;
}
(async () => {
  const A = row('A', '2026-10-31', 0, 'AUD', 9), B = row('B', '2026-09-30', 500, 'AUD', 8), C = row('C', '2026-08-31', 300, 'USD', 7);
  let d = await doors([A, B]);
  ok('two accounts, B carries 500: reader, To do, practice, trial balance and the Home card all say AUD 500', ['reader', 'todo', 'practice', 'tb', 'home'].every((k) => d[k] === 'AUD:500'), JSON.stringify(d));
  d = await doors([A, B, C]);
  ok('two currencies: AUD 500 and USD 300 on every door, never 800', ['reader', 'todo', 'practice', 'tb', 'home'].every((k) => d[k] === 'AUD:500,USD:300'), JSON.stringify(d));
  d = await doors([A]);
  ok('one account tied: every door says nothing unexplained, the Home card in the Bank page words', d.reader === '' && d.todo === '' && d.practice === '' && d.tb === '' && d.home === '' && d.home_lines === 'Nothing unexplained', JSON.stringify(d));
  d = await doors([A, Object.assign(row('B', '2026-09-30', 0, 'AUD', 8))]);
  ok('two accounts both tied: nothing unexplained everywhere', d.reader === '' && d.home_lines === 'Nothing unexplained', JSON.stringify(d));
  const card = await (async () => { const was = [BL.latest, BL.unsigned, BL.unexplained, BS.accounts]; BL.latest = async () => A; BL.unsigned = async () => null; BS.accounts = async () => chart; BL.unexplained = async () => Object.assign(BL.unexplainedOf([A, B]), { no_run: false }); try { return await HF.bankCard({ entity: 'e1' }, helpers); } finally { [BL.latest, BL.unsigned, BL.unexplained, BS.accounts] = was; } })();
  ok('several accounts: the card carries no single row difference (null, never the newest account\'s alone)', card.figures.statement.difference_minor === null);
  const src = fs.readFileSync(API + '/lib/home-facts-bank.js', 'utf8');
  ok('the Home card reads unexplained() from bank-rec-log, the one rule', /bankLog\.unexplained\(/.test(src));
  console.log('\n' + (pass + fail) + ' checks, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
