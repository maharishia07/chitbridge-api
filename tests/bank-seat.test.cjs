// @guard
'use strict';
/**
 * CARD  16-finance/bank-reconciliation-and-bank-rail
 * OWNER cb-people · RISK personal-data
 * tests/bank-seat.test.cjs — the one helper for the vault's bank numbers, by hand, and every door asking it. No DB, no network
 * (the seats through the real doors: tests/bank-seat.realstack.cjs on a booked box).
 * Run: node tests/bank-seat.test.cjs
 */
const assert = require('./support/counted-assert.cjs');
const fs = require('fs');
const path = require('path');
const bank = require('../lib/bank-facts');

const owner = { identity: { identity_id: 'o', identity_type: 'entity' } };
const person = (extra) => ({ identity: Object.assign({ identity_id: 'p', identity_type: 'actor', parent_entity_id: 'shop', hat: 'manager', access_level: 'editor', whole_entity: true }, extra) });
const vault = { sections: [
  { type: 'bank', label: 'Domestic', rows: [{ name: 'Account', value: '50100244448291', tag: 'account_no' }, { name: 'UPI', value: 'a@bank', tag: 'upi_id' }, { name: 'Old', value: '99887766554433' }, { name: 'Bank', value: 'Example Bank' }] },
  { type: 'identity', label: 'Business identity', rows: [{ name: 'City', value: 'Pune', tag: 'city' }, { name: 'IBAN', value: 'GB00EXAM12345678', tag: 'iban' }] }
] };
const values = (cut) => cut.sections.flatMap((section) => section.rows.map((row) => row.value)).join(' ');

assert.strictEqual(bank.cutVault(owner, vault), vault, 'the owner gets the vault as held');
assert.strictEqual(values(bank.cutVault(person({}), vault)), '****8291 a@bank ****4433 Example Bank Pune ****5678', 'the accountant: last four');
for (const [who, req] of [['a manager of a part', person({ whole_entity: false })], ['staff', person({ hat: 'act' })], ['a view-only manager', person({ access_level: 'viewer' })], ['a key', Object.assign({ api_key: 'k' }, person({}))]])
  assert.strictEqual(values(bank.cutVault(req, vault)), 'a@bank Pune', who + ': no bank list, the payee address stays');
assert.strictEqual(values(vault).includes('50100244448291'), true, 'the held vault is not edited by a cut');
console.log('  ok  what each seat is answered');

const map = { fields: { bank_account: { value: '50100244448291' }, upi_id: { value: 'a@bank' }, ifsc: { value: 'HDFC0001234' }, city: { value: 'Pune' } } };
assert.strictEqual(bank.cutMap(person({}), map).fields.bank_account.value, '****8291');
assert.strictEqual(bank.cutMap(person({ hat: 'act' }), map).fields.bank_account.value, null);
assert.strictEqual(bank.cutMap(person({ hat: 'act' }), map).fields.upi_id.value, 'a@bank');
assert.strictEqual(bank.cutMap(person({ hat: 'act' }), map).fields.city.value, 'Pune');
assert.strictEqual(map.fields.bank_account.value, '50100244448291', 'the held map is not edited');
console.log('  ok  the profile map');

assert.deepStrictEqual(bank.numbersIn(vault), ['account=50100244448291', 'iban' === 'account' ? '' : 'account=GB00EXAM12345678', 'untagged=99887766554433', 'upi_id=A@BANK'].sort());
const respaced = JSON.parse(JSON.stringify(vault));
respaced.sections[0].rows[0].value = '5010 0244 4482 91';
assert.deepStrictEqual(bank.numbersIn(respaced), bank.numbersIn(vault), 'spacing is no change');
const masked = JSON.parse(JSON.stringify(vault));
masked.sections[0].rows[0].value = '****8291';
assert.notDeepStrictEqual(bank.numbersIn(masked), bank.numbersIn(vault), 'a mask sent back is another value');
console.log('  ok  what counts as a change');

/* every route that writes the vault carries the gate; every route that answers it cuts it */
const routes = fs.readdirSync(path.join(__dirname, '..', 'routes')).filter((file) => file.endsWith('.js'));
const source = (file) => fs.readFileSync(path.join(__dirname, '..', 'routes', file), 'utf8');
const writers = routes.filter((file) => /\b(saveVault|patchVault|applyProfileMap|writeVaultBody)\(/.test(source(file)));
assert.deepStrictEqual(writers.sort(), ['governance.js', 'integrations.js'], 'a new writer of the vault needs the gate and a line here');
assert.ok(writers.every((file) => /bankFacts\.gate\(/.test(source(file))), 'each writer route has the gate');
const answering = source('governance.js').split('\n').filter((line) => /res\.json\(.*\b(vault:|profile:)/.test(line));
assert.strictEqual(answering.length, 5, 'the answers that carry a vault, counted: ' + answering.length);
assert.ok(answering.every((line) => /bankFacts\.cut|vault: held\.vault|vault: saved\.vault, version: saved\.vault_version/.test(line)), answering.join('\n'));
assert.strictEqual((source('governance.js').match(/bankFacts\.cutProfile\(req/g) || []).length, 4);
assert.strictEqual((source('governance.js').match(/bankFacts\.cutVault\(req/g) || []).length, 1);
assert.strictEqual((source('integrations.js').match(/bankFacts\.cutMap\(req/g) || []).length, 2);
assert.ok(/cutProfile\(req, profile\)/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'entities-me-read.js'), 'utf8')), 'the me include cuts too');
console.log('  ok  each door asks the one helper');

/* the history: what counts as a change, and a row the database refuses (b993 not run) */
const history = require('../lib/bank-history');
const accessEvents = require('../lib/access-events');
const moved = JSON.parse(JSON.stringify(vault));
moved.sections[0].rows[0].value = '60200355559402';
assert.deepStrictEqual(history.changes(vault, respaced), [], 'spacing writes no history');
assert.deepStrictEqual(history.changes(vault, moved), [{ before: { field: 'account_no', last4: '8291' }, after: { field: 'account_no', last4: '9402' } }]);
assert.deepStrictEqual(history.changes(vault, { sections: [] }).map((one) => one.after), [null, null, null, null], 'a removal says so');
(async () => {
  const lost = accessEvents.lostCount();
  const refusing = { query: async (sql) => { if (/INSERT INTO access_events/.test(sql)) throw Object.assign(new Error('action not allowed'), { code: '23514' }); return { rows: [] }; } };
  await history.write(refusing, 'shop', 'who', history.changes(vault, moved));
  assert.strictEqual(accessEvents.lostCount(), lost + 1, 'the row that could not be written is counted and logged, the save goes on');
  console.log('  ok  the history of a change');
})().catch((e) => { console.error(e); process.exit(1); });
