/**
 * tests/bank-signoff-net.test.cjs - lane BNK-new-4 (14 Dec 2026): a sign-off's listed-items net must be REAL, not the page's word. RED TESTS, written before the fix (docs/critique/L1-BNK-NEW-4.md).
 * // @guard
 * Hand figures (minor units, AUD). Books closing 150000 (stubbed, the Ledger page's reader). Bank closing = books + cheques issued not presented - deposits not credited.
 * SIGN RULE (one, in the one function): exceptions_minor = -(sum of the listed entries' Dr - Cr) = cheques issued less deposits not credited; tiedFigures uses left = bank - books - exceptions.
 *   a  bank 200000, gap 50000, the item named does not exist in the books, exceptions_minor 50000 -> refused BANK_SIGNOFF_NET_UNPROVEN.   RED today: tiedFigures + differenceRefused see 200000-150000-50000 = 0 and sign.
 *   b  a true unpresented cheque J-12 (ledger Cr 50000), listed, 50000 sent -> signs.                                                      GREEN today (the figure ties; items are ignored) and must stay green.
 *   d1 deposit in transit J-20 (Dr 30000) + unpresented payment J-21 (Cr 50000): exceptions 50000-30000 = 20000, bank 170000 -> signs.   GREEN today.   d2 an exact month (bank 150000, nothing outstanding, 0) -> signs.   GREEN today.
 *   e  the page sends 40000 but the one listed item is really 50000 (bank 190000 so the page's own sum ties) -> refused.   RED today.
 *   f  the signed row KEEPS the items behind the net (J-12 and 50000 are in the INSERT's arguments).   RED today: nothing is kept.
 *   g  an older web: exceptions_minor, unmatched_lines and items all absent, nil gap -> still signs.   GREEN today.
 *   h  an AUTO-MATCHED line with no mark (laptop2, web cap-bank.js:496-514): nothing listed, an exact month signs ("books lines with no live accept mark" must NOT be the outstanding list).   GREEN today.
 *   i  gap 500.00, exceptions_minor 50000, timing_items ABSENT (an older web): refused, the update-the-page words, same code.   RED today.
 *   j  cheque J-12 (-50000) and deposit J-30 (+50000) net 0: signs AND both items are kept (so next month's honest old cheque is still known; NULL = legacy, a listed array is not).   RED today (not kept).
 *   k  the same item listed twice, and a reversed entry listed: refused.   RED today.
 *   c  PENDING (not counted, not run): a WRONG unmatched_lines count. The server cannot know the count: the statement lines are never sent and the sign-off carries a 16-char hash
 *      (web cap-bank.js:295) while the kept file is keyed by the 64-char sha256 (lib/bank-statement-file.js:66,145). Needs the decision in the plan (option A). Case a already catches a count of 0 over a bank-only gap.
 * NOT COVERED YET (named, the build adds them): the column-absent run (schema.hasColumn false for timing_items: check still runs, nothing kept); the previous-sign-off date rule (needs the previous row in the fake db); a reopened previous sign-off.
 * THE SEAM THE FIX MUST HONOUR: ONE verifier, lib/bank-rec-signoff.js `outstandingOf(db, e, account, to, ids)`: reads ONLY the listed ids (one bounded query) -> [{ entry_id, entry_no, net_minor (Dr - Cr), posting_date, reversed, marked }],
 * called as module.exports.outstandingOf so this file can swap it (as books-closing.closingAsAt is swapped). Its real body reuses bank-rec-log acceptedLinksIn/liveAcceptsOf and the reversed test (NOT exceptionsOf: that is POSTED_NOT_ACCEPTED).
 * The check sits in appendStatement AFTER booksMustMatch (readStatement is sync and runs first).
 * Reds fail for the RIGHT reason: a/e/i/k expect a refusal with that code and today appendStatement returns a row (assert 'should have been refused'); f/j expect the items in the INSERT args and today's args hold only the figures.
 * Run: node tests/bank-signoff-net.test.cjs   (exit 1 while any red case is red)
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const path = require('path'), assert = require('assert');
const HERE = path.join(__dirname, '..');
const lib = (n) => require(path.join(HERE, 'lib', n + '.js'));
const BRL = lib('bank-rec-log'), B = lib('books'), schema = lib('schema'), store = lib('books-store'), Signoff = lib('bank-rec-signoff');
const E = { SHOP: '11111111-1111-4111-8111-111111111111', ACC: '22222222-2222-4222-8222-222222222222' };
const ACCOUNT = { account_id: E.ACC, code: '1510', name: 'Bank', role: 'bank', is_group: false };
const SETTING = { entity_id: E.SHOP, enabled: true, walkin_grain: 'day', fy_start_month: 1, functional_currency: 'AUD', country: 'AU', pack_version: '1', timezone: 'Australia/Sydney' };
schema.hasTable = async () => true; schema.hasColumn = async () => true;
B.settingOf = async () => SETTING;
B.ledgerCtx = async () => ({ s: SETTING, pack: B.packOf(SETTING), chart: [ACCOUNT] });
lib('books-closing').closingAsAt = async () => 150000;
store.periods = async (db, e, fy) => [{ fiscal_year: fy, period: 0, status: 'open' }];
const LEDGER = { /* the books' own entries on this account, hand data: net = Dr - Cr */
  'e-12': { entry_id: 'e-12', entry_no: 'J-12', net_minor: -50000, posting_date: '2026-10-20', reversed: false, marked: false },
  'e-20': { entry_id: 'e-20', entry_no: 'J-20', net_minor: 30000, posting_date: '2026-10-28', reversed: false, marked: false },
  'e-21': { entry_id: 'e-21', entry_no: 'J-21', net_minor: -50000, posting_date: '2026-10-29', reversed: false, marked: false },
  'e-30': { entry_id: 'e-30', entry_no: 'J-30', net_minor: 50000, posting_date: '2026-10-30', reversed: false, marked: false },
  'e-99': { entry_id: 'e-99', entry_no: 'J-99', net_minor: -50000, posting_date: '2026-10-10', reversed: true, marked: false }
};
Signoff.outstandingOf = async (db, e, account, to, ids) => (ids || []).filter((id) => LEDGER[id]).map((id) => LEDGER[id]); /* the ONE seam: only the listed ids */
const listed = (...ids) => ids.map((id) => ({ entry_id: id }));
const rows = [];
const db = { async query(sql, args) {
  if (/^\s*INSERT INTO bank_rec_log/.test(sql)) { rows.push({ args, sql }); return { rows: [{ seq: String(rows.length), kind: 'statement', period_to: args[4], tied: true }] }; }
  if (/FROM bank_rec_log WHERE .* file_hash = \$3/.test(sql)) return { rows: [] };
  if (/FROM identities/.test(sql)) return { rows: [] };
  if (/FROM information_schema|pg_/.test(sql)) return { rows: [] };
  throw new Error('unexpected: ' + sql.slice(0, 90));
} };
const sheet = { period_from: '2026-10-01', period_to: '2026-10-31', opening_minor: 100000, closing_bank_minor: 150000, closing_books_minor: 150000, difference_minor: 0, unmatched_lines: 0, currency: 'AUD', file_hash: 'f'.repeat(64) };
const sign = (over) => BRL.appendStatement(db, E.SHOP, ACCOUNT, 'AUD', Object.assign({}, sheet, over || {}), E.SHOP);
const fails = [];
let checks = 0;
const run = async (name, fn) => { checks++; try { await fn(); console.log('  ok   ' + name); } catch (error) { fails.push(name.split(' ')[0]); console.log('  RED  ' + name + ' :: ' + String(error.message).slice(0, 140)); } };
const mustRefuse = async (fn, code) => { let got = null; try { await fn(); } catch (error) { got = error; } assert.ok(got, 'should have been refused: ' + code); assert.strictEqual(got.code, code, got.message); assert.strictEqual(got.status, 409); };
const NET = 'BANK_SIGNOFF_NET_UNPROVEN';
(async () => {
  await run('a gap 500.00, the named item is not in the books, 50000 sent: refused', async () => { await mustRefuse(() => sign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-none') }), NET); });
  await run('b a true unpresented cheque of 500.00 (J-12, Cr 50000), listed, 50000 sent: signs', async () => { await sign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-12'), file_hash: 'b'.repeat(64) }); });
  await run('d1 both signs: deposit 300.00 (J-20) and unpresented payment 500.00 (J-21), exceptions 20000: signs', async () => { await sign({ closing_bank_minor: 170000, exceptions_minor: 20000, timing_items: listed('e-20', 'e-21'), file_hash: 'd'.repeat(64) }); });
  await run('d2 an exact month, nothing outstanding, 0 sent, no items: signs', async () => { await sign({ exceptions_minor: 0, file_hash: 'e'.repeat(64) }); });
  await run('e the page sends 40000, the one listed item is really 50000 (page sum ties at bank 190000): refused', async () => { await mustRefuse(() => sign({ closing_bank_minor: 190000, exceptions_minor: 40000, timing_items: listed('e-12'), file_hash: 'c'.repeat(64) }), NET); });
  await run('f the signed row keeps the items behind the net', async () => { rows.length = 0; await sign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-12'), file_hash: '1'.repeat(64) }); const kept = JSON.stringify(rows[0].args); assert.ok(kept.includes('J-12') && kept.includes('50000'), 'the INSERT carries the item and its amount: ' + kept.slice(0, 200)); });
  await run('g an older web (no exceptions_minor, no unmatched_lines, no items), nil gap: still signs', async () => { const body = Object.assign({}, sheet, { file_hash: '2'.repeat(64) }); delete body.unmatched_lines; await BRL.appendStatement(db, E.SHOP, ACCOUNT, 'AUD', body, E.SHOP); });
  await run('h an auto-matched line with no mark: nothing listed, the exact month still signs', async () => { await sign({ exceptions_minor: 0, file_hash: '3'.repeat(64) }); });
  await run('i gap 500.00, exceptions_minor 50000, no timing_items (older web): refused, update the page', async () => { await mustRefuse(() => sign({ closing_bank_minor: 200000, exceptions_minor: 50000, file_hash: '4'.repeat(64) }), NET); });
  await run('j cheque J-12 and deposit J-30 net 0: signs and both items are kept', async () => { rows.length = 0; await sign({ exceptions_minor: 0, timing_items: listed('e-12', 'e-30'), file_hash: '5'.repeat(64) }); const kept = JSON.stringify(rows[0].args); assert.ok(kept.includes('J-12') && kept.includes('J-30'), 'both items kept at net 0: ' + kept.slice(0, 200)); });
  await run('k the same item twice, and a reversed entry, are refused', async () => { await mustRefuse(() => sign({ closing_bank_minor: 250000, exceptions_minor: 100000, timing_items: listed('e-12', 'e-12'), file_hash: '6'.repeat(64) }), NET); await mustRefuse(() => sign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-99'), file_hash: '7'.repeat(64) }), NET); });
  console.log('(c pending: a wrong unmatched_lines count - see header; not run, not counted)');
  console.log('bank-signoff-net: ' + (checks - fails.length) + ' green, ' + fails.length + ' red [' + fails.join(' ') + '] · ' + checks + ' checks');
  process.exit(fails.length ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
