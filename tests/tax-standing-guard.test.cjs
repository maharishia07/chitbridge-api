// @guard
'use strict';
/**
 * tests/tax-standing-guard.test.cjs — FIN-208: one answer to "does this shop collect tax, may it claim it" (tax-facts.taxStandingOn), and a list of the files that still compare the answer themselves.
 * The list may only SHRINK: a new file, or one more compare in a listed file, fails; a compare taken away fails until the number here is lowered. Found by the runner (the @guard mark).
 * CARD      28-platform-and-operations/country-setup
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const facts = require('../lib/tax-facts');

const words = (answer) => facts.taxStandingOn({ answer });
assert.deepStrictEqual(words('regular'), { collects: 'yes', claims: 'yes', ask: false });
assert.deepStrictEqual(words('composition'), { collects: 'no', claims: 'no', ask: false });
assert.deepStrictEqual(words('unregistered'), { collects: 'no', claims: 'no', ask: false });
assert.deepStrictEqual(words('unknown'), { collects: 'unknown', claims: 'unknown', ask: true });
assert.deepStrictEqual(words(null), { collects: 'unknown', claims: 'unknown', ask: false }, 'a shop before b299: not asked, as before');
assert.deepStrictEqual(['regular', 'composition', 'unregistered', 'unknown', null].map(facts.inputCreditOf), [true, false, false, null, null]);

/* the vendored engines carry their own rule and go by release */
const VENDORED = ['lib/posting.js', 'lib/reg-in.js', 'lib/tax.js', 'lib/tax-engine.browser.js', 'lib/bank-recon.js', 'lib/bank-entry.js', 'lib/bank-entry-rated.js'];
const OWNERS = ['lib/tax-facts.js', 'lib/country-setup.js'];
const COMPARE = /(===|!==)\s*'(regular|composition|unregistered)'|input_credit\s*(===|!==)|answer\s*(===|!==)\s*'unknown'/;
const MAY_ONLY_SHRINK = {
  'lib/books-bank-sale.js': 2, 'lib/books-bank-tax.js': 2, 'lib/books-hooks.js': 1, 'lib/books-manual-bill-tax.js': 1,
  'lib/books-manual-tax-ledger.js': 1, 'lib/books-manual.js': 1, 'lib/books-period.js': 1, 'lib/books-start.js': 1, 'lib/books-todo-return-owed.js': 1,
  'lib/chits-parts.js': 1, 'lib/chits-send-bill.js': 1, 'lib/country-setup-merge.js': 1, 'lib/default-tax-rate.js': 2, 'lib/gstr-refusal.js': 1,
  'lib/return-overdue.js': 1, 'lib/services.js': 1, 'lib/tax-lines.js': 4, 'lib/tax-shelf.js': 1
};

const root = path.join(__dirname, '..');
const found = {};
for (const folder of ['lib', 'routes', 'middleware']) {
  for (const name of fs.readdirSync(path.join(root, folder), { recursive: true })) {
    const file = folder + '/' + String(name).replace(/\\/g, '/');
    if (!file.endsWith('.js') || VENDORED.includes(file) || OWNERS.includes(file)) continue;
    const count = fs.readFileSync(path.join(root, file), 'utf8').split('\n').filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line) && COMPARE.test(line)).length;
    if (count) found[file] = count;
  }
}
const places = Object.values(found).reduce((total, count) => total + count, 0); /* each compare it holds against the helper is one check */
assert.ok(places > 0, 'the guard looked at no place: its pattern or its folders are wrong');
assert.deepStrictEqual(found, MAY_ONLY_SHRINK, 'compare the registration through tax-facts.taxStandingOn; if one was removed, lower its number here');
console.log('tax-standing-guard: ' + places + ' checks');
