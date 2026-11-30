'use strict';
/**
 * tests/readers-one-rule.test.cjs — DRIFT CLUSTERS bank_rec_log and books_access_grant (PM/drift/CLUSTERS-2026-11-28.md tier A): every reader of the table applies the ONE row-state rule or is listed here with the reason its difference is wanted.
 * OWNS      the one rule per table: a sign-off row is LIVE unless it was re-opened (lib/bank-rec-reopen LIVE) · a grant row is LIVE when not revoked and not past its end (lib/books-grant liveGrantSql), its state carried by stateColumnsSql for the JS verdict (verdictOf / liveAmong), its end by endedSql
 * CALLED BY npm run guards (scripts/guards-list-4.cjs)
 * FLOW      every `FROM|JOIN <table>` in lib/ routes/ middleware/ ──▶ the rule token within the statement, or a listed reason ──▶ a reader that has neither fails
 * CARD      capability/patterns · PM/drift/CLUSTERS-2026-11-28.md
 * FAILS WHEN  a new query reads the table with its own row-state test (a second reader): use the one rule, or add the reader to WANTED with the reason its difference is intended. Never raise a count.
 */
const fs = require('fs'), path = require('path'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { console.error('FAIL ' + name + '\n  ' + e.message); process.exitCode = 1; } };

