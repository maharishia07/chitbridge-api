'use strict';
/**
 * tests/readers-one-rule.test.cjs — DRIFT CLUSTERS bank_rec_log and books_access_grant (PM/drift/CLUSTERS-2026-11-28.md tier A): every reader of the table applies the ONE row-state rule or is listed here with the reason its difference is wanted.
 * OWNS      the one rule per table: a sign-off row is LIVE unless it was re-opened (lib/bank-rec-reopen LIVE) · a grant row is LIVE when not revoked and not past its end (lib/books-grant liveGrantSql), its state carried by stateColumnsSql for the JS verdict (verdictOf / liveAmong), its end by endedSql
 * CALLED BY npm run guards (scripts/guards-list-4.cjs)
 * FLOW      every `FROM|JOIN <table>` in lib/ routes/ middleware/ ──▶ the rule token within the statement, or a listed reason ──▶ a reader that has neither fails
 * ALSO      one reader per FIGURE (laneIntegrityAll 4 Dec, REQ-TRUTH-CHIP step 2): the FIGURES section below reads docs/truth-figures.json (generated from the census) and fails when a function of lib/ routes/ middleware/ carries a registered figure's computing signature and is neither computes, reuses nor baseline in the register. It complements the per-TABLE rule: a table says HOW a row is read, a figure says WHO may compute a number the auditor sees on two screens.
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
      ['FROM bank_rec_log ms JOIN journal_entry', 'the entries made after ONE already-chosen sign-off row (ms), joined by its own seq: the row was picked by a live reader'],
      ["FROM bank_rec_log WHERE entity_id = $1 AND kind = 'rule'", 'payee rules (b949, kind rule): the newest row per key by seq, insert-only; a rule row is never a mark or a sign-off, so LIVE and the re-open flag do not apply (lib/bank-rec-log ruleRows*)'],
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
      ['JOIN books_access_grant g ON g.grant_id = l.grant_id AND g.grantor_entity = l.entity_id', 'the firm beside a lock-trail row (books-grant withFirms, W-RH1-P1-9): the grant the change WAS made under, named even when it has since ended (an audit trail); keyed on this shop'],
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

/* ---- FIGURES: one reader per money figure (docs/truth-figures.json, generated by toolset/figure-trace/make-register.cjs in the docs repo from the census toolset/drift/figures.registry.json) ----
   A function that carries a registered figure's signature must be COMPUTES or REUSES (the census) or on the figure's BASELINE (listed with owner and date; it only shrinks). A NEW function with the signature fails here.
   Not enforced: the register's sign words (INT-01). Not covered: readers in the web repo (browser-computed figures) and figures whose paths the trace could not all resolve (enumerated:false: the signature still guards, the list of readers is incomplete). */
