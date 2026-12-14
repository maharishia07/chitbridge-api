/**
 * in-new5-filing-period-gate.test.cjs - IN-NEW-5: while typed sales and bank income count and the shop has not said whether it files every month or every quarter,
 * marking the month's return as filed (POST /api/books/gst/close, the lodge door) is refused in words with a registered code, and the return's answer names the gap.
 * DATED EXCEPTION (14 Dec 2026, coordinator): only a month that HOLDS typed rows and counts them (from December 2026). It goes away with the engine PR that adds the choices.
 * The real typed-period-gate / offrail-itc / tax-copy / tax-lines on a stubbed db: the gate reads (1) the held answer, (2) the month's typed rows.
 * Cases: refused when not said · accepted after monthly or quarterly · the refusal writes nothing (the stub counts every non-read statement) · AU untouched ·
 *        a nil month (no typed rows) files as today · a month before December 2026 files as today · the code is a row of the register and the words are the pack row's.
 * Run: node tests/in-new5-filing-period-gate.test.cjs
 * CARD      14-accounting/gst-returns
 * UNIT      lib/typed-period-gate.js · lib/pack-words.js (returnRulesFor) · lib/offrail-itc.js (heldFrequencyOf, typedRows) · lib/tax-copy.js · lib/tax-lines.js
 */
// @guard
'use strict';
const path = require('path');
const fs = require('fs');
const API = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const IDENTITY = { identity_id: SHOP, gstn: '29AABCV7001A1ZT', display_name: 'Shop', country: 'IN', timezone: 'Asia/Kolkata', policy_flags: { price_includes_tax: 'no' } };
const WORDS = 'Say first whether you file GST every month or every quarter.';
const typedRow = (entry, role, rate, minor, day) => ({ entry_id: entry, role, is_tax: /^output_/.test(role), rate, minor: String(minor), kind: 'sale_invoice', day: day || '2026-12-08', reverses: null, entry_no: 'JE-1', doc_ref: 'INV-1', party_id: null, foreign_money: false });
const SALE = [typedRow('s1', 'sales', '18', 1000000), typedRow('s1', 'output_cgst', '18', 90000), typedRow('s1', 'output_sgst', '18', 90000)];

function load(rows, said) {
  const dbPath = require.resolve(path.join(API, 'db'));
  const seen = { writes: 0, reads: 0 };
  const handle = { query: async (sql) => {
    if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) { seen.writes++; return { rows: [] }; }
    seen.reads++;
    if (/FROM entity_governance/.test(sql)) return { rows: said ? [{ tax_registration: { asked: { period: said } } }] : [] };
    if (/FROM journal_entry x/.test(sql)) return { rows };
    return { rows: [] };
  } };
  require.cache[dbPath] = { exports: { query: async (sql) => ({ rows: /identities/.test(sql) ? [IDENTITY] : [] }), withEntity: async (e, fn) => fn(handle), trySavepoint: async (db, fn) => fn() } };
  ['tax-copy', 'offrail-itc', 'typed-period-gate', 'typed-sales', 'tax-copy-words', 'pack-words'].forEach((name) => { delete require.cache[require.resolve(path.join(API, 'lib', name))]; });
  return { gate: require(path.join(API, 'lib', 'typed-period-gate')), handle, seen };
}
const packOf = (country) => require(path.join(API, 'lib', 'regulation')).lookup(country);
const refuse = (why, code) => Object.assign(new Error(why), { code, refused: true });
const spanOf = (month) => ({ start: month + '-01', end: month + '-28' });
const run = async (w, country, month) => { try { await w.gate.refuseUntilPeriodSaid(w.handle, SHOP, packOf(country), spanOf(month), refuse); return null; } catch (e) { return e; } };

(async () => {
  console.log('\n== IN-NEW-5: the filing period is said before a month with typed rows is marked filed ==\n');
  const said0 = load(SALE, null);
  const refused = await run(said0, 'IN', '2026-12');
  ok('not said, typed rows in December: refused with the registered code and the sentence', refused && refused.code === 'FILING_PERIOD_NOT_SAID' && refused.message === WORDS, refused && refused.message);
  ok('the refusal wrote nothing', said0.seen.writes === 0, JSON.stringify(said0.seen));
  const stillRefused = await run(said0, 'IN', '2026-12');
  ok('asking again says the same, still nothing written', stillRefused && stillRefused.code === 'FILING_PERIOD_NOT_SAID' && said0.seen.writes === 0);
  ok('said monthly: accepted', (await run(load(SALE, 'monthly'), 'IN', '2026-12')) === null);
  ok('said quarterly: accepted', (await run(load(SALE, 'quarterly'), 'IN', '2026-12')) === null);
  ok('a value that is neither is not an answer: still refused', (await run(load(SALE, 'weekly'), 'IN', '2026-12')) !== null);
  ok('a NIL month (no typed rows) files as today, nothing said or asked', (await run(load([], null), 'IN', '2026-12')) === null);
  ok('a month BEFORE the start (November 2026) files as today even with typed rows', (await run(load(SALE.map((r) => Object.assign({}, r, { day: '2026-11-08' })), null), 'IN', '2026-11')) === null);
  ok('AU is untouched: no pack row, no read of the held answer', (await run(load(SALE, null), 'AU', '2026-12')) === null);
  ok('the AE pack is untouched too', (await run(load(SALE, null), 'AE', '2026-12')) === null);

  console.log('\n== the return names the gap by a key beside typed_in_return ==\n');
  const T = require(path.join(API, 'lib', 'tax-lines'));
  const led = async (rows, said) => { const w = load(rows, said); const tc = require(path.join(API, 'lib', 'tax-copy')); return (await tc.ledgerFor(SHOP, '2026-12')).ledger; };
  const unsaid = await led(SALE, null);
  ok('typed rows count and nothing said: ledger.filing_period = { needs, code, why }', unsaid.filing_period && unsaid.filing_period.needs === 'period' && unsaid.filing_period.code === 'FILING_PERIOD_NOT_SAID' && unsaid.filing_period.why === WORDS, JSON.stringify(unsaid.filing_period));
  const keys = T.typedKeysOf(unsaid);
  ok('the return notes carry it (GSTR-1 and GSTR-3B read typedKeysOf)', keys.filing_period && keys.filing_period.code === 'FILING_PERIOD_NOT_SAID');
  ok('the rows still count as built (no figure moves)', unsaid.output && unsaid.output.taxable === 10000, JSON.stringify(unsaid.output));
  ok('said: the key is ABSENT', !('filing_period' in (await led(SALE, 'monthly'))));
  ok('no typed rows: the key is ABSENT', !('filing_period' in (await led([], null))));

  console.log('\n== the code is a register row and is raised by the lodge door ==\n');
  const reg = JSON.parse(fs.readFileSync(path.join(API, 'docs', 'error-codes.json'), 'utf8')).codes.find((c) => c.code === 'FILING_PERIOD_NOT_SAID');
  ok('registered, 422, the same sentence', reg && reg.status === '422' && reg.shopkeeper.indexOf(WORDS) === 0, JSON.stringify(reg));
  ok('gstClose calls the gate before it writes (the call sits before refuseBeforeBooks and the post)', (() => { const s = fs.readFileSync(path.join(API, 'lib', 'books-period.js'), 'utf8'); const g = s.indexOf('refuseUntilPeriodSaid'); return g > 0 && g < s.indexOf('postOwn(handle, entity, Object.assign({}, setOff.event'); })());

  console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
})();
