// @guard
'use strict';
/**
 * tests/input-hygiene.test.cjs — lib/input-hygiene.js textOf(value, { max, trim, empty, field }): THE one read of a text value from a body or a query (FUZZ-8).
 *
 * OWNS      hand-counted cases for textOf, from its own what-line: a string comes back TRIMMED ({ trim: false } keeps it as typed); null, undefined and '' come back as
 *           `empty` ('' unless the site passes null); an object, an array, a number or a boolean is REFUSED as the registered refusal (400 INVALID_INPUT, err.refused,
 *           err.field); `max` refuses a longer text, never cuts it silently. (The NUL / control-character readers in the same file have their own tests.)
 * CALLED BY .github/workflows/ci.yml (the offline @guard set, scripts/guards-discover.cjs)
 * FLOW      a value + options ──▶ textOf ──▶ compared with the text / refusal worked by hand HERE. No database, no network.
 * CARD      28-platform-and-operations/api-standard
 *
 * THE HAND COUNT:
 *   '  hi  '        -> 'hi'   ·   with trim:false -> '  hi  '
 *   undefined, null, '', '   '  -> ''   ·   with empty:null -> null   ·   '   ' with trim:false -> '   ' (it is text as typed, not empty)
 *   {} , ['a'], 5, 0, true, false -> refused 400 INVALID_INPUT; with field 'qty' the refusal carries field 'qty' and says "Send the qty as text."
 *   max 5: 'abcde' -> 'abcde' (exactly 5 is fine) ; 'abcdef' -> refused "The note is longer than 5 characters." ; '  abcde  ' -> 'abcde' (trimmed BEFORE it is counted)
 * Each case below names the one-line change to lib/input-hygiene.js that turns it red.
 */
const assert = require('assert');
const { textOf } = require('../lib/input-hygiene');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };
const refusalOf = (value, options) => { try { textOf(value, options); } catch (error) { return error; } return null; };

ok('a string comes back trimmed, and as typed with trim:false (RED if: `.trim()` is dropped, or the trim:false branch is)', () => {
  assert.strictEqual(textOf('  hi  '), 'hi');
  assert.strictEqual(textOf('  hi  ', { trim: false }), '  hi  ');
});
ok('absent and blank values come back as `empty`: undefined, null, "" and "   " are "" by default (RED if: the default empty becomes null)', () => {
  [undefined, null, '', '   '].forEach((value) => assert.strictEqual(textOf(value), ''));
});
ok('empty:null and any other `empty` is returned as given, even 0 (RED if: `options.empty === undefined` becomes a falsy test, which turns null into "")', () => {
  [undefined, null, '', '  '].forEach((value) => assert.strictEqual(textOf(value, { empty: null }), null));
  assert.strictEqual(textOf(null, { empty: 0 }), 0);
  assert.strictEqual(textOf('  ', { empty: '-' }), '-');
});
ok('trim:false keeps whitespace-only text as typed - it is text, not empty (RED if: the empty test runs on the trimmed copy for trim:false)', () => {
  assert.strictEqual(textOf('   ', { trim: false }), '   ');
});
ok('an object, an array, a number, zero, true and false are REFUSED, never turned into "[object Object]", "a" or "5" (RED if: the typeof check is replaced by String(value))', () => {
  [{}, ['a'], 5, 0, true, false].forEach((value) => {
    const error = refusalOf(value);
    assert.ok(error, JSON.stringify(value) + ' must be refused');
    assert.deepStrictEqual([error.status, error.code, error.refused], [400, 'INVALID_INPUT', true]);
    assert.strictEqual(error.message, 'Send this value as text.');
  });
});
ok('the refusal names the field: { field: "qty" } -> err.field "qty" and "Send the qty as text." (RED if: field is left off the refusal)', () => {
  const error = refusalOf(0, { field: 'qty' });
  assert.deepStrictEqual([error.field, error.message], ['qty', 'Send the qty as text.']);
  assert.strictEqual(refusalOf({}, { field: 'a.b' }).field, 'a.b');
});
ok('max: exactly max is kept, one over is REFUSED in words naming the field, and the text is never cut (RED if: `>` becomes `>=`, or the text is sliced to max)', () => {
  assert.strictEqual(textOf('abcde', { max: 5 }), 'abcde');
  const error = refusalOf('abcdef', { max: 5, field: 'note' });
  assert.deepStrictEqual([error.status, error.code, error.field, error.message], [400, 'INVALID_INPUT', 'note', 'The note is longer than 5 characters.']);
  assert.strictEqual(refusalOf('abcdef', { max: 5 }).message, 'This text is longer than 5 characters.');
});
ok('max counts the TRIMMED text: "  abcde  " at max 5 is fine, but trim:false counts the spaces and refuses (RED if: the length is taken before the trim)', () => {
  assert.strictEqual(textOf('  abcde  ', { max: 5 }), 'abcde');
  assert.ok(refusalOf('  abcde  ', { max: 5, trim: false }));
});
ok('a newline inside the text is kept (this reader trims the ends only) (RED if: the trim becomes a replace of all whitespace)', () => {
  assert.strictEqual(textOf('a\nb'), 'a\nb');
});

console.log(n + ' checks');