const SCAN = require('../tools/truth-figures-scan.cjs');
const REGISTER = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'truth-figures.json'), 'utf8'));
const matchesOf = (figure, sources, readFile) => [...SCAN.functionsMatching(figure.reader_sig, sources, readFile).keys()];
const listedOf = (figure) => new Set([...figure.computes, ...figure.reuses, ...figure.excluded, ...figure.baseline.map((b) => b.ref)]);
const unregistered = (figure, sources, readFile) => matchesOf(figure, sources, readFile).filter((ref) => !listedOf(figure).has(ref));
const HOSTILE_FILES = {
  'lib/a.js': 'function one() {\n  return agedTotals(x);\n}\n',
  'lib/b.js': 'const two = (x) => {\n  return agedTotals(x);\n};\n',
  'lib/c.js': 'function old() {\n  return agedTotals(y);\n}\n',
  'lib/d.js': '// agedTotals( is only a word here\nfunction quiet() {\n  return 1;\n}\n'
};
const HOSTILE_FIGURE = { reader_sig: 'agedTotals\\(', computes: ['lib/a.js:one'], reuses: [], excluded: [], baseline: [{ ref: 'lib/c.js:old' }] };
t('figures hostile: a NEW function with a registered signature is caught; computes, baseline and a comment are quiet', () => {
  assert.deepStrictEqual(unregistered(HOSTILE_FIGURE, Object.keys(HOSTILE_FILES), (file) => HOSTILE_FILES[file]), ['lib/b.js:two']);
});
t('figures: the register is there, every figure has a signature that matches something and a census row', () => {
  assert.ok(REGISTER.figures.length >= 13, 'the register lists ' + REGISTER.figures.length + ' figures');
  assert.deepStrictEqual(REGISTER.figures.filter((f) => !f.reader_sig || !f.census || !matchesOf(f, SOURCES, read).length).map((f) => f.key), []);
});
for (const figure of REGISTER.figures) {
  t('figure ' + figure.key + ': every function with its signature is computes, reuses, excluded or baseline', () => {
    assert.deepStrictEqual(unregistered(figure, SOURCES, read), []);
  });
  t('figure ' + figure.key + ': every registered reader still exists and every excluded or baseline row still matches (the lists only shrink)', () => {
    const named = [...figure.computes, ...figure.reuses].filter((ref) => !SCAN.functionNamed(ref, SOURCES, read));
    const live = new Set(matchesOf(figure, SOURCES, read));
    assert.deepStrictEqual(named.concat(figure.excluded.filter((ref) => !live.has(ref)), figure.baseline.filter((b) => !live.has(b.ref)).map((b) => b.ref)), []);
  });
  t('figure ' + figure.key + ': each baseline row has an owner and a date', () => {
    assert.deepStrictEqual(figure.baseline.filter((b) => !b.owner || !/^\d{4}-\d\d-\d\d$/.test(b.since || '')).map((b) => b.ref), []);
  });
}
/* the as-at words a route handler can prove: "param:asOf" = the handler reads asOf (or the aged-at helper); "today only" = it reads no date, period or range */
const booksText = read('routes/books.js');
const handlerOf = (route) => {
  const tail = route.replace(/^GET \/api\/books/, ''), at = booksText.indexOf("router.get('" + tail + "'");
  if (at < 0) return null;
  const body = booksText.slice(at, booksText.indexOf('\nrouter.', at + 10));
  /* a route mounted with a named handler (duesRoute(false)) is what that handler does: follow it to its const, so moving a handler out of the route line does not hide its reads */
  const named = /\b(\w+Route)\(/.exec(body), from = named ? booksText.indexOf('const ' + named[1] + ' =') : -1;
  return from < 0 ? body : body + booksText.slice(from, booksText.indexOf('\nrouter.', from));
};
t('figures: an as-at word the register states for a /api/books route is what its handler does', () => {
  const wrong = [];
  for (const figure of REGISTER.figures) for (const fact of figure.facts) {
    const body = /^GET \/api\/books\//.test(fact.route) ? handlerOf(fact.route) : null;
    if (!body) continue;
    const readsAsOf = /query\.asOf|agedAt\(/.test(body);
    if (fact.asat === 'param:asOf' && !readsAsOf) wrong.push(figure.key + ' ' + fact.route + ' says asOf, the handler does not read it');
    if (/^today only/.test(fact.asat) && readsAsOf) wrong.push(figure.key + ' ' + fact.route + ' says today only, the handler reads asOf');
  }
  assert.deepStrictEqual(wrong, []);
});
/* ---- SIGN (INT-01): the register says, per route reader, whether the amount it answers for what is OWED is positive or negative. The data shapes do not change; the convention is explicit.
   owed_positive = the size of what is owed, positive · owed_negative = a debt we owe is negative (a credit-side net) · natural = debit positive, credit negative, as the books carry it.
   Enforced: every fact states one of the three; a stated source pin is still in the file that makes the sign; a stated fixture field, read from stored real answers (a shop that owes a supplier INR 2,900.00: tests/fixtures/truth-sign-in-circle5.json; a shop four customers owe AED 2,882.43: tests/fixtures/truth-sign-ae-customers.json), has the sign the register says.
   Not enforced: a route with no pin and no fixture field (the register says so by leaving them out). */
const SIGNS = ['owed_positive', 'owed_negative', 'natural'];
const fixtureNamed = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', file), 'utf8'));
const SIGN_FIXTURES = { supplier: fixtureNamed('truth-sign-in-circle5.json'), customer: fixtureNamed('truth-sign-ae-customers.json') };
/** "crm.parties[party_no=P-00001].dues.balance_minor" -> the value in the fixture (undefined when a step is missing) */
const valueAt = (root, route) => route.split('.').reduce((node, step) => {
  if (node === undefined || node === null) return undefined;
  const keyed = /^(\w+)\[(\w+)=([^\]]+)\]$/.exec(step);
  return keyed ? (node[keyed[1]] || []).find((item) => String(item[keyed[2]]) === keyed[3]) : node[step];
}, root);
const signOk = (sign, value) => (sign === 'owed_positive' ? value > 0 : sign === 'owed_negative' ? value < 0 : true);
t('sign hostile: a stated sign that contradicts the fixture value is caught; the matching one is quiet', () => {
  const fixture = { a: { rows: [{ code: '2100', net_minor: -290000 }] } };
  assert.strictEqual(signOk('owed_positive', valueAt(fixture, 'a.rows[code=2100].net_minor')), false);
  assert.strictEqual(signOk('owed_negative', valueAt(fixture, 'a.rows[code=2100].net_minor')), true);
  assert.strictEqual(valueAt(fixture, 'a.rows[code=9999].net_minor'), undefined);
});
t('sign: every route reader of every figure states one of owed_positive, owed_negative, natural', () => {
  assert.deepStrictEqual(REGISTER.figures.flatMap((f) => f.facts.filter((x) => !SIGNS.includes(x.sign)).map((x) => f.key + ' ' + x.route + ' sign=' + x.sign)), []);
});
t('sign: each source pin is still in its file (a change of the line that makes the sign needs a review of the register)', () => {
  const lost = [];
  for (const figure of REGISTER.figures) for (const fact of figure.facts) if (fact.sign_pin && !read(fact.sign_pin.file).includes(fact.sign_pin.snippet)) lost.push(figure.key + ' ' + fact.route + ' pin gone from ' + fact.sign_pin.file);
  assert.deepStrictEqual(lost, []);
});
t('sign: each stated fixture field has the sign the register says (real answers: a shop that owes a supplier, a shop customers owe)', () => {
  const wrong = [];
  for (const figure of REGISTER.figures) for (const fact of figure.facts) {
    if (!fact.sign_field) continue;
    const value = valueAt(SIGN_FIXTURES[fact.sign_fixture || 'supplier'], fact.sign_field);
    if (typeof value !== 'number' || !signOk(fact.sign, value)) wrong.push(figure.key + ' ' + fact.route + ' ' + fact.sign_field + ' = ' + value + ' is not ' + fact.sign);
  }
  assert.deepStrictEqual(wrong, []);
});
/* ---- CLASSES and BODY-LEVEL BANS (SPEC-FIGURES section 5, laneIntegrityAll PR 1) ----
   Every computes ref of the register is ENGINE (the one helper), CALLER (relays it), COPY (own arithmetic of the same figure) or CHECK (a deliberate second reader held by a named stored test); none may be unclassified.
   The ratchet: the COPY count per figure never rises above its committed number below, and a number above the real count must be lowered (it only falls; target 0). A CHECK names a stored test that exists.
   The body-level ban: the raw forms of the balance arithmetic (opening + Dr - Cr, a SQL SUM of dr/cr minor, a debit less credit difference) appear only in the files listed with their class and reason; a new file with the form fails, a listed file that no longer has it fails (the list only shrinks), and a renamed copy is caught because the ban reads the arithmetic, not the name.
   Limit: the ban covers the balance family only; the due-date, role, name and sign facts get their bans with their own fold PRs. */
const COPY_MAX = { 'past.due': 1, 'past.due.over60': 1 }; /* 18 Dec: financeRead and till readDues folded (api#1930): customer.owes 1 -> 0, customers.total 2 -> 0, payables.total 1 -> 0 */ /* books.balance, bas.1A, bas.1B, gst.payable are folded to 0 (api #1727). 25 -> 17 (5 Dec, Athi): readSide is a CHECK (its list total is the party-list side of controlOf, tests/dues-tb-control.test.cjs) and books-party-bills read is its own figure party.bills.gross; these are reclassified, not folded. 17 -> 6 (7 Dec): followTotal, partyNeeds, sumNeeds and lateReceivablesOf ask ONE fold (books-keyed-sum) and ONE rule (books-needs overdueByParty), tests/overdue-sums-identity.test.cjs; left: financeRead (cb-reports), till readDues (Counter), party-bills read overdue bands */
const copyMaxOf = (key) => COPY_MAX[key] || 0;
t('classes: no computes ref of any figure is unclassified', () => {
  assert.deepStrictEqual(REGISTER.figures.flatMap((f) => f.unclassified.map((ref) => f.key + ' ' + ref)), []);
});
t('classes: the COPY count per figure is never above its committed number, and a committed number above the real count is lowered (the ratchet only falls)', () => {
  const wrong = [];
  for (const figure of REGISTER.figures) {
    const have = figure.classes.COPY.length, max = copyMaxOf(figure.key);
    if (have > max) wrong.push(figure.key + ' has ' + have + ' COPY readers, the committed number is ' + max + ': fold it or classify it as CHECK with a stored test');
    if (have < max) wrong.push(figure.key + ' has ' + have + ' COPY readers, the committed number is ' + max + ': lower COPY_MAX (a fold landed)');
  }
  assert.deepStrictEqual(wrong, []);
});
t('classes: every CHECK names a stored test that exists', () => {
  assert.deepStrictEqual(REGISTER.figures.flatMap((f) => f.classes.CHECK.filter((c) => !c.test || !fs.existsSync(path.join(ROOT, c.test))).map((c) => f.key + ' ' + c.ref + ' test=' + c.test)), []);
});
const codeOnly = (text) => text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
const BODY_BANS = [
  { name: 'opening + sum Dr - sum Cr (the account closing formula)', pattern: /diffMinor\(\s*(?:\w+\.)?addMinor\([^,]*opening|opening\w*\s*\+\s*[\w.]*\b(?:dr|debit)\w*\s*-/,
    allowed: { 'lib/books-closing.js': 'ENGINE closingOf (RC5, the one per-account closing)', 'lib/bookpack.js': 'CHECK (books.balance): a sealed export with its own control totals, held by tests/bookpack-closing-differential.test.cjs' } },
  { name: 'a SQL SUM of dr_minor or cr_minor', pattern: /SUM\(\s*[A-Za-z_.]*(?:dr|cr)_minor/,
    allowed: { 'lib/books-store-source-tax.js': 'ENGINE: the AU G1 taxed-income read, moved out of books-store.js', 'lib/books-store.js': 'ENGINE: the shared SQL (pageSums)', 'lib/books-store-sql.js': 'ENGINE: the shared SQL fragments', 'lib/bank-status.js': 'CHECK candidate: MOVED_SQL (needs its test against closingAsAt before it may be called CHECK)', 'lib/books-card-clearing.js': 'another figure: the card clearing account', 'lib/books-store-gstclass.js': 'another figure: the GST classification',
      'lib/books-store-kind.js': 'another figure: the entry kind sums', 'lib/books-store-late.js': 'another figure: the late entries', 'lib/books-suspense.js': 'another figure: the suspense account', 'lib/offrail-itc.js': 'another figure: the off-rail ITC', 'lib/offer-books.js': 'another figure (offer.sales): the sales an offer trace tag (journal_line.offer_id) adds up to, MK-C' } },
  { name: 'a debit less credit difference', pattern: /(?:dr_minor|debit_minor)\s*-\s*[A-Za-z_.]*(?:cr_minor|credit_minor)/,
    allowed: { 'lib/bank-status.js': 'MOVED_SQL (see above)', 'lib/bank-project.js': 'ENGINE copy (chitbridge-engines bank-project): the bank ledger as it will read once the proposed lines are posted; batch upload asks it',
      'lib/bookpack.js': 'CHECK (see above)', 'lib/books-card-clearing.js': 'another figure', 'lib/books-practice.js': 'CHECK: the firm-wide bulk read (tests/practice-sums-differential.realstack.cjs)',
      'lib/books-store-gstclass.js': 'another figure', 'lib/books-store-sql.js': 'ENGINE: the shared SQL', 'lib/books-store.js': 'ENGINE: the shared SQL', 'lib/offrail-itc.js': 'another figure' } }
];
const banBreaches = (ban, sources, readFile) => {
  const has = sources.filter((file) => ban.pattern.test(codeOnly(readFile(file))));
  return { unlisted: has.filter((file) => !(file in ban.allowed)), gone: Object.keys(ban.allowed).filter((file) => !has.includes(file)) };
};
t('body ban hostile: a renamed copy of the balance formula in a new file is caught; a listed file and a comment are quiet', () => {
  const fake = { 'lib/zz-renamed.js': 'function whatever(a, b, c) {\n  return diffMinor(addMinor(a.opening_minor, b.dr), c.cr);\n}\n', 'lib/books-closing.js': 'const x = Ops.diffMinor(Ops.addMinor(lo.opening_minor, sums.dr, cur), sums.cr, cur);\n', 'lib/other.js': '// opening + dr - cr is only a word here\nfunction y() {\n  return 1;\n}\n' };
  const result = banBreaches(BODY_BANS[0], Object.keys(fake), (file) => fake[file]);
  assert.deepStrictEqual(result.unlisted, ['lib/zz-renamed.js']);
});
for (const ban of BODY_BANS) {
  t('body ban: ' + ban.name + ' appears only in the listed files, and every listed file still has it (the list only shrinks)', () => {
    const result = banBreaches(ban, SOURCES, read);
    assert.deepStrictEqual(result, { unlisted: [], gone: [] });
  });
}
console.log(process.exitCode ? 'readers-one-rule FAILED' : 'readers-one-rule ok (' + pass + ' checks)');
