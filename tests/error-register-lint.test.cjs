#!/usr/bin/env node
// @type: unit
// @guard
/**
 * error-register-lint.test.cjs — the ERROR ROUND register lints (the owner 5 Dec 2026, docs SPEC-ERROR-ROUND.md).
 *
 * OWNS      the proof that whyLint and fixLint refuse what the spec says they refuse, that a `fix` cell reads into the json object, that the 7-column table of before the round still parses,
 *           that every auditor-circle row of the real register has a fix and a sentence that pass, and that lib/problem.js build() carries the register fix on the one body.
 * CALLED BY scripts/guards.cjs · CI. No database, no network.
 * FLOW      sample rows and cells ──▶ the lints say '' or why ──▶ the real register ──▶ every circle row is clean ──▶ build() answers the register's next step
 * CARD      28-platform-and-operations/api-standard
 */
'use strict';
const assert = require('assert');
const { whyLint, fixLint, fixOfCell } = require('../tools/error-register-lint.cjs');
const { parseTable, readRows, lintProblems, routesOf, inCircle } = require('../tools/error-codes.cjs');
const { build } = require('../lib/problem.js');

/* (1) whyLint: the sentence is a sentence in shop words */
const sentence = (text) => whyLint({ shopkeeper: text, title: 't', hint: 'h' });
assert.strictEqual(sentence('The bank was signed off for this month.'), '');
assert.strictEqual(sentence(''), 'missing');
assert.strictEqual(sentence('Request failed.'), 'too short');
assert.strictEqual(sentence('The bank was signed off for this month'), 'not a sentence');
assert.strictEqual(sentence('Something went wrong on our side, try later.'), 'generic');
assert.strictEqual(sentence('The call returned 422 for the entry.'), 'tech word');
assert.strictEqual(sentence('Nothing was saved because BOOKS_REFUSED came back.'), 'tech word');
assert.strictEqual(whyLint({ shopkeeper: 'Same words as the hint.', title: 't', hint: 'Same words as the hint.' }), 'repeats title or hint');

/* (2) fixLint: exactly one kind, a label of 1 to 8 words, one of the seven actions, a seat on ask-owner */
assert.strictEqual(fixLint({ action: 'fix-field', label: 'Fix what the message names' }), '');
assert.strictEqual(fixLint({ action: 'ask-owner', who: 'owner', label: 'Ask the owner for access' }), '');
assert.strictEqual(fixLint({ link: '/accounts.html#bank', label: 'Open the Bank page' }), '');
assert.strictEqual(fixLint({ none: true, label: 'Nothing to do yet' }), '');
assert.strictEqual(fixLint(null), 'missing');
assert.ok(/exactly one/.test(fixLint({ action: 'retry', link: '/x', label: 'Try again' })));
assert.ok(/1 to 8 words/.test(fixLint({ action: 'retry', label: '' })));
assert.ok(/1 to 8 words/.test(fixLint({ action: 'retry', label: 'one two three four five six seven eight nine' })));
assert.ok(/site path/.test(fixLint({ link: 'https://example.com/x', label: 'Open it' })));
assert.ok(/one of/.test(fixLint({ action: 'explode', label: 'Open it' })));
assert.ok(/names who/.test(fixLint({ action: 'ask-owner', label: 'Ask the owner' })));
assert.ok(/who is/.test(fixLint({ action: 'retry', who: 'nobody', label: 'Try again' })));

/* (3) a cell reads into the object the json holds, and a cell that does not read says so */
assert.strictEqual(fixOfCell('-'), null);
assert.deepStrictEqual(fixOfCell('action:fix-field ~ Fix what the message names'), { action: 'fix-field', label: 'Fix what the message names' });
assert.deepStrictEqual(fixOfCell('action:ask-owner:firm ~ Ask the firm for access'), { action: 'ask-owner', who: 'firm', label: 'Ask the firm for access' });
assert.deepStrictEqual(fixOfCell('link:/settings.html#/country ~ Finish the setup'), { link: '/settings.html#/country', label: 'Finish the setup' });
assert.deepStrictEqual(fixOfCell('none ~ Tell support the code'), { none: true, label: 'Tell support the code' });
assert.ok(fixOfCell('fix-field').bad);
assert.ok(fixOfCell('shout ~ Loud').bad);

