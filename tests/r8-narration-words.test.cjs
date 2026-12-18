// @guard
/**
 * tests/r8-narration-words.test.cjs — AU R8 (R5 #18), Banksia's real narration: ledger 2100 read "Goods returned against bill 24db6514-5def-45ba-ae53-a520b74f9a31" (MJ/2026-27/000003, a purchase return posted before the writer said the bill's number).
 * The reader (lib/books-narration) says the bill's own number (PV/2026-27/000001 here), else the entry number, else "an earlier bill": never the id. Fails if saidAll is removed or if routes/books.js stops calling it at the three doors.
 * Run: node tests/r8-narration-words.test.cjs
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const N = require('../lib/books-narration');
const BILL = '24db6514-5def-45ba-ae53-a520b74f9a31', ENTRY = '11111111-2222-4333-8444-555555555555';
let pass = 0, fail = 0;
const t = async (n, f) => { try { await f(); pass++; console.log('   ok   ' + n); } catch (e) { fail++; console.log('   FAIL ' + n + '\n          ' + e.message); } };
const handle = (bills, entries) => ({ query: async (sql, params) => (/FROM chit_header/.test(sql) ? { rows: params[1].filter((id) => bills[id]).map((id) => ({ chit_id: id, no: bills[id] })) } : { rows: params[1].filter((id) => entries[id]).map((id) => ({ entry_id: id, entry_no: entries[id] })) }) });
(async () => {
  await t('the rail bill is said by its number', async () => {
    const rows = [{ what: 'Goods returned against bill ' + BILL }, { what: 'Sale' }];
    await N.saidAll(handle({ [BILL]: 'PV/2026-27/000001' }, {}), 'e1', rows, 'what');
    assert.deepStrictEqual(rows.map((r) => r.what), ['Goods returned against bill PV/2026-27/000001', 'Sale']);
  });
  await t('not a rail bill: the entry number; unknown: words, never the id', async () => {
    const rows = [{ narration: 'Goods returned against bill ' + ENTRY }, { narration: 'Goods returned against bill ' + BILL }];
    await N.saidAll(handle({}, { [ENTRY]: 'MJ/2026-27/000002' }), 'e1', rows, 'narration');
    assert.deepStrictEqual(rows.map((r) => r.narration), ['Goods returned against bill MJ/2026-27/000002', 'Goods returned against bill an earlier bill']);
    assert.ok(!rows.some((r) => N.idsOf(r.narration).length));
  });
  await t('the read fails closed: a refused lookup throws (never a half-said page that leaks the id, never a swallowed error)', async () => {
    const rows = [{ what: 'Goods returned against bill ' + BILL }];
    await assert.rejects(N.saidAll({ query: async () => { throw new Error('database down'); } }, 'e1', rows, 'what'), /database down/);
  });
  await t('a page with no id costs no read', async () => {
    let reads = 0;
    await N.saidAll({ query: async () => { reads++; return { rows: [] }; } }, 'e1', [{ what: 'Sale' }], 'what');
    assert.strictEqual(reads, 0);
  });
  await t('the three doors call the one reader (ledger lines, party statement, Day book)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-ledger-read.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-statement-read.js'), 'utf8');
    assert.ok(/saidAll\((?:h|handle), (?:e|entity), lines, 'what'\)/.test(src) && /saidAll\((?:h|handle), e, entries, 'narration'\)/.test(src) && /namesOf\((?:h|handle), (?:e|entity), (?:st|stated)\.rows\.map/.test(src) && fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-statement-line.js'), 'utf8').includes('.inWords(item.narration, said)')); /* the party statement's line moved to lib/books-statement-line.js */
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exitCode = fail ? 1 : 0;
})();
