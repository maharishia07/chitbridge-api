/**
 * tests/narration-no-uuid-guard.test.cjs — the GUARD of pattern P-D (FABLE-1130C-17): no narration builder can say an internal id (a uuid) to a person.
 * OWNS      (1) the unit proof of the ONE namer lib/books-bill-ref (shownRef, billWords): a uuid in, a number or plain words out · (2) a static grep of the narration builders: no sentence splices a bill's id,
 *           every site reaches the namer, the pack reads its narrations through books-narration.saidAll · (3) the P-D known list holds no "SAME FAULT" left
 * CALLED BY scripts/guards-list-4.cjs · CI guards job. Complements tests/patterns-guard.test.cjs (any NEW id spliced into words) and tests/narration-no-ids.test.cjs (the stored-text enforcer).
 * FLOW      helper unit · source grep of lib/books.js, lib/tax-copy.js, lib/books-pack.js, lib/books-daybook.js · patterns-known.json
 * FAILS WHEN  a narration/note/why/words builder splices chit_id, against_ref, entry_id or .id into a bill sentence · a site stops using shownRef/billWords · the pack hands over a raw ledger narration · a P-D fault is listed instead of fixed
 * CARD      14-accounting/README
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const store = require('../lib/books-store');
const { shownRef, shownBill, billWords } = require('../lib/books-bill-ref');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8');
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const ID = '24db6514-5def-45ba-ae53-a520b74f9a31', ENTRY = '0c1d2e3f-0000-4000-8000-000000000001';
const items = [{ ref: ID, entry_id: ENTRY, amount_minor: 10000 }];
let checks = 0;
const ok = (name, got, want) => { assert.deepStrictEqual(got, want, name); checks++; console.log('   ok   ' + name); };
(async () => {
  /* 1 · the helper, unit: whatever the books know or do not know, no id comes out */
  const real = store.billNos;
  try {
    const entryRead = { query: async () => ({ rows: [{ entry_id: ENTRY, entry_no: 'MJ/2026-27/000001' }] }) }, noEntryRead = { query: async () => ({ rows: [] }) };
    store.billNos = async () => ({ [ID]: 'INV-0042' });
    ok('shownRef: a rail bill says its printed number', await shownRef(entryRead, 'e', items, ID), 'INV-0042');
    store.billNos = async () => ({});
    ok('shownRef: no printed number says the entry number', await shownRef(entryRead, 'e', items, ID), 'MJ/2026-27/000001');
    ok('shownRef: nothing names the bill says words, never the id', await shownRef(noEntryRead, 'e', [], ID), 'an earlier bill');
    ok('shownRef: an entry the books cannot read says words too', await shownRef(noEntryRead, 'e', items, ID), 'an earlier bill');
    ok('shownBill: unnamed reads "an earlier bill", a named one "bill K1"', [await shownBill(noEntryRead, 'e', [], ID), await shownBill(noEntryRead, 'e', [], 'ev:expense:K1')], ['an earlier bill', 'bill K1']);
    ok('shownRef: a keyed expense bill says its reference', await shownRef(noEntryRead, 'e', [], 'ev:expense:K1'), 'K1');
  } finally { store.billNos = real; }
  ok('billWords: a numbered bill', billWords('INV-7', '2026-11-05'), 'Bill INV-7');
  ok('billWords: no number says so, with the day when known', billWords(null, '2026-11-05'), 'A bill without a number dated 2026-11-05');
  ok('billWords: no number, no day', billWords(undefined), 'A bill without a number');
  ok('billWords: a number that is an id is no number', billWords(ID, '2026-11-05'), 'A bill without a number dated 2026-11-05');
  ok('billWords never carries an id', [billWords(ID), billWords(''), billWords(null), billWords(undefined)].some((words) => UUID.test(words)), false);

  /* 2 · static: the narration builders (the sentences a person reads) */
  const ID_IN_SENTENCE = /\b(?:Bill|bill|against)\s*'\s*\+\s*\(?\s*[\w.()|' ]*?\b(?:chit_id|against_ref|entry_id|bill_id|doc_id|\.id)\b/;
  const lib = (file) => read(file).split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
  ['books.js', 'tax-copy.js', 'books-pack.js', 'books-daybook.js', 'books-debit-check.js', 'books-bill-ref.js'].forEach((file) => {
    const bad = lib(file).filter((line) => ID_IN_SENTENCE.test(line)).map((line) => line.trim().slice(0, 120));
    ok(file + ': no sentence splices a bill id (chit_id, against_ref, entry_id)', bad, []);
  });
  ok('tax-copy.js names a bill only through billWords', lib('tax-copy.js').filter((line) => /'Bill '/.test(line)).length, 0);
  ok('books.js: the payment note and the debit refusal go through shownBill', (read('books.js').match(/books-bill-ref'\)\.shownBill\(handle, entity, have, String\(entryEvent\.against_ref\)\)/g) || []).length, 2);
  ok('tax-copy.js: a credit note number is never built from a chit id', lib('tax-copy.js').filter((line) => /doc_no[^\n]*chit_id|chit_id[^\n]*'CN-'/.test(line) && !/reversal_of/.test(line)).length, 0);
  ok('books-pack.js: the pack reads its ledger narrations through saidAll before building', /saidAll\(h, entity, await S\.ledgerLines\([^\n]*'narration'\)/.test(read('books-pack.js')), true);
  ok('lib/bookpack.js is the engines copy: no api edit (its rows arrive already said)', /DO NOT EDIT HERE/.test(read('bookpack.js').slice(0, 300)), true);

  /* 3 · the known list: a P-D fault is fixed, never listed */
  const known = JSON.parse(fs.readFileSync(path.join(__dirname, 'patterns-known.json'), 'utf8')).entries;
  ok('patterns-known.json holds no "SAME FAULT" for pattern PD', known.filter((entry) => /^PD /.test(entry.fp) && entry.verdict === 'SAME FAULT').map((entry) => entry.fp), []);
  console.log('\nnarration-no-uuid-guard: ' + checks + ' checks');
})().catch((e) => { console.log('   FAIL ' + e.message); process.exit(1); });
