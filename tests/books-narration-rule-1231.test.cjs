// @guard
'use strict';
/* a rule's entry is read as the bank's words, old sentence or new; the mark comes from the run record, never from the words. No database */
const assert = require('assert');
const Module = require('module');
const path = require('path');

const RUNS = new Map([['e1', { entry_id: 'e1', limit_minor: '20000', currency: 'AUD' }]]);
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === './bank-rules-rows') return { runsOfEntries: async () => RUNS };
  return load.apply(this, arguments);
};
const said = require(path.join(__dirname, '..', 'lib', 'books-narration.js'));

const OLD = 'Posted by rule 6ecf7a9e, version 2026-12-31';
const cases = [
  ['old sentence', OLD + ': WESTGATE FUEL', 'WESTGATE FUEL'],
  ['new sentence is left as it is', 'Bank statement 2026-12-31: WESTGATE FUEL', 'Bank statement 2026-12-31: WESTGATE FUEL'],
  ['old sentence, no words', OLD, said.NO_WORDS],
  ['old sentence, a very long bank text', OLD + ': ' + 'WESTGATE FUEL '.repeat(8).trim(), 'WESTGATE FUEL '.repeat(8).trim()],
  ['a corrected old entry keeps its lead', 'Correction of MJ/1 (reversed by MJ/2): ' + OLD + ': WESTGATE FUEL', 'Correction of MJ/1 (reversed by MJ/2): WESTGATE FUEL'],
  ['a person\'s own words are never cut', 'Rent, ' + OLD + ': note', 'Rent, ' + OLD + ': note'],
  ['nothing', null, null]
];
for (const [name, stored, shown] of cases) {
  assert.strictEqual(said.inWords(stored), shown, name);
  if (name !== 'a person\'s own words are never cut') assert.ok(!/rule [0-9a-f]{8}/i.test(String(said.inWords(stored))), name + ': no number of a rule is read out');
  console.log('ok ' + name);
}

(async () => {
  const rows = [{ entry_id: 'e1', narration: OLD + ': WESTGATE FUEL' }, { entry_id: 'e2', narration: 'QUILLSTONE COURIERS' }];
  await said.saidAll(null, 'shop', rows, 'narration');
  assert.strictEqual(rows[0].narration, 'WESTGATE FUEL', 'a page with no id in it is still rewritten');
  await said.markByRule(null, 'shop', rows);
  assert.deepStrictEqual(rows[0].by_rule, { limit_minor: 20000, currency: 'AUD' }, 'the limit of the posting, and no number of the rule');
  assert.ok(!('by_rule' in rows[1]), 'a hand entry has no mark');
  console.log('ok saidAll and markByRule');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
