/**
 * nw15-in-unregistered-return-words.test.cjs — NW-15 (night walk 3 Dec 2026, IN NIGHT-03, not registered for GST): the GST close screen said "Your GSTR-1 and GSTR-3B are made from
 * your bills, not from these books. Close and pay the month's GST here." to a shop that said it is NOT registered, while AU and AE say "no BAS / no VAT return to lodge".
 * ONE SENTENCE: books-return-registration.notRegisteredWhy (the AU and AE pages' own) for every pack, the rail-made return (India) included.
 * HAND: IN, unregistered → "This shop is not registered for GST, so there is no GST return to lodge."; IN, registered or unknown → the rail sentence (unchanged).
 * GUARD: drop the registration from GET /returns' rail answer and this goes red.
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const lib = (name) => path.join(__dirname, '..', name);
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };
const src = fs.readFileSync(lib('routes/books.js'), 'utf8');
const at = src.indexOf('\nfunction returnFromRailAnswer(');
assert.ok(at >= 0, 'returnFromRailAnswer is in routes/books.js');
const answerOf = new Function('require', src.slice(at, src.indexOf('\n}\n', at) + 3) + '\nreturn returnFromRailAnswer;')((name) => require(lib(name.replace(/^\.\.\//, ''))));
const RAIL = { code: 'RETURN_FROM_RAIL', pack: 'IN', message: 'rail' };
ok('IN, said not registered: the sentence AU and AE say, no GSTR to make', () => {
  const answer = answerOf(RAIL, 'unregistered');
  assert.strictEqual(answer.why, require(lib('lib/books-return-registration')).notRegisteredWhy('IN', 'GST return'));
  assert.ok(/^This shop is not registered for GST, so there is no GST return to lodge\.$/.test(answer.why), answer.why);
  assert.strictEqual(answer.form, null);
});
ok('the other direction: registered or never said → the rail sentence, unchanged', () => {
  for (const registration of ['regular', 'unknown', null]) assert.ok(/GSTR-1 and GSTR-3B are made from your bills/.test(answerOf(RAIL, registration).why), String(registration));
});
ok('GET /returns hands the shop\'s answer (the one reader, country-setup.registrationOfShop) to the rail answer', () => {
  assert.ok(/returnFromRailAnswer\(err, await require\('\.\.\/lib\/country-setup'\)\.registrationOfShop\(ctx\(req\)\)/.test(src));
});
console.log(n + ' passed');
