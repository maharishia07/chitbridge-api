// @guard
/**
 * tests/bank-signoff-net.test.cjs - lane BNK-new-4 (14 Dec 2026): a sign-off's listed-items net must be REAL, not the page's word. RED TESTS, written before the fix (docs/critique/L1-BNK-NEW-4.md).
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
 *   l-r  (second critic round) l empty list stored as [] not NULL; m a cheque open over three months is carried each month; n an old real entry not in the previous items refused (legacy previous row: signs); o legacy answer says the date limit was not applied; p an entry dated before the last sign-off but posted after it signs; q the source word page_list and its words; r column absent: checked, not kept, said so, closing_source arg in place. All RED today (nothing reads timing_items).
 *        s a re-sign of the same period must not use its own earlier row as the base (previous = newest live row with period_to STRICTLY less than this to); t an out-of-order sign and a legacy row (real previousOf over the fake database).
 *   w/x  BANK-ONLY LINES (the engine's exceptions_minor = computed bank - books INCLUDES statement lines with no book entry: bank-brs.js computed = book + issued - deposited + bankCr - bankDr; the page's needs_you counts only check + suggested + unexplained, NOT told or asked lines: bank-recon.js:1241, so such a month can reach the server with unmatched_lines 0).
 *        w a bank-only fee 25.00: exceptions -2500, nothing listed -> refused in words naming statement lines not in your books.   RED today (signs).   x a true cheque and a bank-only fee together: page 47500, listed 50000 -> refused.   RED today.
 *        DECISION (cb-finance): a bank-only line's amount cannot be proven (the server never sees the lines), so a month carrying one is NOT signed; it is refused in words. The web should count told and asked lines in unmatched_lines too (BANK_LINES_UNMATCHED).
 *   c  PENDING (not counted, not run): a WRONG unmatched_lines count. The server cannot know the count: the statement lines are never sent and the sign-off carries a 16-char hash
 *      (web cap-bank.js:295) while the kept file is keyed by the 64-char sha256 (lib/bank-statement-file.js:66,145). Needs the decision in the plan (option A). Case a already catches a count of 0 over a bank-only gap.
 * STILL NOT COVERED (named): the real outstandingOf SQL (needs the SIT database: the listed ids against a seeded ledger); a reopened previous sign-off (the LIVE() filter in previousOf).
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
lib('books-suspense').caveatAsAt = async () => null; /* control g (bank flow v2): this fake book parks nothing in Suspense, so the sign-off's gate reads nothing */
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
let PREV = null; /* the newest LIVE sign-off of this account with period_to < this to: { period_to, items: array|null } */
const realPreviousOf = Signoff.previousOf; /* the REAL reader, kept for cases s and t */
const SIGNED = []; /* the live sign-offs of the fake database: { period_to, made_at, timing_items } */
Signoff.previousOf = async () => PREV; /* the second seam, swapped like outstandingOf */
LEDGER['e-40'] = { entry_id: 'e-40', entry_no: 'J-40', net_minor: -20000, posting_date: '2026-11-15', reversed: false, marked: false };
LEDGER['e-77'] = { entry_id: 'e-77', entry_no: 'J-77', net_minor: -50000, posting_date: '2026-09-30', reversed: false, marked: false };
LEDGER['e-25'] = { entry_id: 'e-25', entry_no: 'J-25', net_minor: -50000, posting_date: '2026-10-25', created_at: '2026-11-03', reversed: false, marked: false };
const listed = (...ids) => ids.map((id) => ({ entry_id: id }));
const rows = [];
const db = { async query(sql, args) {
  if (/^\s*INSERT INTO bank_rec_log/.test(sql)) { rows.push({ args, sql }); return { rows: [{ seq: String(rows.length), kind: 'statement', period_to: args[4], tied: true }] }; }
  if (/FROM bank_rec_log\s+WHERE[\s\S]*period_to < \$3/.test(sql)) return { rows: SIGNED.filter((row) => row.period_to < args[2]).sort((x, y) => (x.period_to < y.period_to ? 1 : -1)).slice(0, 1) }; /* previousOf: strictly earlier, newest first */
  if (/FROM bank_rec_log WHERE .* file_hash = \$3/.test(sql)) return { rows: [] };
  if (/FROM bank_statement_file/.test(sql)) return { rows: [] }; /* no statement file is kept in this fake shop: the closing check cannot tell (errcode-bank-1217: it now asks whatever the request says) */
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
  const NOV = { period_from: '2026-11-01', period_to: '2026-11-30' };
  await run('l an exact month sends an EMPTY list: the INSERT holds [] (not NULL), so next month is not read as legacy', async () => { rows.length = 0; await sign({ exceptions_minor: 0, timing_items: [], file_hash: '8'.repeat(64) }); assert.ok(JSON.stringify(rows[0].args).includes('[]'), 'an empty list is stored as []: ' + JSON.stringify(rows[0].args).slice(0, 200)); });
  await run('m a cheque open for three months: M2 lists J-12 (in the previous items) and new J-40, bank 220000, exceptions 70000: signs and stores both', async () => { PREV = { period_to: '2026-10-31', items: [{ entry_id: 'e-12' }] }; rows.length = 0; await sign(Object.assign({ closing_bank_minor: 220000, exceptions_minor: 70000, timing_items: listed('e-12', 'e-40'), file_hash: '9'.repeat(64) }, NOV)); const kept = JSON.stringify(rows[0].args); assert.ok(kept.includes('J-12') && kept.includes('J-40'), 'carried and new items both kept'); PREV = { period_to: '2026-11-30', items: [{ entry_id: 'e-12' }, { entry_id: 'e-40' }] }; await sign({ closing_bank_minor: 220000, exceptions_minor: 70000, timing_items: listed('e-12', 'e-40'), period_from: '2026-12-01', period_to: '2026-12-10', file_hash: 'a1'.repeat(32) }); });
  await run('n an old unmarked real entry (J-77, 30 Sep) not in the previous items: refused at M2; the same with a legacy previous row (items NULL) signs', async () => { PREV = { period_to: '2026-10-31', items: [{ entry_id: 'e-12' }] }; await mustRefuse(() => sign(Object.assign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-77'), file_hash: 'a2'.repeat(32) }, NOV)), NET); PREV = { period_to: '2026-10-31', items: null }; await sign(Object.assign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-77'), file_hash: 'a3'.repeat(32) }, NOV)); PREV = null; });
  await run('o legacy previous row: the answer says the date limit was not applied', async () => { PREV = { period_to: '2026-10-31', items: null }; const out = await sign(Object.assign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-12'), file_hash: 'a4'.repeat(32) }, NOV)); PREV = null; assert.ok(/date limit was not applied/.test(JSON.stringify(out)), 'the answer says so in words: ' + JSON.stringify(out).slice(0, 200)); });
  await run('p a cheque dated 25 Oct but posted 3 Nov (after the Oct sign-off) and listed in Nov: signs', async () => { PREV = { period_to: '2026-10-31', items: [] }; await sign(Object.assign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-25'), file_hash: 'a5'.repeat(32) }, NOV)); PREV = null; });
  await run('q the row says where the list came from: "listed by the page, checked against your books, not against the statement"', async () => { rows.length = 0; const out = await sign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-12'), file_hash: 'a6'.repeat(32) }); assert.ok(JSON.stringify(rows[0].args).includes('page_list') && /not against the statement/.test(JSON.stringify(out)), 'source word stored, words in the answer'); });
  await run('r before b937 (no timing columns): the check still runs, nothing is kept, the answer says "checked but not kept until the next update", closing_source keeps its place', async () => { const had = schema.hasColumn; schema.hasColumn = async (table, col) => !/^timing_/.test(col); rows.length = 0; try { const out = await sign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-12'), closing_typed: true, file_hash: 'a7'.repeat(32) }); assert.ok(!/J-12/.test(JSON.stringify(rows[0].args)) && /not kept/.test(JSON.stringify(out)) && rows[0].args.includes('typed'), 'not kept, said so, closing_source arg intact'); await mustRefuse(() => sign({ closing_bank_minor: 200000, exceptions_minor: 50000, timing_items: listed('e-none'), file_hash: 'a8'.repeat(32) }), NET); } finally { schema.hasColumn = had; } });
  await run('s a re-sign of the SAME period is never its own base: with Oct and Nov signed, the base for Nov is Oct', async () => { assert.strictEqual(typeof realPreviousOf, 'function', 'previousOf exists'); SIGNED.length = 0; SIGNED.push({ period_to: '2026-10-31', made_at: '2026-11-02', timing_items: [{ entry_id: 'e-12' }] }, { period_to: '2026-11-30', made_at: '2026-12-02', timing_items: [{ entry_id: 'e-12' }, { entry_id: 'e-40' }] }); const base = await realPreviousOf(db, E.SHOP, ACCOUNT, '2026-11-30'); assert.ok(base && base.period_to === '2026-10-31' && base.items.length === 1, 'the base is October, not the November row itself: ' + JSON.stringify(base)); });
  await run('t an out-of-order sign (September signed after Oct and Nov): no earlier row, no base, no date limit; a legacy row gives items null', async () => { assert.strictEqual(typeof realPreviousOf, 'function', 'previousOf exists'); assert.strictEqual(await realPreviousOf(db, E.SHOP, ACCOUNT, '2026-09-30'), null); SIGNED.length = 0; SIGNED.push({ period_to: '2026-10-31', made_at: '2026-11-02', timing_items: null }); const base = await realPreviousOf(db, E.SHOP, ACCOUNT, '2026-11-30'); assert.ok(base && base.items === null, 'a row that kept no list reads as items null: ' + JSON.stringify(base)); });
  await run('u the migration text and the api agree: the same 500, the four named constraints, kind and all-or-none', async () => { const sql = require('fs').readFileSync(path.join(HERE, 'migrations', 'b937_bank_rec_log_timing_items.sql'), 'utf8'); const cap = /jsonb_array_length\(timing_items\) <= (\d+)/.exec(sql); assert.ok(cap && Number(cap[1]) === Signoff.MAX_TIMING_ITEMS, 'one number in the SQL and the api: ' + (cap && cap[1]) + ' vs ' + Signoff.MAX_TIMING_ITEMS); for (const name of ['bank_rec_log_timing_kind_chk', 'bank_rec_log_timing_all_or_none_chk', 'bank_rec_log_timing_items_chk', 'bank_rec_log_timing_source_chk']) assert.ok(sql.includes("conname = '" + name + "'") && sql.includes('DROP CONSTRAINT IF EXISTS ' + name), name + ' is added through pg_constraint and rolled back'); assert.ok(/kind = 'statement' OR \(timing_minor IS NULL AND timing_items IS NULL AND timing_source IS NULL\)/.test(sql), 'a mark row carries none'); assert.ok(/timing_minor IS NOT NULL AND timing_items IS NOT NULL AND timing_source IS NOT NULL/.test(sql), 'all three or none'); });
  await run('v one more item than the cap is refused in words that say what to do, never cut', async () => { const cap = Signoff.MAX_TIMING_ITEMS; assert.strictEqual(typeof cap, 'number', 'MAX_TIMING_ITEMS exists'); let got = null; try { await sign({ exceptions_minor: 0, timing_items: listed(...Array.from({ length: cap + 1 }, (_, at) => 'x' + at)), file_hash: 'b9'.repeat(32) }); } catch (error) { got = error; } assert.ok(got && got.code === NET && got.status === 409 && /Match the older ones/.test(got.message), 'refused with the next step: ' + (got && got.message)); });
  await run('w a bank-only fee of 25.00 (no book entry; the page counts exceptions -2500, lists nothing): refused, the words name statement lines not in your books', async () => { let got = null; try { await sign({ closing_bank_minor: 147500, exceptions_minor: -2500, timing_items: [], file_hash: 'c1'.repeat(32) }); } catch (error) { got = error; } assert.ok(got && got.code === NET && got.status === 409 && /statement line not in your books/.test(got.message), 'refused in words: ' + (got && got.message)); });
  await run('x a true cheque J-12 (50000) AND a bank-only fee (-2500) together: the page counts 47500, the listed item is 50000: refused', async () => { await mustRefuse(() => sign({ closing_bank_minor: 197500, exceptions_minor: 47500, timing_items: listed('e-12'), file_hash: 'c2'.repeat(32) }), NET); });
  console.log('(c pending: a wrong unmatched_lines count - see header; not run, not counted)');
  console.log('bank-signoff-net: ' + (checks - fails.length) + ' green, ' + fails.length + ' red [' + fails.join(' ') + '] · ' + checks + ' checks');
  process.exitCode = fails.length ? 1 : 0;
})().catch((error) => { console.error(error); process.exitCode = 1; });