/* (4) the table before the round (7 columns) still parses, every fix `-`; the new header reads the fix */
const legacy = parseTable('<!-- codes:start -->\n| code | status | title | shopkeeper | hint | owner_area | since |\n|---|---|---|---|---|---|---|\n| A_B | 400 | Title | A sentence of five words. | Try it. | books | 2026-12-01 |\n<!-- codes:end -->');
assert.deepStrictEqual(legacy.problems, []);
assert.strictEqual(legacy.rows[0].fix, '-');
assert.strictEqual(legacy.rows[0].owner_area, 'books');
const current = parseTable('<!-- codes:start -->\n| code | status | title | shopkeeper | hint | fix | owner_area | since |\n|---|---|---|---|---|---|---|---|\n| A_B | 400 | Title | A sentence of five words. | Try it. | none ~ Nothing to do | books | 2026-12-01 |\n<!-- codes:end -->');
assert.deepStrictEqual(current.problems, []);
assert.strictEqual(current.rows[0].fix, 'none ~ Nothing to do');

/* (5) the real register: every auditor-circle row has a fix and a sentence that pass, and the non-circle count is within its ceiling */
const { rows } = readRows();
const routes = routesOf();
const circle = rows.filter((row) => inCircle(row, routes));
assert.ok(circle.length >= 249, 'the circle holds at least the 249 codes of the error round, found ' + circle.length);
const { problems } = lintProblems(rows, routes);
assert.deepStrictEqual(problems, []);

/* (5b) the guard: a circle row whose fix or sentence is emptied, or whose label is the draft stand-in, fails --check (red when the guard is removed) */
const good = { code: 'BANK_X', status: '409', title: 'T', shopkeeper: 'This month is already signed off at the bank.', hint: 'Open it.', fix: 'action:open-blocker ~ Open the bank month', owner_area: 'books', since: '2026-12-05' };
const withRow = (change) => lintProblems([Object.assign({}, good, change)], {}).problems;
assert.deepStrictEqual(withRow({}), []);
assert.ok(withRow({ fix: '-' }).some((line) => /no fix/.test(line)), 'an emptied fix on a circle code is a problem');
assert.ok(withRow({ shopkeeper: '' }).some((line) => /sentence fails/.test(line)), 'an emptied sentence on a circle code is a problem');
assert.ok(withRow({ fix: 'action:fix-field ~ Fix what the message names' }).some((line) => /stand-in/.test(line)), 'the draft stand-in label on a circle code is a problem');
assert.deepStrictEqual(lintProblems([Object.assign({}, good, { code: 'ZZ_OTHER', fix: 'action:fix-field ~ Fix what the message names' })], {}).problems, [], 'a code outside the circle may keep it');

/* (5c) a deliberate `none` with no label is accepted (the card shows nothing); a missing fix still fails */
assert.deepStrictEqual(fixOfCell('none'), { none: true, label: '' });
assert.strictEqual(fixLint({ none: true, label: '' }), '');
assert.notStrictEqual(fixLint({ action: 'retry', label: '' }), '', 'only none may have no label');
assert.deepStrictEqual(withRow({ fix: 'none' }), []);
assert.ok(withRow({ fix: '-' }).length === 1, 'a missing fix still fails');

/* (6) the one body: a register row with a fix answers it (a copy), a code without one has no fix key */
const refused = build({ id: 'r1' }, { status: 409, code: 'ALREADY_REVERSED', detail: 'Reversed already.' });
assert.deepStrictEqual(refused.fix, { action: 'open-blocker', label: 'Open the reversal to see it' });
refused.fix.label = 'changed by a caller';
assert.strictEqual(build({ id: 'r2' }, { status: 409, code: 'ALREADY_REVERSED', detail: 'Reversed already.' }).fix.label, 'Open the reversal to see it');
assert.strictEqual('fix' in build({ id: 'r3' }, { status: 401, code: 'ACCESS_REVOKED', detail: 'Removed.' }), false);

console.log('error-register-lint: ok (47 checks)');
