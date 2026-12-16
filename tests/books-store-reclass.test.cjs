// @guard
/**
 * books-store-reclass.test.cjs — MOVEIN-RECLASS-1: the two statements of the class links (lib/books-store-reclass.js), against a stub handle.
 * Rules held: before b940 runs (no table) the read answers [] and issues NO query, so every report reads the chart as it always did (fail closed to the old behaviour, never a 500);
 * the read is scoped by entity and joins the ledger's own code; the write is one INSERT carrying the five class columns and the reason, returns the new id, and is never an UPDATE (the table is insert-only: the grants refuse it).
 * A refused write (a database error, e.g. a code taken twice) is thrown, never swallowed.
 */
'use strict';
process.env.DATABASE_URL = '';
const assert = require('assert');
const schema = require('../lib/schema');
let pass = 0;
const check = async (name, fn) => { await fn(); pass++; console.log('   ok   ' + name); };
(async () => {
  const calls = [];
  const handle = (rows, boom) => ({ query: async (text, params) => { calls.push({ text, params }); if (boom) throw boom; return { rows }; } });
  const real = schema.hasTable;
  try {
    schema.hasTable = async () => false;
    const store = require('../lib/books-store-reclass');
    await check('no table yet: the links read is [] and asks the database nothing', async () => {
      assert.deepStrictEqual(await store.reclassLinks(handle([{ x: 1 }]), 'e1'), []);
      assert.strictEqual(calls.length, 0);
    });
    schema.hasTable = async () => true;
    await check('the table is there: one read scoped by entity, joined to the ledger code', async () => {
      const rows = await store.reclassLinks(handle([{ reclass_id: 'r1', code: '1500' }]), 'e1');
      assert.strictEqual(rows[0].code, '1500');
      assert.ok(/WHERE r\.entity_id = \$1/.test(calls[0].text) && /JOIN ledger_account/.test(calls[0].text) && calls[0].params[0] === 'e1');
    });
    await check('the write is one INSERT (never an UPDATE), returns the id, and carries the reason and the five class columns', async () => {
      calls.length = 0;
      const id = await store.insertReclass(handle([{ reclass_id: 'r9' }]), 'e1', { account_id: 'a1', effective_from: '2027-01-01', to_parent_id: 'g1', nature: 'expense', role: null, sch3_line: 'Expenses', saft_grouping: 'EXPENSE:x', virtual_code: '1199', by: 'u1', why: 'it was depreciation' });
      assert.strictEqual(id, 'r9');
      assert.ok(/^\s*INSERT INTO ledger_reclass/.test(calls[0].text) && !/UPDATE/i.test(calls[0].text));
      assert.deepStrictEqual(calls[0].params.slice(3, 9), ['g1', 'expense', null, 'Expenses', 'EXPENSE:x', '1199']);
      assert.strictEqual(calls[0].params[10], 'it was depreciation');
    });
    await check('a refused write (the database says no) is thrown, never swallowed', async () => {
      const refusal = Object.assign(new Error('duplicate key'), { code: '23505' });
      await assert.rejects(store.insertReclass(handle([], refusal), 'e1', { account_id: 'a1', effective_from: '2027-01-01', to_parent_id: 'g1', nature: 'expense', virtual_code: '1199', why: 'x' }), /duplicate key/);
    });
  } finally {
    schema.hasTable = real;
  }
  console.log(pass + ' passed');
})().catch((error) => { console.log('FAIL ' + (error && error.stack || error)); process.exitCode = 1; });
