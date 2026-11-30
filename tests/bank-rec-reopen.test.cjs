#!/usr/bin/env node
/**
 * tests/bank-rec-reopen.test.cjs - RE-OPEN A BANK SIGN-OFF (lane reopen, 29 Nov 2026) + the LEGACY FLAG, no database.
 *
 * OWNS      the proof that: a reason is required (422) · the sign-off row is KEPT (no UPDATE/DELETE is ever sent; the re-open is one INSERT of a reserved-key note) · the history says who/when/why ·
 *           a re-opened month is no longer "signed" for EVERY reader (the stand-in applies the live-sign-off filter only where the reader's SQL carries it, so a reader without it fails here) ·
 *           re-signing the same statement after a re-open passes the "already signed" check, and still hits rule 4 (409 with a difference) · an earlier month is not re-opened while a later one is signed
 *           (409 BANK_SIGNOFF_NOT_LATEST) · the reserved key is refused on POST /bank/marks · the route is behind bankWriter (auditor/staff 403) · a sign-off stored with a difference reads
 *           "Signed with a difference of AUD 75 (before the rule)" from ONE reader.
 * CALLED BY CI (tests/*.test.cjs).   CARD  16-finance/bank-reconciliation-and-bank-rail
 * Run: node tests/bank-rec-reopen.test.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');
const HERE = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const schema = require(path.join(HERE, 'lib', 'schema'));
schema.hasTable = async () => true;
schema.hasColumn = async () => false;
const Log = require(path.join(HERE, 'lib', 'bank-rec-log'));
const Reopen = require(path.join(HERE, 'lib', 'bank-rec-reopen'));
const Signoff = require(path.join(HERE, 'lib', 'bank-rec-signoff'));

let passed = 0, failed = 0;
const check = (label, ok, info) => { if (ok) passed++; else { failed++; console.log('  FAIL  ' + label + (info === undefined ? '' : '\n        ' + JSON.stringify(info).slice(0, 400))); } };
const refusal = async (run) => { try { await run(); return null; } catch (err) { return err; } };

const SHOP = '11111111-1111-4111-8111-111111111111', BANK = '22222222-2222-4222-8222-222222222222', OWNER = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = { account_id: BANK, code: '1510', name: 'Bank', role: 'bank', is_group: false };
const sign = (seq, from, to, diff) => ({ entity_id: SHOP, account_id: BANK, kind: 'statement', seq: String(seq), period_from: from, period_to: to, difference_minor: String(diff || 0), closing_bank_minor: '100', closing_books_minor: '100', currency: 'AUD', file_hash: 'h', made_at: '2026-11-29T01:00:00Z' });

/** a stand-in for bank_rec_log: statements and notes as rows; the live-sign-off filter is applied ONLY when the reader's SQL carries it */
function standIn(statements) {
  const rows = statements.slice(), sent = [];
  const liveOnly = (sql, list) => (sql.includes("ro.line_key = 'reopen:'") ? list.filter((row) => !rows.some((n) => n.kind === 'mark' && n.line_key === 'reopen:' + row.seq)) : list);
  return {
    rows, sent,
    async query(sql, args) {
      sent.push(sql);
      if (/pg_advisory_xact_lock/.test(sql)) return { rows: [] };
      if (/^\s*INSERT INTO bank_rec_log/.test(sql)) {
        const row = { seq: String(rows.length + 1), kind: 'mark', line_key: args[2], act: 'note', note: args[3], made_by: args[4], made_at: '2026-11-29T02:00:00Z', entity_id: args[0], account_id: args[1] };
        rows.push(row); return { rows: [row] };
      }
      if (/FROM identities/.test(sql)) return { rows: [{ identity_id: OWNER, display_name: 'Owner Olive' }] };
      if (/kind = 'mark' AND act = 'note' AND line_key = \$2/.test(sql)) return { rows: rows.filter((n) => n.kind === 'mark' && n.line_key === args[1]) };
      if (/line_key LIKE 'reopen:%'/.test(sql)) return { rows: rows.filter((n) => n.kind === 'mark' && /^reopen:/.test(n.line_key || '')) };
      if (/b\.period_to > \$3::date/.test(sql)) return { rows: liveOnly(sql, rows.filter((s) => s.kind === 'statement' && (s.period_to > args[2] || (s.period_to === args[2] && Number(s.seq) > args[3])))).slice(-1) };
      if (/kind = 'statement' AND seq = \$3/.test(sql)) return { rows: rows.filter((s) => s.kind === 'statement' && s.seq === String(args[2])) };
      if (/DISTINCT account_id FROM bank_rec_log/.test(sql)) return { rows: liveOnly(sql, rows.filter((s) => s.kind === 'statement')).map((s) => ({ account_id: s.account_id })) };
      if (/DISTINCT ON \(c\.account_id\)/.test(sql)) return { rows: liveOnly(sql, rows.filter((s) => s.kind === 'statement')).map((s) => Object.assign({}, s)) };
      if (/file_hash = \$3/.test(sql)) return { rows: liveOnly(sql, rows.filter((s) => s.kind === 'statement' && s.file_hash === args[2])) };
      if (/kind = 'mark'/.test(sql)) return { rows: rows.filter((n) => n.kind === 'mark' && (!sql.includes("NOT LIKE 'reopen:%'") || !/^reopen:/.test(n.line_key || ''))) };
      if (/kind = 'statement'/.test(sql)) return { rows: liveOnly(sql, rows.filter((s) => s.kind === 'statement')) };
      return { rows: [] };
    }
  };
}

