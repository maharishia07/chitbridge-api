// @guard
/**
 * bank-closing-source.test.cjs - b922 (api area/bank-api-1202; REQ-STATEMENT-CLOSING section 6, cb-critic BUILD WITH CHANGES): how a signed closing was got, and the kept file's own closing.
 * HAND CASES (AUD, R5 cafe shape, minor units):
 *   1 a sign-off with no closing_typed (an older web) signs as before: no closing_source column in the INSERT, nothing stored, no extra read.
 *   2 closing_typed true, column present: stored 'typed' (the INSERT carries closing_source and the value last).
 *   3 closing_typed true, column ABSENT (before b922): refused in words, BOOKS_NOT_MIGRATED, nothing stored.
 *   4 closing_typed false, the kept file says 2,121,250 and the sign-off says 2,121,250: stored 'file'.
 *   5 closing_typed false, the kept file says 2,149,100 and the sign-off says 2,121,250 (the R5 q2 closing): refused 409 BANK_SIGNOFF_CLOSING_DIFFERS, nothing stored.
 *   6 closing_typed false, the kept file has NO stored closing (kept before b922): "cannot tell": signs, source NOT 'file' (nothing stored).
 *   7 closing_typed that is not a boolean: refused. 8 statement-file validate: closing_minor must be a whole number; absent = null, never 0.
 * Break check: make closingSourceOf return 'file' without comparing, and case 5 fails; return 'file' for a null kept closing and case 6 fails.
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const path = require('path'), assert = require('assert');
const HERE = path.join(__dirname, '..');
const lib = (n) => require(path.join(HERE, 'lib', n + '.js'));
const BRL = lib('bank-rec-log'), B = lib('books'), schema = lib('schema'), store = lib('books-store'), File = lib('bank-statement-file');
lib('books-suspense').caveatAsAt = async () => null; /* control g (bank flow v2): this fake book parks nothing in Suspense, so the sign-off's gate reads nothing */
const E = { SHOP: '11111111-1111-4111-8111-111111111111', ACC: '22222222-2222-4222-8222-222222222222' };
const ACCOUNT = { account_id: E.ACC, code: '1510', name: 'Bank', role: 'bank', is_group: false };
const SETTING = { entity_id: E.SHOP, enabled: true, walkin_grain: 'day', fy_start_month: 1, functional_currency: 'AUD', country: 'AU', pack_version: '1', timezone: 'Australia/Sydney' };
let columns = true; /* does the database have the b922 columns */
schema.hasTable = async () => true; schema.hasColumn = async () => columns;
B.settingOf = async () => SETTING;
B.ledgerCtx = async () => ({ s: SETTING, pack: B.packOf(SETTING), chart: [ACCOUNT] });
B.trialBalance = async () => ({ rows: [{ code: '1510', debit_minor: 2121250, credit_minor: 0 }] });
lib('books-closing').closingAsAt = async () => 2121250;
store.periods = async (db, e, fy) => [{ fiscal_year: fy, period: 0, status: 'open' }];
const rows = []; let keptClosing = { closing_minor: 2149100 }, fileReads = 0; let twoFiles = false; const lookups = [], FULL = (c) => c.repeat(64);
const db = { async query(sql, args) {
  if (/^\s*INSERT INTO bank_rec_log/.test(sql)) { rows.push({ args, sql }); return { rows: [{ seq: String(rows.length), kind: 'statement', period_to: args[4], tied: true }] }; }
  if (/FROM bank_statement_file WHERE entity_id = \$1 AND account_id = \$2 AND sha256 (=|LIKE) \$3/.test(sql)) { fileReads++; lookups.push(sql); if (twoFiles && /LIKE/.test(sql)) return { rows: [{ closing_minor: 2149100 }, { closing_minor: 2121250 }] }; return { rows: keptClosing ? [keptClosing] : [] }; }
  if (/FROM bank_rec_log WHERE .* file_hash = \$3/.test(sql)) return { rows: [] };
  if (/FROM identities/.test(sql)) return { rows: [] };
  if (/FROM information_schema|pg_/.test(sql)) return { rows: [] };
  if (/json_agg\(x\) FROM \(SELECT f\.account_id/.test(sql)) return { rows: [{ files: [], signed: [] }] }; /* the sign-off reads the other kept statements: none here */
  throw new Error('unexpected: ' + sql.slice(0, 90));
} };
const sheet = { period_from: '2026-10-01', period_to: '2026-11-28', opening_minor: 2082250, closing_bank_minor: 2121250, closing_books_minor: 2121250, difference_minor: 0, currency: 'AUD', file_hash: 'abc123' };
const sign = (over) => BRL.appendStatement(db, E.SHOP, ACCOUNT, 'AUD', Object.assign({}, sheet, over || {}), E.SHOP);
const refused = async (fn) => { try { await fn(); return null; } catch (err) { return err; } };
let n = 0; const ok = async (what, fn) => { await fn(); n++; console.log('  ok  ' + what); };
(async () => {
  await ok('1 an older web (no closing_typed): signs as before, no closing_source in the INSERT, no read of the kept file', async () => {
    await sign({ file_hash: 'older' });
    assert.ok(!/closing_source/.test(rows[0].sql.split('VALUES')[0]), rows[0].sql); assert.strictEqual(fileReads, 0);
  });
  await ok('2 closing_typed true: stored typed', async () => {
    await sign({ file_hash: 'typed1', closing_typed: true });
    const row = rows[rows.length - 1]; assert.ok(/closing_source\)/.test(row.sql.split('VALUES')[0]), row.sql); assert.strictEqual(row.args[row.args.length - 1], 'typed');
  });
  await ok('3 closing_typed true before b922: refused in words, nothing stored', async () => {
    columns = false; const before = rows.length;
    const err = await refused(() => sign({ file_hash: 'typed2', closing_typed: true }));
    assert.ok(err && err.code === 'BOOKS_NOT_MIGRATED' && err.status === 503, err && err.code); assert.strictEqual(rows.length, before); columns = true;
  });
  await ok('4 the kept file closes at 2,121,250 and 2,121,250 is signed: stored file', async () => {
    keptClosing = { closing_minor: 2121250 }; await sign({ file_hash: 'file1', file_sha256: FULL('a'), closing_typed: false });
    const row = rows[rows.length - 1]; assert.ok(/closing_source\)/.test(row.sql.split('VALUES')[0]), row.sql); assert.strictEqual(row.args[row.args.length - 1], 'file'); assert.strictEqual(fileReads, 1);
  });
  await ok('5 the kept file closes at 2,149,100 and 2,121,250 is signed: refused 409 BANK_SIGNOFF_CLOSING_DIFFERS, nothing stored', async () => {
    keptClosing = { closing_minor: 2149100 }; const before = rows.length;
    const err = await refused(() => sign({ file_hash: 'file2', file_sha256: FULL('b'), closing_typed: false }));
    assert.ok(err && err.code === 'BANK_SIGNOFF_CLOSING_DIFFERS' && err.status === 409, err && (err.code || err.message)); assert.strictEqual(rows.length, before);
    assert.ok(/21,491\.00|21491\.00|21,212\.50|21212\.50/.test(err.message), err.message);
  });
  await ok('6 the kept file has no stored closing (kept before b922): signs, source is not file', async () => {
    keptClosing = { closing_minor: null }; const before = rows.length;
    await sign({ file_hash: 'file3', file_sha256: FULL('c'), closing_typed: false });
    assert.strictEqual(rows.length, before + 1); assert.ok(!/closing_source/.test(rows[rows.length - 1].sql.split('VALUES')[0]));
  });
  await ok('7 closing_typed that is not a boolean is refused', async () => {
    const err = await refused(() => sign({ file_hash: 'bad', closing_typed: 'yes' })); assert.ok(err && /true or false/.test(err.message), err && err.message);
  });
  /* errcap 17 Dec: BANK_SIGNOFF_CLOSING_DIFFERS never fired because the check hung on closing_typed (omitted = skipped) and on a 64-char hash the page does not send */
  await ok('9 NO closing_typed, the kept file closes at 2,149,100, 2,121,250 is signed: refused 409 BANK_SIGNOFF_CLOSING_DIFFERS, nothing stored', async () => {
    keptClosing = { closing_minor: 2149100 }; const before = rows.length;
    const err = await refused(() => sign({ file_hash: 'f9', file_sha256: FULL('d') }));
    assert.ok(err && err.code === 'BANK_SIGNOFF_CLOSING_DIFFERS' && err.status === 409, err && (err.code || err.message)); assert.strictEqual(rows.length, before);
  });
  await ok('10 NO closing_typed, the kept file closes at the signed figure: signs, closing_source is NOT recorded (the request did not say)', async () => {
    keptClosing = { closing_minor: 2121250 }; const before = rows.length;
    await sign({ file_hash: 'f10', file_sha256: FULL('e') });
    assert.strictEqual(rows.length, before + 1); assert.ok(!/closing_source/.test(rows[rows.length - 1].sql.split('VALUES')[0]));
  });
  await ok('11 what every page sends today (the 16-char file_hash only, no closing_typed): the kept file is found by its prefix and a different closing is refused', async () => {
    keptClosing = { closing_minor: 2149100 }; const before = rows.length, short = 'abcdef0123456789';
    const err = await refused(() => sign({ file_hash: short }));
    assert.ok(err && err.code === 'BANK_SIGNOFF_CLOSING_DIFFERS', err && (err.code || err.message)); assert.strictEqual(rows.length, before);
    assert.ok(/sha256 LIKE/.test(lookups[lookups.length - 1]), lookups[lookups.length - 1]);
  });
  await ok('12 a closing_typed TRUE sign-off is the owner\'s own figure: still signs over a kept file that says otherwise', async () => {
    keptClosing = { closing_minor: 2149100 }; const before = rows.length;
    await sign({ file_hash: 'f12', file_sha256: FULL('f'), closing_typed: true });
    assert.strictEqual(rows.length, before + 1);
  });
  await ok('13 a short hash that two kept files share: cannot tell, so no check and no refusal, source not recorded', async () => {
    twoFiles = true; const before = rows.length;
    try { await sign({ file_hash: 'abcdef0123456789', closing_typed: false }); } finally { twoFiles = false; }
    assert.strictEqual(rows.length, before + 1); assert.ok(!/closing_source/.test(rows[rows.length - 1].sql.split('VALUES')[0]));
  });
  await ok('8 statement file: closing_minor is a whole number, absent is null never 0', () => {
    const base = { account: 'x', period_from: '2026-10-01', period_to: '2026-10-31', currency: 'AUD', sha256: require('crypto').createHash('sha256').update('a,b\n', 'utf8').digest('hex'), name: 'oct.csv', text: 'a,b\n' };
    assert.strictEqual(File.validate(base, 'AUD').closingMinor, null);
    assert.strictEqual(File.validate(Object.assign({}, base, { closing_minor: -125000 }), 'AUD').closingMinor, -125000);
    assert.strictEqual(File.validate(Object.assign({}, base, { closing_minor: 0 }), 'AUD').closingMinor, 0);
    assert.throws(() => File.validate(Object.assign({}, base, { closing_minor: 12.5 }), 'AUD'), /whole number/);
  });
  console.log('\n  ' + n + ' passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
