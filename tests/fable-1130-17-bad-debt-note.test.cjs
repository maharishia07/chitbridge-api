// @guard
/**
 * tests/fable-1130-17-bad-debt-note.test.cjs — FABLE-1130-17: a period with a write-off says it changes no figure and the adviser decides; a period without says nothing.
 * Hand figure: bad_debts Dr 594.00 (the walk's MJ/2026-27/000004) -> "A$594.00"; a recovery of 94.00 in the same period nets it to 500.00.
 */
'use strict';
const assert = require('assert');
const { noteOf } = require('../lib/books-return-bad-debt-note');
const row = (dr, cr) => ({ code: '6850', role: 'bad_debts', dr_minor: dr, cr_minor: cr });
const said = noteOf([row(59400, 0), { role: 'sales', dr_minor: 0, cr_minor: 999 }], 'AUD');
assert.ok(/A\$594\.00/.test(said) && /changes no figure on the return/.test(said) && /ask your adviser/.test(said), said);
assert.ok(/A\$500\.00/.test(noteOf([row(59400, 0), row(0, 9400)], 'AUD')));
assert.strictEqual(noteOf([{ role: 'sales', dr_minor: 0, cr_minor: 5 }], 'AUD'), null, 'no write-off, no sentence');
assert.strictEqual(noteOf([row(0, 100)], 'AUD'), null, 'a net recovery says nothing');
assert.ok(!/ATO|GST|BAS|Australia/.test(said), 'no country word in code');
/* the refusal path and the fail-closed path: no rows, or rows with no role, never throw and say nothing (the note is closed rather than guessed) */
assert.strictEqual(noteOf(undefined, 'AUD'), null, 'no rows: the note refuses to speak, never throws');
assert.strictEqual(noteOf([null, {}], 'AUD'), null, 'unreadable rows: closed, never a guessed amount');
console.log('fable-1130-17-bad-debt-note: ok');
console.log('7 passed, 0 failed');
