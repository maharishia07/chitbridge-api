// @guard
/**
 * tests/bank-signoff-file-lookup.test.cjs - lane BNK-new-4, second finding (14 Dec 2026): the sign-off's file lookup can never find a kept file when the page sends its 16-character hash.
 * TRACE (read, origin/develop of web): cap-bank.js:295 `file: { name, hash: hash.slice(0, 16) }` (BKB.file) -> bankStoreLoad(BKB) cap-bank.js:391 makes bankStoreState.view = BKB (cap-bank-store.js:74)
 *   -> bankStoreBody sends file_hash: view.file.hash (cap-bank-store.js:197) = 16 chars. The kept statement is keyed by the FULL sha256 (lib/bank-statement-file.js:66,83; b872 CHECK sha256 ~ '^[0-9a-f]{64}$').
 *   lib/bank-rec-signoff.js:117 looks it up with `sha256 = $3` = the 16 chars: never equal, so BANK_SIGNOFF_CLOSING_DIFFERS can never fire from the page and closing_source is never 'file'.
 * PROPOSED FIX (only the server half is this lane): the page sends the full 64-char hash in a NEW key `file_sha256` beside file_hash (file_hash stays: stored marks and sign-offs are keyed on it); the server looks the kept file up by file_sha256.
 *   An older page without the new key gets what it gets today: closing_source null = "cannot tell" (case 2), never an error.
 * Hand figures: kept file closes at 90000 (900.00), the sign-off says 100000 (1,000.00), books 100000 (stubbed), nil gap.
 *   1 page sends file_hash (16) + file_sha256 (64) -> refused 409 BANK_SIGNOFF_CLOSING_DIFFERS.   RED today: file_sha256 is ignored and the lookup by the 16 chars finds nothing, so it signs.
 *   2 an older page (file_hash only, 16 chars) -> signs, closing_source not 'file'.                  GREEN today and must stay green.
 *   3 the same page, kept closing 100000 = signed -> signs with closing_source 'file'.               RED today (the lookup never finds the file, so the source is null).
 * Run: node tests/bank-signoff-file-lookup.test.cjs   (exit 1 while a red case is red)
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const path = require('path'), assert = require('assert');
const lib = (n) => require(path.join(__dirname, '..', 'lib', n + '.js'));
const BRL = lib('bank-rec-log'), B = lib('books'), schema = lib('schema'), store = lib('books-store');
lib('books-suspense').caveatAsAt = async () => null; /* control g (bank flow v2): this fake book parks nothing in Suspense, so the sign-off's gate reads nothing */
const E = { SHOP: '11111111-1111-4111-8111-111111111111', ACC: '22222222-2222-4222-8222-222222222222' };
const ACCOUNT = { account_id: E.ACC, code: '1510', name: 'Bank', role: 'bank', is_group: false };
const SETTING = { entity_id: E.SHOP, enabled: true, walkin_grain: 'day', fy_start_month: 1, functional_currency: 'AUD', country: 'AU', pack_version: '1', timezone: 'Australia/Sydney' };
schema.hasTable = async () => true; schema.hasColumn = async () => true;
B.settingOf = async () => SETTING;
B.ledgerCtx = async () => ({ s: SETTING, pack: B.packOf(SETTING), chart: [ACCOUNT] });
lib('books-closing').closingAsAt = async () => 100000;
store.periods = async (db, e, fy) => [{ fiscal_year: fy, period: 0, status: 'open' }];
const FULL = 'ab12cd34ef56ab78'.repeat(4), SHORT = FULL.slice(0, 16);
let keptClosing = 90000;
const rows = [];
const db = { async query(sql, args) {
  if (/^\s*INSERT INTO bank_rec_log/.test(sql)) { rows.push({ args, sql }); return { rows: [{ seq: String(rows.length), kind: 'statement', period_to: args[4], tied: true }] }; }
  if (/FROM bank_statement_file WHERE .*sha256 = \$3/.test(sql)) return { rows: args[2] === FULL ? [{ closing_minor: keptClosing }] : [] }; /* the full hash */
  if (/FROM bank_statement_file WHERE .*sha256 LIKE \$3/.test(sql)) return { rows: FULL.startsWith(args[2]) ? [{ closing_minor: keptClosing }] : [] }; /* its start, as the page's 16-char file_hash */
  if (/FROM bank_rec_log WHERE .* file_hash = \$3/.test(sql)) return { rows: [] };
  if (/FROM identities/.test(sql)) return { rows: [] };
  if (/FROM information_schema|pg_/.test(sql)) return { rows: [] };
  if (/json_agg\(x\) FROM \(SELECT f\.account_id/.test(sql)) return { rows: [{ files: [], signed: [] }] }; /* the sign-off reads the other kept statements: none here */
  throw new Error('unexpected: ' + sql.slice(0, 90));
} };
const sheet = { period_from: '2026-10-01', period_to: '2026-10-31', opening_minor: 50000, closing_bank_minor: 100000, closing_books_minor: 100000, difference_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: SHORT, closing_typed: false };
const sign = (over) => BRL.appendStatement(db, E.SHOP, ACCOUNT, 'AUD', Object.assign({}, sheet, over || {}), E.SHOP);
const fails = [];
let checks = 0;
const run = async (name, fn) => { checks++; try { await fn(); console.log('  ok   ' + name); } catch (error) { fails.push(name.split(' ')[0]); console.log('  RED  ' + name + ' :: ' + String(error.message).slice(0, 140)); } };
(async () => {
  await run('1 kept file closes 900.00, signed 1,000.00, page sends the 16-char file_hash and the full file_sha256: refused BANK_SIGNOFF_CLOSING_DIFFERS', async () => {
    let got = null; try { await sign({ file_sha256: FULL }); } catch (error) { got = error; }
    assert.ok(got, 'should have been refused: BANK_SIGNOFF_CLOSING_DIFFERS'); assert.strictEqual(got.code, 'BANK_SIGNOFF_CLOSING_DIFFERS'); assert.strictEqual(got.status, 409);
  });
  await run('2 a page that sends only the 16-char file_hash (every page so far): the kept file is found by its start, a different closing is refused', async () => { let got = null; try { await sign({}); } catch (error) { got = error; } assert.ok(got && got.code === 'BANK_SIGNOFF_CLOSING_DIFFERS', 'refused'); });
  await run('2b the 16-char hash names no kept file: signs, source not recorded as file', async () => { rows.length = 0; await sign({ file_hash: '0123456789abcdef' }); assert.ok(!rows[0].args.includes('file'), 'closing_source is not file'); });
  await run('3 kept closing equals the signed one: signs and records closing_source file', async () => { keptClosing = 100000; rows.length = 0; await sign({ file_sha256: FULL}); assert.ok(rows[0].args.includes('file'), 'closing_source file is in the INSERT: ' + JSON.stringify(rows[0].args).slice(0, 200)); });
  console.log('bank-signoff-file-lookup: ' + (checks - fails.length) + ' green, ' + fails.length + ' red [' + fails.join(' ') + '] · ' + checks + ' checks');
  process.exitCode = fails.length ? 1 : 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
