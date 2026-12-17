// @guard
/**
 * tests/statement-not-found-404.test.cjs - lane errcode-bank-1217 (errcap 17 Dec, finding 2): a posting door that names a statement file not kept in this shop raises STATEMENT_NOT_FOUND with 404
 * (lib/bank-statement-undo.fileColumn); the books' refusal mapper answered it 422 through the general refused rule. The registered answer is 404 (docs/ERROR-CODES.md), declared on the routes' contract.
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const assert = require('assert');
const fs = require('fs'), path = require('path');
const Contract = require('../lib/books-contract'), Undo = require('../lib/bank-statement-undo');
const FILE = '00000000-0000-4000-8000-000000000001';
(async () => {
  let thrown = null;
  const db = { async query(sql) { if (/FROM bank_statement_file/.test(sql)) return { rows: [] }; throw new Error('unexpected: ' + sql.slice(0, 60)); } };
  require('../lib/schema').hasColumn = async () => true;
  try { await Undo.fileColumn(db, 'e1', { file_id: FILE, source_ref: 'bank:abcdef0123456789abcdef01-1' }, []); } catch (error) { thrown = error; }
  assert.ok(thrown && thrown.code === 'STATEMENT_NOT_FOUND', 'the raise site is unchanged: ' + (thrown && thrown.message));
  const answer = Contract.refusalOf(thrown, { id: 'r1' });
  assert.strictEqual(answer.status, 404, 'answers 404, not 422');
  assert.strictEqual(answer.code, 'STATEMENT_NOT_FOUND');
  assert.ok(/not kept in this shop/.test(answer.detail), answer.detail);
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-contract.js'), 'utf8');
  for (const route of ["'POST /entries'", "'POST /events'"]) {
    const line = src.split('\n').find((l) => l.trim().startsWith(route + ':'));
    assert.ok(line && /inline: \[[^\]]*404/.test(line), route + ' declares 404 inline so OpenAPI shows STATEMENT_NOT_FOUND');
  }
  console.log('statement-not-found-404: 1 passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
