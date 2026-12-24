// @type: unit
'use strict';
/**
 * tests/pg-date-string.test.cjs — a Postgres `date` column reaches the code as 'YYYY-MM-DD', never a JS Date (laneDateCol, 3 Dec 2026; api #1629 / GP-6).
 * node-pg builds a date at LOCAL midnight; String(thatDate).slice(0, 10) is "Thu Oct 01", which every YYYY-MM-DD reader dropped without a word.
 * ONE enforcer: db/index.js sets pg type 1082 to a text parser. TWO guards here:
 *   1. the parser is set (and a date through it is the text; a timestamp stays a moment).
 *   2. no `String(<x>).slice(0, 10)` in lib/ or routes/ unless <x> is on ALLOW below with the reason it is already a string.
 *      A row's date goes through books-engines.ymd. (A MOMENT, a timestamptz, is read by books-hooks.dayOf — never by this cut either.)
 * Run: node tests/pg-date-string.test.cjs   (add DUMP=1 to print every match, to build the list)
 * CARD      qa/offline-guards
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
let bad = 0;
const t = (what, fn) => { try { fn(); console.log('  ok  ' + what); } catch (e) { bad++; console.log('  FAIL ' + what + '\n      ' + e.message); } };

require('../db/index.js'); /* sets the parsers; opens no connection until the first query */
const pg = require('pg');
t('type 1082 (date) has a string parser: "2026-10-01" stays "2026-10-01"', () => {
  const parse = pg.types.getTypeParser(1082, 'text');
  assert.strictEqual(parse('2026-10-01'), '2026-10-01');
  assert.strictEqual(typeof parse('2026-10-31'), 'string');
});
t('...under any server zone: a date is not turned into a moment (TZ does not move it)', () => {
  const parse = pg.types.getTypeParser(1082, 'text');
  assert.strictEqual(parse('2026-10-31'), '2026-10-31');
  assert.ok(!(parse('2026-10-31') instanceof Date));
});
t('a naive timestamp (1114) is still a moment, read as UTC (M210 is untouched)', () => {
  const at = pg.types.getTypeParser(1114, 'text')('2026-10-31 23:30:00');
  assert.ok(at instanceof Date && at.toISOString() === '2026-10-31T23:30:00.000Z');
});