const filesIn = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesIn(dir + '/' + entry.name) : /\.js$/.test(entry.name) ? [dir + '/' + entry.name] : []));
const SOURCES = ['lib', 'routes', 'middleware'].filter((dir) => fs.existsSync(path.join(ROOT, dir))).flatMap(filesIn);
/** every reader of a table: { file, line, head (the first 70 characters after FROM|JOIN), body (the next 450 characters: the rest of the statement), near (900 before: the SELECT list that may carry the rule) } */
function readersOf(table, sources, read) {
  const re = new RegExp('\\b(?:FROM|JOIN)\\s+' + table + '\\b', 'gi'), out = [];
  for (const file of sources) {
    const text = read(file); let m;
    while ((m = re.exec(text))) out.push({ file, line: text.slice(0, m.index).split('\n').length, head: text.slice(m.index, m.index + 70).replace(/\s+/g, ' '), body: text.slice(m.index, m.index + 450), near: text.slice(Math.max(0, m.index - 900), m.index + 450) });
  }
  return out;
}
const TABLES = {
  bank_rec_log: {
    rule: /\bLIVE\(|NOT_A_REOPEN/,
    wanted: [
      ["kind = 'statement' AND seq = $2", 'one sign-off fetched by its own number (lib/bank-rec-log read): a re-opened one is still the row asked for'],
      ["kind = 'statement' AND seq = ANY(", 'evidence columns laid on rows that already came from the live/history readers, matched by seq'],
      ["AND account_id = $2 AND kind = 'statement'", 'the Bank log is HISTORY: re-opened sign-offs are listed and told apart afterwards by Reopen.reopenedOf (bank4); the live ones are judged'],
      ["kind = 'mark' AND act = 'accept' AND EXISTS", 'marks (accept/undo/note), not sign-offs: a mark has no re-opened state'],
      ['FROM bank_rec_log m JOIN hit', 'marks, matched to the accepted line (not a sign-off)'],
      ["FROM bank_rec_log bm WHERE", 'marks: an accept with no later undo (not a sign-off)'],
      ["FROM bank_rec_log nx WHERE nx.entity_id = ", 'marks: the later accept or undo of the SAME line in the same account and file (bank-status LIVE_ACCEPT, the one definition of a live accept)'],
      ["FROM bank_rec_log m WHERE m.entity_id = s.entity_id", 'marks (an accept after a sign-off, FABLE-1130C-01 laterStatements): a mark has no re-opened state; the sign-off s beside it carries LIVE'],
      ["kind = 'mark' AND act = 'note' AND line_key", 'the re-open note itself (a mark): it IS the re-opened flag LIVE() reads'],
      ["kind = 'mark' AND act = 'note' AND line_key LIKE", 'the re-open notes of one account (a mark): the history Reopen.readOf reads'],
      ["AND kind = 'statement' AND seq = $3", 'one sign-off by number, to re-open it: the row asked for, whatever its state (it answers "already re-opened")'],
      ["FROM bank_rec_log WHERE entity_id = $1 AND kind = 'statement'), 0)", 'unsigned(): "marks since the newest statement" counts a statement of ANY state: a re-opened sign-off still means a statement was loaded; the exception is recorded by bank4 in tests/bank-rec-reopen.test.cjs (owner decision)'],
      ['FROM bank_rec_log ms JOIN journal_entry', 'the entries made after ONE already-chosen sign-off row (ms), joined by its own seq: the row was picked by a live reader'],
    ]
  },
  books_access_grant: {
    rule: /liveGrantSql|stateColumnsSql|endedSql|heldAnyGrantSql|isGrantParentSql|revoked_at IS NULL/,
    wanted: [
      ['FROM books_access_grant WHERE grantee_entity = $1::uuid AND grantor_entity = $2::uuid AND preset = $3 ORDER', 'rowFor: the latest grant row of the pair, carrying isGrantParentSql (the one edge SQL) and the database clock; pinned by tests/books-grant-list-gate-drift.test.cjs (the gate reads it, the verdict judges it)'],
      ['FROM books_access_grant WHERE grant_id = $1 AND grantor_entity = $2 AND preset = $3', 'the posting terms of one named grant (postingTermsOf): the grant is chosen by the verdict first, the terms are its own'],
      ['FROM books_access_grant WHERE grant_id = $1::uuid AND grantee_entity = $2::uuid', 'the day one named grant began (startOf): its own date'],
      ['FROM books_access_grant WHERE grant_id = $1\'', 'one named grant read inside the transaction that changes it (terms before and after): never a live test, the verdict ran first'],
      ['FROM books_access_grant WHERE false)', 'a typed NULL column (the UNION in list): reads no row'],
      ['FROM books_access_grant g WHERE g.grantor_entity = $1::uuid AND g.grantee_entity IN (i.ide', 'names of the people on entries already in the books (books-store namesOf): the firm that HELD a grant is still named on what it posted; the route was admitted by the live gate first'],
      ['FROM books_access_grant ORDER BY granted_at DESC LIMIT 200) g', 'the member\'s list shows every grant, ended ones too, and states each by stateColumnsSql + stateOf (UX-218)']
    ]
  }
};
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
for (const table of Object.keys(TABLES)) {
  const { rule, wanted } = TABLES[table];
  const unlisted = (readers) => readers.filter((reader) => !rule.test(reader.near) && !wanted.some(([start]) => reader.body.replace(/\s+/g, ' ').includes(start)));
  /* hostile fixtures: a reader with its own state test is caught; one with the rule, or a listed reason, is quiet */
  t(table + ' hostile: a reader with its own row-state test is caught', () => {
    const fake = { 'x.js': 'const q = `SELECT 1 FROM ' + table + ' t WHERE t.entity_id = $1 AND t.some_flag = true`;' };
    assert.strictEqual(unlisted(readersOf(table, ['x.js'], (file) => fake[file])).length, 1);
  });
  t(table + ' hostile: a reader that asks the one rule is quiet', () => {
    const token = rule.source.split('|')[0].replace(/\\b|\\\(|\\/g, '');
    const fake = { 'x.js': 'const q = `SELECT 1 FROM ' + table + ' t WHERE ${' + token + '(\'t\')}`;' };
    assert.strictEqual(unlisted(readersOf(table, ['x.js'], (file) => fake[file])).length, 0);
  });
  t(table + ': every reader in lib/routes/middleware applies the one rule or has a reason', () => {
    assert.deepStrictEqual(unlisted(readersOf(table, SOURCES, read)).map((r) => r.file + ':' + r.line + ' ' + r.head), []);
  });
  t(table + ': every listed reason still matches a reader (the list only shrinks)', () => {
    const bodies = readersOf(table, SOURCES, read).map((r) => r.body.replace(/\s+/g, ' '));
    assert.deepStrictEqual(wanted.filter(([start]) => !bodies.some((body) => body.includes(start))).map(([start]) => start), []);
  });
}
/* account_balance: readers agree (no row-state exists: a projection of dr/cr by period); its 33 routes differ only by their gate (a seat question: P-E, tests/dues-one-reader.test.cjs). One reader HOME: the books store (and its split-out SQL part) reads it; the practice roll-up asks the store's SQL texts (accountMonthRowsSql, currencyCountSql, roleNetSql) and names no table. A reader in any other file is a second reader. */
t('account_balance: read only by lib/books-store.js and its split-out part lib/books-store-sql.js (the one reader) ; the firm roll-up lib/books-practice.js asks them and reads none itself', () => {
  const files = [...new Set(readersOf('account_balance', SOURCES, read).map((r) => r.file))].sort();
  assert.deepStrictEqual(files, ['lib/books-store-sql.js', 'lib/books-store.js']);
});
console.log(process.exitCode ? 'readers-one-rule FAILED' : 'readers-one-rule ok (' + pass + ' checks)');
