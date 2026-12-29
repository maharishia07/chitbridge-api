// @guard
'use strict';
/**
 * tests/books-pl-by-schema-1218.test.cjs — GET /pl?by= REFUSES A WORD IT DOES NOT KNOW AT THE SCHEMA (error capture, lane error-capture-1218b).
 * BY_UNKNOWN was removed because the route's schema enum answers INVALID_INPUT before lib/books-pl-columns could. This pins that: the contract lists exactly month and quarter, a junk word fails the schema
 * as a WRONG_VALUE on `by`, and the lib no longer carries a second refusal.
 * It goes red when: the enum on `by` is loosened (the junk word would then be read as "no columns", silently) · the lib grows its own refusal again.
 * CARD      14-accounting/statements-tb-pandl-bs-party-statement
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let n = 0;
const contract = require('../lib/books-contract'), validate = require('../middleware/validate');
const bound = contract.ROUTES['GET /pl'].queryBounds.by;
assert.deepStrictEqual(bound.enum, ['month', 'quarter', 'half', 'year']); n++; /* requirements 16 (27 Dec): half years and years */
const check = validate.urlEngine.compile({ type: 'object', properties: { by: bound } });
assert.strictEqual(check({ by: 'month' }), true); n++;
assert.deepStrictEqual(validate.errorsOf(check, { by: 'zz' }).map((item) => [item.field, item.code]), [['by', 'WRONG_VALUE']]); n++;
const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-pl-columns.js'), 'utf8');
assert.ok(!/BY_UNKNOWN/.test(source), 'the lib carries no BY_UNKNOWN'); n++;
console.log(n + ' passed, 0 failed');
