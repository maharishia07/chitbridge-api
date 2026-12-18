#!/usr/bin/env node
// @guard
// @type: unit
/**
 * error-codes-raisers.test.cjs — every registered error code either has a route that raises it or a mark that says why not (lane errReg, 2 Dec 2026).
 *
 * OWNS      the proof that tools/error-codes.cjs marksProblems fails a code nobody raises and nobody explains: any auditor-circle code (BANK, BOOKS, PARTY, PERIOD ...) at once,
 *           any other code once the count passes unraised_unmarked_max in docs/error-code-marks.json; and that a mark for an unregistered code, an unknown kind or a missing why fails.
 *           The real repo is held to the same rule: the circle has none, the marks file is sound, each mark lands in docs/error-codes.json.
 * CALLED BY scripts/guards-list-2.cjs · CI. No database, no network.
 * FLOW      a small fake repo (register table, api-register, one route) ──▶ marksProblems ──▶ the real repo ──▶ the json carries each mark
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { marksProblems, unraisedUnmarked, readRows, MARK_KINDS, CIRCLE_CODE } = require('../tools/error-codes.cjs');

/* (1) a fake repo: BANK_RAISED is thrown by a route, BANK_ORPHAN and OTHER_ORPHAN are thrown by nothing a route calls */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'raisers-'));
const put = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const table = (codes) => codes.map((code) => ({ code, status: '409', title: 't', shopkeeper: 's', hint: '-', owner_area: 'x', since: '2026-12-02' }));
const rows = table(['BANK_RAISED', 'BANK_ORPHAN', 'OTHER_ORPHAN']);
put('routes/x.js', ["router.get('/a', (req, res) => {", "  res.status(409).json({ code: 'BANK_RAISED' });", '});', "function lonely() { return { status: 409, code: 'BANK_ORPHAN' }; }", ''].join('\n'));
put('docs/api-register.json', JSON.stringify({ routes: [{ key: 'GET /api/x/a', method: 'GET', path: '/api/x/a', file: 'routes/x.js', line: 1, errors: { codes: [] } }] }));
const marks = (body) => put('docs/error-code-marks.json', JSON.stringify(body));

marks({ marks: {}, unraised_unmarked_max: 5 });
assert.deepStrictEqual(unraisedUnmarked(rows, root), ['BANK_ORPHAN', 'OTHER_ORPHAN'], 'a code no route raises, with no mark, is listed');
assert.ok(marksProblems(rows, root).some((line) => /circle codes.*BANK_ORPHAN/.test(line) && !/OTHER_ORPHAN/.test(line)), 'a circle code nobody raises fails at once, whatever the ceiling');

marks({ marks: { BANK_ORPHAN: { mark: 'middleware', why: 'raised in middleware/x.js' } }, unraised_unmarked_max: 1 });
assert.deepStrictEqual(marksProblems(rows, root), [], 'a mark with its why clears the circle code; one other orphan fits the ceiling');

marks({ marks: { BANK_ORPHAN: { mark: 'middleware', why: 'w' } }, unraised_unmarked_max: 0 });
assert.ok(marksProblems(rows, root).some((line) => /ceiling in docs\/error-code-marks.json is 0/.test(line)), 'one more unexplained code than the ceiling fails (the count only goes down)');

marks({ marks: { BANK_ORPHAN: { mark: 'api-only', why: 'w' }, NO_SUCH_CODE: { mark: 'api-only', why: 'w' }, OTHER_ORPHAN: { mark: 'maybe', why: '' } }, unraised_unmarked_max: 0 });
const bad = marksProblems(rows, root).join('\n');
assert.ok(/NO_SUCH_CODE, which is not a row/.test(bad), 'a mark on an unregistered code fails');
assert.ok(/OTHER_ORPHAN needs a mark of/.test(bad), 'an unknown kind or an empty why fails');
fs.rmSync(root, { recursive: true, force: true });

/* (2) the real repo: no circle code is left unexplained, the marks file is sound, and each mark is written into the json the capture metric reads */
const real = readRows().rows;
assert.deepStrictEqual(unraisedUnmarked(real).filter((code) => CIRCLE_CODE.test(code)), [], 'every auditor-circle code has a route that raises it or a mark');
assert.deepStrictEqual(marksProblems(real), [], 'docs/error-code-marks.json is sound and the unraised count is within its ceiling');
const marksFile = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'error-code-marks.json'), 'utf8'));
const json = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'error-codes.json'), 'utf8'));
Object.keys(marksFile.marks).forEach((code) => {
  const row = json.codes.find((one) => one.code === code);
  assert.ok(row && row.mark === marksFile.marks[code].mark && MARK_KINDS.includes(row.mark), code + ' carries its mark in docs/error-codes.json (node tools/error-codes.cjs --write)');
});
assert.ok(MARK_KINDS.includes('not-an-error'), 'not-an-error is a kind: a word inside a 200 answer, out of the error-capture total');
['OK', 'DSP', 'OVERDUE', 'NO_PHONE', 'POSTED_NOT_ACCEPTED', 'BANK_MONTH_SIGNED', 'OUTSIDE_MONTH_BEING_WORKED', 'LOOKS_LIKE_EARLIER'].forEach((code) => assert.strictEqual(marksFile.marks[code] && marksFile.marks[code].mark, 'not-an-error', code + ' is marked not-an-error (a word in a 200, never a refusal)'));
['MONEY_NOT_A_NUMBER', 'INVALID_JSON'].forEach((code) => assert.ok(['api-only', 'defence'].includes(marksFile.marks[code] && marksFile.marks[code].mark), code + ' is marked api-only or defence (no request reaches it; defence names its stored test)'));
console.log('error-codes-raisers.test: 8 passed');
