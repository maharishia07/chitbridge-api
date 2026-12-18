// @guard
'use strict';
/**
 * tests/movein-held-reason-1218.test.cjs — A HELD JOURNAL NEVER SHOWS THE DATABASE'S OWN WORDS (error capture, lane error-capture-1218b; lib/move-in-ledger.js heldWhy).
 *   A  a statement timeout (pg 57014, "canceling statement due to statement timeout") is held with the REGISTERED code STATEMENT_TIMEOUT and knownerr's shop sentence
 *   B  a refusal thrown on purpose (books refuse: a locked month) keeps its own sentence under the hold code 'refused'
 *   C  an unknown fault says only that nothing was saved: no driver text, no SQL
 *   D  the apply loop reads heldWhy, never error.message
 * It goes red when: the raw message goes back into `why` (A, C) · the registered code is dropped (A) · applyLedger stops using heldWhy (D).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { heldWhy, HOLD } = require('../lib/move-in-ledger');
const registry = require('../docs/error-codes.json');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };

const timeout = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
const a = heldWhy(timeout);
eq(a.code, 'STATEMENT_TIMEOUT', 'A: the registered code');
assert.ok(registry.codes.some((row) => row.code === a.code), 'A: STATEMENT_TIMEOUT is in docs/error-codes.json'); n++;
assert.ok(!/statement|canceling/i.test(a.why), 'A: no driver words: ' + a.why); n++;

const locked = Object.assign(new Error('That month is locked.'), { code: 'PERIOD_LOCKED', refused: true });
eq(heldWhy(locked), { why: 'That month is locked.', code: HOLD.refused }, 'B: a refusal on purpose keeps its sentence');

const unknown = heldWhy(new Error('relation "ledger_lines" does not exist'));
eq(unknown.code, HOLD.refused, 'C: held as refused');
assert.ok(!/relation|ledger_lines/.test(unknown.why), 'C: no SQL words: ' + unknown.why); n++;

const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'move-in-ledger.js'), 'utf8');
assert.ok(/heldWhy\(error\)/.test(source) && !/String\(error\.message \|\| error\)/.test(source), 'D: the apply loop reads heldWhy'); n++;
console.log('movein-held-reason-1218: ' + n + ' checks passed');
