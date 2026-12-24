// @guard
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
const { shownRef, shownBill, billWords, refWords } = require('../lib/books-bill-ref');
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
    ok('shownBill: unnamed reads "an earlier bill", and so does a keyed bill with no entry of its own (INVNO-1223: never the client key)', [await shownBill(noEntryRead, 'e', [], ID), await shownBill(noEntryRead, 'e', [], 'ev:expense:K1')], ['an earlier bill', 'an earlier bill']);
    ok('shownRef: a keyed expense bill with no entry says words, never the client key (INVNO-1223)', await shownRef(noEntryRead, 'e', [], 'ev:expense:K1'), 'an earlier bill');
    ok('shownRef: a keyed bill says the entry number its entry got', await shownRef({ query: async () => ({ rows: [{ source_ref: 'ev:expense:K1', entry_no: 'MJ/2026-27/000002' }] }) }, 'e', [], 'ev:expense:K1'), 'MJ/2026-27/000002');
  } finally { store.billNos = real; }
  ok('billWords: a numbered bill', billWords('INV-7', '2026-11-05'), 'Bill INV-7');
  ok('billWords: no number says so, with the day when known', billWords(null, '2026-11-05'), 'A bill without a number dated 2026-11-05');
  ok('billWords: no number, no day', billWords(undefined), 'A bill without a number');
  ok('billWords: a number that is an id is no number', billWords(ID, '2026-11-05'), 'A bill without a number dated 2026-11-05');
  ok('billWords never carries an id', [billWords(ID), billWords(''), billWords(null), billWords(undefined)].some((words) => UUID.test(words)), false);
  ok('refWords: a readable ref stays, an id says "with no number"', [refWords('B/7'), refWords(ID), refWords(null)], ['B/7', 'with no number', 'with no number']);

  /* 2 · static: the narration builders (the sentences a person reads) */
  const ID_IN_SENTENCE = /\b(?:Bill|bill|Credit note|Sale|sale|against)\s*'\s*\+\s*\(?\s*[\w.()|' ]*?\b(?:chit_id|against_ref|entry_id|bill_id|doc_id|base\.ref|\.id)\b/;
  const ID_IN_NARRATION_FIELD = /\b(?:narration|description)\b\s*[:=][^\n]*(?:\+|\$\{)[^\n]*\b(?:chit_id|entry_id|bill_id|against_ref|\.id)\b/;
  const lib = (file) => read(file).split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
  const said = (line) => line.replace(/refWords\([^)]*\)|billWords\([^)]*\)/g, ''); /* an id passed through the namer is the fix, not a leak */
  const ENGINES_COPY = (file) => /DO NOT EDIT HERE/.test(read(file).slice(0, 300)); /* adopted from chitbridge-engines: fixed there, never here */
  const OPERATOR_ONLY = { 'chit-bill-step.js': 'an operator incident line: the first 8 characters of a chit id, never shown to a shop' }; /* known list: FINE */
  const everyLibFile = fs.readdirSync(path.join(__dirname, '..', 'lib')).filter((file) => /\.js$/.test(file) && !ENGINES_COPY(file) && !OPERATOR_ONLY[file]);
  ok('the scan reaches every lib file (not a hand-picked six)', everyLibFile.length > 100 && ['books.js', 'tax-copy.js', 'books-hooks.js', 'books-payment-advice.js', 'books-pack.js'].every((file) => everyLibFile.indexOf(file) >= 0), true);
  const leaks = everyLibFile.flatMap((file) => lib(file).map(said).filter((line) => ID_IN_SENTENCE.test(line) || ID_IN_NARRATION_FIELD.test(line)).map((line) => file + ': ' + line.trim().slice(0, 110)));
  ok('no narration builder in lib splices a bill id (chit_id, against_ref, entry_id, base.ref, .id) into words', leaks, []);
  /* files whose `ref` can be a chit id (a bill sent with no number is held under it): a bare ref, `.ref` or `bill_no || against_ref` spliced into words must go through refWords */
  const BARE_REF = /\b(?:[Bb]ill|bills|Credit note|[Ss]ale)\s*'\s*\+\s*\(?\s*(?:[\w.]*\bref\b|[\w.]*bill_no\s*\|\|(?!\s*''))|\.map\(\(item\) => item\.bill_no \|\| item\.against_ref\)/;
  const bareLeaks = ['books-hooks.js', 'books-payment-advice.js', 'parallel-run.js'].flatMap((file) => lib(file).map(said).filter((line) => BARE_REF.test(line)).map((line) => file + ': ' + line.trim().slice(0, 110)));
  ok('no bare ref / bill_no || against_ref reaches a sentence in the files where a ref can be an id', bareLeaks, []);
  ok('the hand-fixed sites say a bill through refWords/billWords', [read('books-hooks.js'), read('books-payment-advice.js')].every((text) => /refWords/.test(text)), true);
  ok('tax-copy.js names a bill only through billWords', lib('tax-copy.js').filter((line) => /'Bill '/.test(line)).length, 0);
  ok('books.js: the payment note and the debit refusal go through shownBill', (read('books.js').match(/books-bill-ref'\)\.shownBill\(handle, entity, have, String\(entryEvent\.against_ref\)\)/g) || []).length, 1);
  ok('books-pack.js: the pack reads its ledger narrations through saidAll before building', /saidAll\(handle, entity, await Store\.ledgerLines\([^\n]*'narration'\)/.test(read('books-pack.js')), true);
  ok('lib/bookpack.js is the engines copy: no api edit (its rows arrive already said)', /DO NOT EDIT HERE/.test(read('bookpack.js').slice(0, 300)), true);

  /* 3 · the known list: a P-D fault is fixed, never listed */
  const known = JSON.parse(fs.readFileSync(path.join(__dirname, 'patterns-known.json'), 'utf8')).entries;
  ok('patterns-known.json holds no "SAME FAULT" for pattern PD', known.filter((entry) => /^PD /.test(entry.fp) && entry.verdict === 'SAME FAULT').map((entry) => entry.fp), []);
  console.log('\nnarration-no-uuid-guard: ' + checks + ' checks');
})().catch((e) => { console.log('   FAIL ' + e.message); process.exitCode = 1; });