/* ── the static guard ── */
const ALLOW = [
  /* [file, the expression inside String( ), why it is already text] */
  ['lib/reg-au-v1020.js', "value == null ? '' : value", 'adopted engine v1.174.0 (never hand-edited): day_ reads a day the host passes as a YYYY-MM-DD string (the cash-basis credit-note reader) and answers null for anything else; no row Date reaches it'],
  ['lib/reg-au-v106.js', "value == null ? '' : value", 'adopted engine v1.127.0 (never hand-edited): day_ reads a day the host passes as a YYYY-MM-DD string (the cash documents and payments reader) and answers null for anything else; no row Date reaches it'],
  ['lib/reg-au-v105.js', "value == null ? '' : value", 'adopted engine v1.122.0 (never hand-edited): day_ reads a day the host passes as a YYYY-MM-DD string (claimIn) and answers null for anything else; no row Date reaches it'],
  ['lib/books-card-clearing.js', 'to', 'daysBetween(from, to): both are the shop-day strings the caller built (shop-clock / ymd), never a row Date'],
  ['lib/books-card-clearing.js', 'from', 'daysBetween(from, to): both are the shop-day strings the caller built (shop-clock / ymd), never a row Date'],
  ['lib/books-cashflow-return.js', "asOf || ''", 'asOf is the request day (a query/body string), parsed by the route before it gets here'],
  ['lib/books-engines.js', 'date', 'ymd() itself: the ONE reader; a Date is read by its calendar parts in the branch above this line'],
  ['lib/books-lock-note.js', 'docIso', 'ISO day strings the lock note was handed (ymd-ed by its caller)'],
  ['lib/books-lock-note.js', 'postedIso', 'ISO day strings the lock note was handed (ymd-ed by its caller)'],
  ['lib/books-manual-bill-tax.js', "given.bill.date || ''", 'a request body field: JSON gives a string, never a Date'],
  ['lib/books-pack-pin.js', "(opt && opt.from) || ''", 'a request option / body field (pack_from): JSON text, then SEMVER/day checks'],
  ['lib/books-pack-pin.js', "(body && body.pack_from) || ''", 'a request body field: JSON text, never a Date'],
  ['lib/books-pack-pin.js', 'day', 'versionOn(setting, day): day is the shop-clock day or the caller\'s asked day (text); row.from is JSON text'],
  ['lib/books-period-choices.js', 'today', 'today is shop-clock.today() text'],
  ['lib/books-practice.js', 'quarterStart', 'built by the quarter maths as text (addDays / ymd) in the lines above'],
  ['lib/books-year-reopen.js', 'ctx.range.end', 'ctx.range is the fiscal-year range from lib/period, built as YYYY-MM-DD text'],
  ['lib/books-year-reopen.js', 'ctx.range.start', 'ctx.range is the fiscal-year range from lib/period, built as YYYY-MM-DD text'],
  ['lib/credit-cap.js', 'moment || \'\'', 'dayOfMoment: the value is checked against /^\\d{4}-\\d{2}-\\d{2}$/ straight after; "Thu Oct 01" is refused, not misread (a moment is dayOf\'s job)'],
  ['lib/crm-followups.js', 'dayText', 'a date column is text now (db/index.js, pg type 1082), so this cut reads a day correctly; kept because the file is not touched by this PR (readability touch rule)'],
  ['lib/tax-copy.js', 'row.books_posting_date', 'a date column is text now (db/index.js, pg type 1082), so this cut reads a day correctly; kept because the file is not touched by this PR (readability touch rule)'],
  ['routes/chits.js', 'item.due_date', 'a date column is text now (db/index.js, pg type 1082), so this cut reads a day correctly; kept because the file is not touched by this PR (readability touch rule)'],
  ['lib/crm-followups.js', 'today', 'today is the shop\'s day text (shop-clock / dayOf), never a row'],
  ['lib/forms.js', 'order.invoice_date', 'order.invoice_date is read from the order\'s summary_json (JSON text), and the regex test on the same line guards it'],
  ['lib/forms.js', 'inst.signed_at', 'signed_at is JSON text stamped by the form signer (ISO string); not a pg column read'],
  ['lib/home-facts.js', 'lastCheck.at', 'the last check is a JSON fact written as an ISO string'],
  ['lib/readiness.js', 'gstinField.as_of', 'a profile field\'s as_of is an ISO string in business_json'],
  ['lib/receipt-lines.js', 'given', 'the typed receipt date, a request string (RECEIPT_DATE_AHEAD sentence)'],
  ['lib/rewards.js', 'item.at', 'KNOWN WRONG, not a date column: item.at is epoch milliseconds (rewards.js:473; the ISO text is item.atIso), so this prints 10 digits of the epoch. Pre-existing, queued for the rewards owner (cb-finance); not changed here'],
  ['lib/sheet.js', 'it.avail.as_of', 'an uploaded sheet cell: text from the file reader'],
  ['lib/supplies-contract.js', 'at', 'guarded by typeof at !== \'string\' on the line above'],
  ['lib/tax-return-docs.js', "(row && row.at) || ''", 'docDay: row.day (the shop calendar day, tax-copy ledgerFor sets it on every row) comes first; this is the fallback for an engine row built with an ISO string'],
  ['lib/tax-packs.js', 'asOf', 'guarded by !(asOf instanceof Date) on the same line: a Date is formatted, the rest is the caller\'s text']
];

const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name).split(path.sep).join('/')]));
const files = [...walk('lib'), ...walk('routes')].filter((f) => /\.(js|cjs)$/.test(f) && !/\.browser\.js$/.test(f)); /* the browser bundles are generated copies of the engines, not row readers */
const RE = /(?<![A-Za-z])String\(([^()]*(?:\([^()]*\))?[^()]*)\)\.slice\(0,\s*10\)/g;
const found = [];
for (const f of files) {
  fs.readFileSync(path.join(root, f), 'utf8').split('\n').forEach((line, i) => {
    let m; RE.lastIndex = 0;
    while ((m = RE.exec(line))) found.push({ f, expr: m[1].trim(), at: f + ':' + (i + 1) });
  });
}
if (process.env.DUMP) found.forEach((x) => console.log(x.f + '\t' + x.expr));

t('no String(<row date>).slice(0, 10) in lib/ or routes/ (use books-engines.ymd): every match is on the allowlist with its reason', () => {
  const allowed = (x) => ALLOW.some(([file, expr, why]) => file === x.f && expr === x.expr && why);
  const stray = found.filter((x) => !allowed(x));
  assert.deepStrictEqual(stray.map((x) => x.at + '  String(' + x.expr + ').slice(0, 10)'), [], 'a date column is text now, but a Date made in code, or a timestamp, still cuts to "Thu Oct 01": read it with ymd (a day) or books-hooks.dayOf (a moment), or add it to ALLOW with the reason it is already text');
});
t('the allowlist holds no dead entry (every row still matches a line)', () => {
  const live = (a) => found.some((x) => x.f === a[0] && x.expr === a[1]);
  assert.deepStrictEqual(ALLOW.filter((a) => !live(a)).map((a) => a[0] + ' ' + a[1]), []);
});
t('every allowlist row gives a reason', () => assert.ok(ALLOW.every((a) => a[2] && a[2].length > 15)));
console.log(bad ? bad + ' failed' : 'all passed');
process.exitCode = bad ? 1 : 0;
