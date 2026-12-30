/**
 * bankp2-signoff-evidence.test.cjs - walk AU-R5 P1 (28 Nov 2026): a sign-off says what it rested on.
 * 1 a sign-off past the statement's end is refused 409 BANK_SIGNOFF_PAST_STATEMENT, nothing stored (hand case: lines to 25 Oct, statement ends 25 Oct, asked to 28 Nov).
 * 2 a sign-off to the statement end stores statement_to and open_lines (0). 3 a request without them (older web) still signs and stores NULL, no throw.
 * 4 evidenceFields: legacy row = "the last day of the statement was not recorded · lines still open were not counted", signed_to = period_to; a recorded end earlier than period_to wins (min).
 * Break check: delete the statementEndOf call in appendStatement and case 1 fails; return period_to in evidenceFields.signed_to and case 4 fails.
 * Run: node tests/bankp2-signoff-evidence.test.cjs
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const path = require('path'), assert = require('assert');
const HERE = path.join(__dirname, '..');
const lib = (n) => require(path.join(HERE, 'lib', n + '.js'));
const BRL = lib('bank-rec-log'), B = lib('books'), schema = lib('schema'), store = lib('books-store');
lib('books-suspense').caveatAsAt = async () => null; /* control g (bank flow v2): this fake book parks nothing in Suspense, so the sign-off's gate reads nothing */
const E = { SHOP: '11111111-1111-4111-8111-111111111111', ACC: '22222222-2222-4222-8222-222222222222' };
const ACCOUNT = { account_id: E.ACC, code: '1510', name: 'Bank', role: 'bank', is_group: false };
const SETTING = { entity_id: E.SHOP, enabled: true, walkin_grain: 'day', fy_start_month: 1, functional_currency: 'AUD', country: 'AU', pack_version: '1', timezone: 'Australia/Sydney' };
schema.hasTable = async () => true; schema.hasColumn = async () => true;
B.settingOf = async () => SETTING;
B.ledgerCtx = async () => ({ s: SETTING, pack: B.packOf(SETTING), chart: [ACCOUNT] });
B.trialBalance = async () => ({ rows: [{ code: '1510', debit_minor: 150000, credit_minor: 0 }] });
lib('books-closing').closingAsAt = async () => 150000; /* RC5: the sign-off reads the Ledger page's closing, not the trial balance */
store.periods = async (db, e, fy) => [{ fiscal_year: fy, period: 0, status: 'open' }];
const rows = [];
const db = { async query(sql, args) {
  if (/^\s*INSERT INTO bank_rec_log/.test(sql)) { rows.push({ seq: String(rows.length + 1), kind: 'statement', args, sql }); return { rows: [{ seq: String(rows.length), kind: 'statement', period_to: args[4], tied: true }] }; }
  if (/FROM bank_rec_log WHERE .* file_hash = \$3/.test(sql)) return { rows: [] };
  if (/FROM identities/.test(sql)) return { rows: [] };
  if (/FROM information_schema|pg_/.test(sql)) return { rows: [] };
  if (/json_agg\(x\) FROM \(SELECT f\.account_id/.test(sql)) return { rows: [{ files: [], signed: [] }] }; /* the sign-off reads the other kept statements: none here */
  throw new Error('unexpected: ' + sql.slice(0, 90));
} };
const sheet = { period_from: '2026-10-01', period_to: '2026-10-25', opening_minor: 100000, closing_bank_minor: 150000, closing_books_minor: 150000, difference_minor: 0, currency: 'AUD', file_hash: 'abc123' };
const sign = (over) => BRL.appendStatement(db, E.SHOP, ACCOUNT, 'AUD', Object.assign({}, sheet, over || {}), E.SHOP);
const refused = async (fn) => { try { await fn(); return null; } catch (err) { return err; } };
let n = 0; const ok = async (what, fn) => { await fn(); n++; console.log('  ok  ' + what); };
(async () => {
  await ok('1 to 28 Nov on a statement that ends 25 Oct: refused BANK_SIGNOFF_PAST_STATEMENT 409, nothing stored', async () => {
    const err = await refused(() => sign({ period_to: '2026-11-25', statement_end: '2026-10-25', unmatched_lines: 0 }));
    assert.ok(err && err.code === 'BANK_SIGNOFF_PAST_STATEMENT' && err.status === 409, err && err.code); assert.strictEqual(rows.length, 0);
    assert.ok(/statement itself ends on 2026-10-25/.test(err.message));
  });
  await ok('2 to the statement end: stored with statement_to and open_lines 0', async () => {
    await sign({ statement_end: '2026-10-25', unmatched_lines: 0 });
    assert.strictEqual(rows.length, 1); assert.deepStrictEqual(rows[0].args.slice(-2), ['2026-10-25', 0]); assert.ok(/statement_to, open_lines/.test(rows[0].sql));
  });
  await ok('3 an older web (neither field): still signs, stores NULL and NULL', async () => {
    await sign({ file_hash: 'older' }); assert.deepStrictEqual(rows[1].args.slice(-2), [null, null]);
  });
  await ok('4 evidenceFields: legacy row says what is missing; a recorded earlier end wins', () => {
    const legacy = BRL.evidenceFields({ period_to: '2026-11-28', statement_to: null, open_lines: null });
    assert.deepStrictEqual(legacy, { statement_end: null, signed_to: '2026-11-28', open_lines: null, evidence_words: 'the last day of the statement was not recorded · lines still open were not counted', legacy_difference_minor: null });
    const clean = BRL.evidenceFields({ period_to: '2026-10-25', statement_to: '2026-10-25', open_lines: 0 });
    assert.deepStrictEqual(clean, { statement_end: '2026-10-25', signed_to: '2026-10-25', open_lines: 0, evidence_words: null, legacy_difference_minor: null });
    assert.strictEqual(BRL.evidenceFields({ period_to: '2026-11-28', statement_to: '2026-10-25', open_lines: 0 }).signed_to, '2026-10-25');
  });
  console.log('\n  ' + n + ' passed');
})().catch((e) => { console.error(e); process.exit(1); });
