'use strict';
// @guard
/**
 * tests/acc-668-counter-bill-purpose.test.cjs — ACC-668: ONE list of a counter BILL's purposes (lib/tax-copy isCounterBillPurpose).
 * A counter credit note carries a bill_no and a till too; a place that asks only "did a counter issue it" turns the note into a second bill on the buyer's side.
 * Fails when one of the three places stops reading the list, or the list is written again as a pattern anywhere in lib/ or routes/.
 * NOT COVERED: the SQL spellings of the shop's own bills (lib/books-store counterBills, IN ('order','offer','subscription')).
 * Run: node tests/acc-668-counter-bill-purpose.test.cjs
 */
const fs = require('fs'),
  path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
let bad = 0,
  ran = 0;
const check = (cond, said) => {
  ran++;
  if (!cond) bad++;
  console.log((cond ? '  ok  ' : '  XX  ') + said);
};
const PATTERN = '(order|offer|subscription)';
const homes = [];
for (const dir of ['lib', 'routes'])
  for (const name of fs.readdirSync(path.join(ROOT, dir)).filter((file) => file.endsWith('.js')))
    read(path.join(dir, name)).split(PATTERN).slice(1).forEach(() => homes.push(dir + '/' + name));
check(homes.join() === 'lib/tax-copy.js', 'the pattern is written once, in lib/tax-copy.js: ' + homes.join());
check(/counterIssued\(h\.business_json\) && isCounterBillPurpose\(/.test(read('lib/tax-copy.js')), 'tax-copy billReceived reads the list');
check(/require\('\.\/tax-copy'\)\.isCounterBillPurpose\(/.test(read('lib/books-hooks.js')), 'books-hooks reads the list');
check(/!taxCopy\.isCounterBillPurpose\(sendState\.purpose/.test(require('../tools/chits-files.cjs').read(require('path').join(__dirname, '..'))),'the bill copy at send reads the list');
/* the till's door is unchanged: a till key with a note outward is refused by its shape (403 TILL_SEND_REFUSED), before any read */
const customer = '00000000-0000-4000-8000-000000000001';
require('../lib/chits-till-send')
  .tillMaySend('shop', [{ entity_id: customer, role: 'to' }], { purpose: 'credit_note', business_json: { bill_no: 'CN1', till: { id: 'C1' }, customer: { entity_id: customer } } })
  .then((verdict) => {
    check(!!(verdict && verdict.refuse), 'a till key sending a note outward is refused: ' + JSON.stringify(verdict));
    console.log('one list of counter bill purposes: ' + (ran - bad) + ' passed, ' + bad + ' failed');
    process.exitCode = bad ? 1 : 0;
  });
