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
assert.deepStrictEqual(writers.sort(), ['governance.js', 'integrations.js', 'till.js'], 'a new writer of the vault needs the gate and a line here');
assert.ok(writers.every((file) => /bankFacts\.gate\(/.test(source(file))), 'each writer route has the gate');
/* the counter's door writes only its own field list; none of them is a bank field */
const tillFields = source('till.js').split('\n').find((line) => line.startsWith('const TILL_SHOP_FIELDS ='));
assert.ok(tillFields && !/upi_id|payid|account_no|bank_account|account_number|iban|bsb|ifsc|swift/.test(tillFields), 'the counter saves no bank field: ' + tillFields);
const answering = source('governance.js').split('\n').filter((line) => /res\.json\(.*\b(vault:|profile:)/.test(line));
assert.strictEqual(answering.length, 5, 'the answers that carry a vault, counted: ' + answering.length);
assert.ok(answering.every((line) => /bankFacts\.cut|vault: held\.vault|vault: saved\.vault, version: saved\.vault_version/.test(line)), answering.join('\n'));
assert.strictEqual((source('governance.js').match(/bankFacts\.cutProfile\(req/g) || []).length, 4);
assert.strictEqual((source('governance.js').match(/bankFacts\.cutVault\(req/g) || []).length, 1);
assert.strictEqual((source('integrations.js').match(/bankFacts\.cutMap\(req/g) || []).length, 2);
assert.ok(/cutProfile\(req, profile\)/.test(fs.readFileSync(path.join(__dirname, '..', 'lib', 'entities-me-read.js'), 'utf8')), 'the me include cuts too');
console.log('  ok  each door asks the one helper');

/* refusal path and fail closed: a request the gate cannot judge is refused like a change, and nothing runs after it; the owner passes */
(async () => {
  const asked = { status: 0, passed: false };
  const res = { statusCode: 200, status(code) { asked.status = code; return this; }, setHeader() {}, set() { return this; }, type() { return this; }, json() { return this; }, send() { return this; }, end() { return this; }, getHeader() {} };
  const unreadable = bank.gate(async () => { throw new Error('the vault could not be read'); });
  await unreadable(Object.assign(person({}), { method: 'PUT', originalUrl: '/x', headers: {} }), res, () => { asked.passed = true; });
  assert.strictEqual(asked.status, 403, 'refusal path: what cannot be judged is refused');
  assert.strictEqual(asked.passed, false, 'fail closed: the write does not run');
  await unreadable(owner, res, () => { asked.passed = true; });
  assert.strictEqual(asked.passed, true, 'the owner passes without the question');
  console.log('  ok  fail closed');

  /* the statement check counts the same rows as the write gate: a row it reads, added to a bank section by someone else than the owner, is a change */
  const holder = require('../lib/bank-account-held');
  const kept = JSON.parse(JSON.stringify(vault));
  holder.vaultOf = async () => kept;
  const gate = bank.gate((req) => bank.vaultChanges('shop', req.body));
  const save = async (rows) => {
    const body = JSON.parse(JSON.stringify(vault));
    body.sections[0].rows.push(...rows);
    asked.status = 0; asked.passed = false;
    await gate(Object.assign(person({ hat: 'act' }), { method: 'PUT', originalUrl: '/x', headers: {}, body }), res, () => { asked.passed = true; });
    return asked.passed ? 200 : asked.status;
  };
  assert.strictEqual(await save([]), 200, 'the vault sent back as held passes');
  for (const [tag, value] of [['retired_on', '2026-12-01'], ['ledger_id', '66666666-aaaa-4bbb-8ccc-000000000001'], ['account_was', '1234']])
    assert.strictEqual(await save([{ name: tag, value, tag }]), 403, 'a ' + tag + ' row added by another seat is refused');
  console.log('  ok  the rows the statement check reads');
})().catch((e) => { console.error(e); process.exitCode = 1; });