(async () => {
  for (const bad of [undefined, '', '  ', 'ab', 'x'.repeat(501)]) {
    const err = await refusal(() => Reopen.reopen(standIn([sign(1, '2026-10-01', '2026-10-31', 7500)]), SHOP, ACCOUNT, 1, bad, OWNER));
    check('a reason is required (3 to 500 characters), 422 in words: ' + JSON.stringify(String(bad).slice(0, 5)), err && err.code === 'REOPEN_REASON_REQUIRED' && err.status === 422, err && err.code);
  }
  /* the Banksia case: October signed with a 75.00 difference */
  const db = standIn([sign(1, '2026-10-01', '2026-10-31', 7500)]);
  const before = await Log.unexplained(db, SHOP);
  check('before: the month reads as signed, 75.00 unexplained', before.count === 1 && before.unexplained_minor === 7500, before);
  const made = await Reopen.reopen(db, SHOP, ACCOUNT, 1, 'signed before rule 4 with a 75.00 difference', OWNER);
  check('the re-open says who, when and why', made.reopened.by === OWNER && made.reopened.by_name === 'Owner Olive' && made.reopened.why === 'signed before rule 4 with a 75.00 difference' && !!made.reopened.at, made);
  check('NOTHING is deleted or updated: one INSERT of a reserved-key note, the sign-off row stays', !db.sent.some((sql) => /^\s*(UPDATE|DELETE)/i.test(sql)) && db.rows.filter((r) => r.kind === 'statement').length === 1 && db.rows[1].line_key === 'reopen:1' && db.rows[1].act === 'note', db.rows);
  const after = await Log.unexplained(db, SHOP);
  check('after: the month is NOT signed for the run reader (LATEST_SQL): nothing unexplained from it', after.count === 0, after);
  check('...nor for the any-signed reader (signedAccounts)', (await Log.signedAccounts(db, SHOP)).length === 0);
  const log = await Log.read(db, SHOP, ACCOUNT, null, null);
  check('statements[] (what the grid and every older web read) no longer holds the re-opened month', log.statements.length === 0, log.statements);
  check('the history keeps the sign-off whole, marked re-opened with who/when/why', log.reopened_statements.length === 1 && log.reopened_statements[0].seq === '1' && log.reopened_statements[0].difference_minor === 7500 && log.reopened_statements[0].reopened.why.startsWith('signed before rule 4') && log.reopened_statements[0].reopened.by_name === 'Owner Olive', log.reopened_statements);
  const gone = log.reopened_statements[0];
  check('bank4: an UNDONE sign-off carries NO status (not a reconciliation): status/why/apart/moved/books_now/stale all null, the signed facts kept', ['status', 'why', 'apart_now_minor', 'moved_minor', 'moved_signed_minor', 'books_now_minor', 'stale', 'earlier_untied_n', 'earlier_untied_minor'].every((k) => k in gone && gone[k] === null) && gone.difference_minor === 7500 && gone.closing_books_minor !== undefined, gone);
  check('the re-open row is not in marks[] (the page replays marks as statement lines)', log.marks.length === 0, log.marks);
  check('a second re-open is refused 409', (await refusal(() => Reopen.reopen(db, SHOP, ACCOUNT, 1, 'again please', OWNER))).code === 'BANK_SIGNOFF_ALREADY_REOPENED');
  check('re-signing the same statement after the re-open is not "already signed" (mustBeNew sees live rows only)', (await refusal(() => Signoff.mustBeNew(db, SHOP, ACCOUNT, '2026-10-01', '2026-10-31', 'h', [0, 100, 100, 0]))) === null);
  const resign = await refusal(() => Signoff.readStatement({ currency: 'AUD', period_from: '2026-10-01', period_to: '2026-10-31', opening_minor: 0, closing_bank_minor: 107500, closing_books_minor: 100000, difference_minor: 7500, unmatched_lines: 0, file_hash: 'a'.repeat(64) }, 'AUD', (v) => v));
  check('...and a re-sign with the 75.00 difference is refused 409 BANK_SIGNOFF_DIFFERENCE (rule 4)', resign && resign.code === 'BANK_SIGNOFF_DIFFERENCE' && resign.status === 409 && /A\$75\.00/.test(resign.message), resign && resign.message);
  check('unknown sign-off: 404', (await refusal(() => Reopen.reopen(db, SHOP, ACCOUNT, 99, 'no such one', OWNER))).status === 404);
  /* newest first */
  const two = standIn([sign(1, '2026-09-01', '2026-09-30'), sign(2, '2026-10-01', '2026-10-31')]);
  const early = await refusal(() => Reopen.reopen(two, SHOP, ACCOUNT, 1, 'September was wrong', OWNER));
  check('an earlier month is not re-opened while a later one is signed: 409 naming it', early && early.code === 'BANK_SIGNOFF_NOT_LATEST' && early.status === 409 && /2026-10-31/.test(early.message), early && early.message);
  await Reopen.reopen(two, SHOP, ACCOUNT, 2, 'October first', OWNER);
  check('latest first, then the earlier one can follow', !!(await Reopen.reopen(two, SHOP, ACCOUNT, 1, 'then September', OWNER)).reopened);
  /* the forged reserved key */
  const forged = await refusal(() => Log.appendMarks(standIn([]), SHOP, ACCOUNT, { marks: [{ act: 'note', key: 'reopen:1', text: 'sneaky' }] }, OWNER));
  check('POST /bank/marks refuses the reserved reopen: key', forged && forged.code === 'RESERVED_KEY', forged && forged.code);
  /* legacy flag */
  const words = 7500; /* the fact; the web composes the words in the shop's money format */
  check('legacy fact: the absolute difference in minor units', Reopen.legacyDifferenceOf({ difference_minor: '7500', currency: 'AUD' }) === words, Reopen.legacyDifferenceOf({ difference_minor: '7500', currency: 'AUD' }));
  check('...none for a clean sign-off', Reopen.legacyDifferenceOf({ difference_minor: 0, currency: 'AUD' }) === null && Reopen.legacyDifferenceOf({ difference_minor: '-7500' }) === 7500);
  const row = { account_id: BANK, currency: 'AUD', period_to: '2026-10-31', difference_minor: '7500', closing_bank_minor: '1', closing_books_minor: '1' };
  check('the bank grid line carries it', Log.asAtOf([row], '2026-10-31').accounts[0].legacy_difference_minor === words);
  check('the trial balance bank line carries the same words', Log.tbBankOf([row], [], '2026-10-31', [], [ACCOUNT], 'AUD')[0].legacy_difference_minor === words);
  check('the history of the re-opened sign-off still says it (reopened_statements)', log.reopened_statements[0].legacy_difference_minor === words, log.reopened_statements[0]);
  const live = await Log.read(standIn([sign(7, '2026-10-01', '2026-10-31', 7500)]), SHOP, ACCOUNT, null, null);
  check('a live sign-off with a difference carries legacy_difference_minor in statements[]', live.statements.length === 1 && live.statements[0].legacy_difference_minor === words, live.statements);
  /* guards: every reader of a signed statement carries LIVE (so undoing it fails here) */
  const src = (f) => fs.readFileSync(path.join(HERE, f), 'utf8');
  const unfiltered = src('lib/bank-rec-log.js').split('\n').concat(src('lib/bank-rec-signoff.js').split('\n'))
    .filter((l) => /kind = 'statement'/.test(l) && !/INSERT/.test(l) && !/LIVE\(/.test(l) && !/seq = \$3|seq = ANY|seq = \$2/.test(l)).map((l) => l.trim().slice(0, 100));
  check('every reader of kind=statement carries LIVE, except the history list in read() (shows every sign-off, re-opened ones marked) and the MAX(seq) of unsigned() (found: ' + unfiltered.length + ')', unfiltered.length === 2 && unfiltered.some((l) => /MAX\(seq\)/.test(l)), unfiltered);
  check('LATEST_SQL and NEWEST_ANY_SQL carry LIVE', Log.LATEST_SQL('$1').includes("ro.line_key = 'reopen:'") && Log.NEWEST_ANY_SQL('$1').includes("ro.line_key = 'reopen:'"));
  const route = src('routes/books.js');
  check('the re-open route is mounted on the books router and sits behind bankWriter (owner, in-house accountant; auditor and staff 403)', /bank-rec-reopen-route/.test(route) && /deps\.noKey, deps\.editor, deps\.bankWriter, deps\.on/.test(src('lib/bank-rec-reopen-route.js')));
  check('the contract carries the route', /'POST \/bank\/statements\/:seq\/reopen'/.test(src('lib/books-contract.js')));

  console.log('bank-rec-reopen: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
