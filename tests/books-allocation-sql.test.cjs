'use strict';
/**
 * tests/books-allocation-sql.test.cjs — lib/books-allocation-sql.js: the ONE SQL question "was this allocation row taken back?".
 * RULES  (1) the text is a boolean EXISTS over party_item that names the caller's alias for entity_id and item_id and the reversal row's kind and target
 *        (2) refusal path: an alias that is not a plain table alias is refused (it goes into a query) — fail closed, nothing is built
 *        (3) the two readers (lib/books-cash-docs.js allocationRows, lib/books-store.js paymentAllocations) use this one text, none holds a second copy
 * Offline. Run: node tests/books-allocation-sql.test.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { reversedSql } = require('../lib/books-allocation-sql');
let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('  ok   ' + name); };

t('unit-per-rule: the text names the caller\'s alias and the reversal row\'s kind and target', () => {
  const text = reversedSql('a');
  assert(/^EXISTS \(SELECT 1 FROM party_item r WHERE /.test(text));
  assert(text.includes("r.entity_id = a.entity_id") && text.includes("r.ref_kind = 'reversal'") && text.includes("r.reverses_kind = 'allocation'") && text.includes('r.reverses = a.item_id::text'));
  assert(reversedSql('pi').includes('pi.item_id::text'));
});
t('refusal-path: an alias with a quote, a space or a semicolon is refused', () => {
  ['a; DROP TABLE x', "a'", 'a b', '', '1a', null].forEach((bad) => assert.throws(() => reversedSql(bad), /plain table alias/));
});
t('fail-closed: a refused alias builds no text at all', () => {
  let built = null;
  try { built = reversedSql('x y'); } catch (_) { /* refused */ }
  assert.strictEqual(built, null);
});
t('the two readers use this one text (no second copy of the reversal rule)', () => {
  const API = path.join(__dirname, '..');
  const docs = fs.readFileSync(path.join(API, 'lib', 'books-cash-docs.js'), 'utf8'), store = fs.readFileSync(path.join(API, 'lib', 'books-store.js'), 'utf8');
  assert(docs.includes("books-allocation-sql") && store.includes("books-allocation-sql"));
  assert(!/r\.reverses_kind = 'allocation'/.test(docs) && !/r\.reverses_kind = 'allocation'/.test(store));
});
console.log('\n' + pass + ' passed, 0 failed');
