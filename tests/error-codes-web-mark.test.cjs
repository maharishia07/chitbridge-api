#!/usr/bin/env node
// @guard
// @type: unit
/**
 * error-codes-web-mark.test.cjs — the `web` mark kind: a refusal only the web screen raises (BANK_ACCOUNT_NO_ROLE, 20 Dec 2026).
 *
 * OWNS      the proof that tools/error-codes.cjs knows the kind `web`, that a web mark must name a stored test (tests/<name>.test.cjs of the WEB repo, shape only: the web repo is not in this CI),
 *           and that the real BANK_ACCOUNT_NO_ROLE row carries the kind and its test in docs/error-codes.json (the error-capture metric reads both).
 * CALLED BY scripts/guards-discover.cjs · CI. No database, no network.
 * FLOW      a small fake repo (one register row, no route) ──▶ marksProblems ──▶ the real marks file ──▶ the json
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { marksProblems, MARK_KINDS } = require('../tools/error-codes.cjs');

assert.ok(MARK_KINDS.includes('web'), 'web is a mark kind');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webmark-'));
fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs', 'api-register.json'), JSON.stringify({ routes: [] }));
const rows = [{ code: 'BANK_WEB_ONLY', status: 'varies', title: 't', shopkeeper: 's', hint: '-', owner_area: 'x', since: '2026-12-20' }];
const marks = (entry) => fs.writeFileSync(path.join(root, 'docs', 'error-code-marks.json'), JSON.stringify({ marks: { BANK_WEB_ONLY: entry }, unraised_unmarked_max: 0 }));

marks({ mark: 'web', why: 'raised by the web screen before any door is called', test: 'tests/some-web-screen.test.cjs' });
assert.deepStrictEqual(marksProblems(rows, root), [], 'a web mark with a stored test of the right shape clears a circle code no route raises');
marks({ mark: 'web', why: 'raised by the web screen before any door is called' });
assert.ok(marksProblems(rows, root).some((line) => /BANK_WEB_ONLY is marked web and needs a `test`/.test(line)), 'a web mark with no stored test fails');
marks({ mark: 'web', why: 'w', test: 'public/app/x.js' });
assert.ok(marksProblems(rows, root).some((line) => /marked web and needs a `test`/.test(line)), 'a web mark whose test is not a tests/<name>.test.cjs path fails');
fs.rmSync(root, { recursive: true, force: true });

const marksFile = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'error-code-marks.json'), 'utf8'));
const json = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'error-codes.json'), 'utf8'));
const row = json.codes.find((one) => one.code === 'BANK_ACCOUNT_NO_ROLE');
assert.strictEqual(marksFile.marks.BANK_ACCOUNT_NO_ROLE.mark, 'web', 'BANK_ACCOUNT_NO_ROLE is marked web, not api-only');
assert.ok(row && row.mark === 'web' && row.mark_test === marksFile.marks.BANK_ACCOUNT_NO_ROLE.test, 'the json row carries the web kind and its stored test (node tools/error-codes.cjs --write)');
console.log('ok error-codes-web-mark');
