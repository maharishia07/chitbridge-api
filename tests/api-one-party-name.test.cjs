// @guard
/**
 * CB API — ONE party-name rule (BW-04 follow-up; Athi 4 Dec: two methods = one helper). Offline source guard, the twin of the web tests/crm-one-name.test.cjs.
 * A party row is named by lib/party-key.partyName (nickname, else name, else display_name — the same order as web partyNameOf). A NEW inline
 * `nickname || …` / `… || nickname` pick in lib/ or routes/ is a second method and fails here. The two sanctioned files only write the nickname field.
 * CARD      04-crm/crm-party-list
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
const PICK = /nickname\s*\|\||\|\|\s*[A-Za-z_.]*nickname/;
const NOT_PARTY_ROWS = {
  'lib/books-cashflow.js': 'SURVIVOR: a proposal name pick (datedSide/project are over the complexity limit; point it at partyName when that file is refactored)',
  'lib/sides.js': 'SURVIVOR: the co-assist party rows (statements/build over the complexity limit; point it at partyName when refactored)',
  'lib/party-fields.js': 'the nickname field own writer (null when empty)', 'routes/relationships.js': 'the nickname field own writer (sanitise, null when empty)' };
const stray = [];
for (const dir of ['lib', 'routes']) for (const file of fs.readdirSync(path.join(API, dir)).filter((name) => name.endsWith('.js'))) {
  const key = dir + '/' + file;
  if (key === 'lib/party-key.js' || NOT_PARTY_ROWS[key]) continue;
  fs.readFileSync(path.join(API, key), 'utf8').split('\n').forEach((line, index) => { if (PICK.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)) stray.push(key + ':' + (index + 1) + ' ' + line.trim().slice(0, 90)); });
}
assert.deepStrictEqual(stray, [], 'a second party-name method (use lib/party-key.partyName): ' + stray.join(' | '));
const { partyName } = require(path.join(API, 'lib', 'party-key'));
assert.strictEqual(partyName({ nickname: 'Dee', name: 'Delta Deli', display_name: 'D' }), 'Dee');
assert.strictEqual(partyName({ name: 'Delta Deli', display_name: 'D' }), 'Delta Deli');
assert.strictEqual(partyName({ display_name: 'Delta' }), 'Delta');
assert.strictEqual(partyName({ nickname: 'Dee', name: 'Delta Deli' }, { for: 'document' }), 'Delta Deli', 'a document leads with the registered name');
assert.strictEqual(partyName({ nickname: 'Dee' }, { for: 'document' }), 'Dee');
const booksRoute = fs.readFileSync(path.join(API, 'routes', 'books.js'), 'utf8');
assert.ok(/partyName\(partyRow, \{ for: 'document' \}\)/.test(booksRoute), 'routes/books.js partyOf (payment advice, party statement) names the party in the DOCUMENT form');
assert.ok(!/partyName\(partyRow\)/.test(booksRoute), 'a document reader must not use the screen form');
for (const file of ['lib/books-pack.js', 'lib/books-payment-advice.js']) assert.ok(/partyName\([a-z]+, \{ for: 'document' \}\)/.test(fs.readFileSync(path.join(API, file), 'utf8')), file + ' goes out of the shop: the DOCUMENT form (registered name first)');
assert.strictEqual(partyName({}), null); assert.strictEqual(partyName(null), null);
console.log('  ok  one party-name rule: 6 checks');
