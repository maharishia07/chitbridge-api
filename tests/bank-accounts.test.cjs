// @guard
'use strict';
/**
 * CARD  16-finance/bank-reconciliation-and-bank-rail
 * OWNER cb-settings · RISK personal-data
 * tests/bank-accounts.test.cjs — the parts of lib/bank-accounts that need no database: the older doors' refusal, which rows are numbers,
 * a held section's id and which account numbers a statement may name. The acts through the real doors: the server check of the same name.
 */
const assert = require('./support/counted-assert.cjs');
/* a stand-in for the vault write and the Accounts read, for the day a change and a retire are dated with */
let held_vault = null;
const stand = (name, exported) => { const file = require.resolve(name); require.cache[file] = { id: file, filename: file, loaded: true, exports: exported }; };
const shopRow = { query: async () => ({ rows: [{ zone: 'Australia/Sydney' }] }) };
stand('../lib/vault-locked', { changeVaultLocked: async (entity, by, work) => (await work(held_vault, shopRow)).answer, opened: (vault) => vault });
stand('../lib/books', { settingOf: async () => null });
const accounts = require('../lib/bank-accounts');
const history = require('../lib/bank-history');
const held = require('../lib/bank-account-held');

const row = (tag, value) => ({ name: tag, value, tag });
const bank = (rows) => ({ sections: [{ type: 'bank', label: 'Everyday', rows }] });
const before = bank([row('account_no', '123456789')]);

assert.doesNotThrow(() => accounts.refuseBankEdit(before, bank([row('account_no', '123456789')])), 'an unchanged section passes the older door');
assert.throws(() => accounts.refuseBankEdit(before, bank([row('account_no', '987654321')])), { code: 'BANK_EDIT_ON_SETTINGS', status: 409 });
assert.throws(() => accounts.refuseBankEdit(before, { sections: [] }), { code: 'BANK_EDIT_ON_SETTINGS' });

assert.deepStrictEqual(history.changes(before, bank([row('account_no', '123456789'), row('account_ref', 'abc-12345678'), row('ledger_id', '66666666-aaaa-4bbb-8ccc-000000000001'), row('retired_on', '2026-12-31')])), [], 'the account id, the ledger id and the retired day are not bank numbers');
assert.deepStrictEqual(history.changes(before, bank([row('account_no', '555500001111'), row('account_was', '123456789')])), [{ before: { field: 'account_no', last4: '6789' }, after: { field: 'account_no', last4: '1111' } }], 'one change of number is one row');

assert.strictEqual(accounts.refOf(before.sections[0]), accounts.refOf(before.sections[0]));
assert.ok(accounts.refOf(before.sections[0]).startsWith('held-'));
/* the reference is made from what the reader sees: the last four of a number, the rest of the section as shown */
const seen = (number, bankName) => accounts.refOf(bank([row('account_no', number), row('account_was', '00' + number), row('bank_name', bankName)]).sections[0]);
assert.strictEqual(seen('123456789', 'East Bank'), seen('000006789', 'East Bank'), 'the same last four is the same reference');
assert.notStrictEqual(seen('123456789', 'East Bank'), seen('123456780', 'East Bank'), 'another last four is another reference');
assert.notStrictEqual(seen('123456789', 'East Bank'), seen('123456789', 'West Bank'), 'a shown detail is part of it');
assert.deepStrictEqual(held.heldOf(bank([row('account_no', '555500001111'), row('account_was', '123456789')])), [{ tail: '1111' }, { tail: '6789' }]);
assert.deepStrictEqual(held.heldOf(bank([row('account_no', '123456789'), row('retired_on', '2026-12-31')])), [], 'a retired account takes no statement');

/* the shop's day, not the server's: 23:00 UTC on the 14th is already the 15th in Sydney */
(async () => {
  process.env.SHOP_CLOCK_ALLOW = '1';
  require('../lib/shop-clock').set('2026-06-14T23:00:00Z');
  const fresh = () => { held_vault = bank([row('account_no', '123456789'), row('account_ref', 'abc-12345678')]); return held_vault.sections[0]; };
  const changed = fresh();
  await accounts.change('shop', 'abc-12345678', { account_no: '555500001111' }, 'owner');
  assert.strictEqual(changed.rows.find((one) => one.tag === 'account_was').name, 'Number until 2026-06-15');
  const retired = fresh();
  await accounts.retire('shop', 'abc-12345678', 'owner');
  assert.strictEqual(retired.rows.find((one) => one.tag === 'retired_on').value, '2026-06-15');
  /* two sections that read alike are two accounts: each has its own reference */
  held_vault = { sections: [bank([row('account_no', '123456789')]).sections[0], bank([row('account_no', '999956789')]).sections[0]] };
  const [first, second] = held_vault.sections, alike = accounts.refOf(second), dated = (section) => section.rows.some((one) => one.tag === 'retired_on');
  await accounts.retire('shop', alike, 'owner');
  assert.deepStrictEqual([dated(first), dated(second)], [true, false]);
  await accounts.retire('shop', alike + '-2', 'owner');
  assert.deepStrictEqual([dated(first), dated(second)], [true, true]);
  assert.notStrictEqual(accounts.refOf(first), accounts.refOf(second));
  console.log('  ok  bank accounts: what needs no database');
})().catch((failure) => { console.error(failure); process.exitCode = 1; });
