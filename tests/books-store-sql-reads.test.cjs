// @guard
/**
 * tests/books-store-sql-reads.test.cjs — lib/books-store-sql.js on its own (drift r6): the account_balance reads, hand cases, no DB.
 * OWNS      accountNet (Dr - Cr, hand 700.00 - 250.00 = 450.00 as 45000 minor) · numberOrZero (null and text read 0, never NaN) · the account-grain SQL (party_key = the zero uuid, written once)
 *           · roleNetSql quotes every role (a role with a quote is escaped, never spliced) · a failed read is never swallowed: the db error reaches the caller (fails closed, no figure).
 * CALLED BY scripts/guards.cjs (discovered by the marker above) · CI. No DB, no network.
 * FLOW      a stub db ──▶ the reads of lib/books-store-sql ──▶ the figure or the refusal
 * CARD      16-finance/books-grants
 */
'use strict';
const assert = require('assert');
const sql = require('../lib/books-store-sql');
const ENTITY = '11111111-1111-4111-8111-111111111111';
let fail = 0;
const t = async (name, fn) => { try { await fn(); console.log('   ok   ' + name); } catch (e) { fail++; console.log('   FAIL ' + name + ' — ' + e.message); } };
(async () => {
  await t('accountNet is Dr minus Cr in minor units (hand: 70000 - 25000 = 45000), the entity and account bound, the account grain in the text', async () => {
    let seen = null;
    const db = { query: async (text, values) => { seen = { text, values }; return { rows: [{ dr: '70000', cr: '25000' }] }; } };
    assert.strictEqual(await sql.accountNet(db, ENTITY, 'acct-1'), 45000);
    assert.deepStrictEqual(seen.values, [ENTITY, 'acct-1']);
    assert.ok(seen.text.includes(sql.ACCOUNT_GRAIN), 'the read is at the account grain');
  });
  await t('numberOrZero: null and undefined read 0, a number text reads its value, never NaN', () => {
    assert.strictEqual(sql.numberOrZero(null), 0);
    assert.strictEqual(sql.numberOrZero(undefined), 0);
    assert.strictEqual(sql.numberOrZero('12'), 12);
  });
  await t('the account grain is written once: the zero uuid, in every fragment', () => {
    assert.strictEqual(sql.ACCOUNT_GRAIN, "party_key = '" + sql.ZERO + "'::uuid");
    for (const text of [sql.accountMonthRowsSql('$1'), sql.currencyCountSql('$1'), sql.roleNetSql('$1', ['sales'])]) assert.ok(text.includes(sql.ZERO), text);
  });
  await t('roleNetSql quotes the roles: a quote in a role is doubled, never spliced into the statement', () => {
    const text = sql.roleNetSql('$1', ['sales', "o'x"]);
    assert.ok(text.includes("IN ('sales','o''x')"), text);
  });
  await t('a failed read is refused loudly, never read as 0: the db error reaches the caller (fail closed)', async () => {
    const db = { query: async () => { throw new Error('db down'); } };
    await assert.rejects(() => sql.accountNet(db, ENTITY, 'acct-1'), /db down/);
    await assert.rejects(() => sql.years(db, ENTITY), /db down/);
  });
  console.log(fail ? fail + ' failed' : 'all passed');
  process.exitCode = fail ? 1 : 0;
})();
