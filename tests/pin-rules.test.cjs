// @guard
/**
 * tests/pin-rules.test.cjs — lib/pin-rules.js: the weak-PIN rule per length, the one PIN length per identity type, and the owner's lock-counter clear
 * OWNS      the hand cases: 4-digit actor PINs (0000, 1234, 1212, 2580 refused; 7391 kept), 6-digit owner lock PINs (000000, 123456, 654321, 121212, 112233, 123123 refused; 482917 kept),
 *           the shape check left to the route (a wrong-length text is not this rule's business), pinRule(actor) = 4 and pinRule(entity) = 6 with the same sentence the route throws,
 *           and clearLockCounter: an owner's counter is cleared, an actor's is not touched, a failing write is carried on (the sign-in is never blocked)
 * CALLED BY scripts/guards.cjs · CI. No database: the write is a stand-in.
 * FLOW      (typed PIN, length) → sentence or null · (identity type) → { length, weak, notWeak } · (query, identity) → one statement or none
 * CARD      18-identity-sign-in-and-access/sign-in
 * MIN unit-per-rule · MIN refusal-path · MIN fail-closed
 */
'use strict';
const assert = require('assert');
const path = require('path');
const put = (relative, exported) => {
  const file = require.resolve(path.join(__dirname, '..', relative));
  require.cache[file] = { id: file, filename: file, loaded: true, exports: exported };
};
const statements = [];
let failTheWrite = false;
put('lib/bound-read', {
  boundRead: async (query, id, sql) => {
    statements.push(sql);
    if (failTheWrite) throw new Error('write failed');
    return { rows: [], rowCount: 1 };
  }
});
put('lib/logger', { fellBack: () => undefined, warn: () => undefined, error: () => undefined, info: () => undefined });
const rules = require('../lib/pin-rules');
let checks = 0;
const ok = (name, got, want) => {
  assert.deepStrictEqual(got, want, name);
  checks++;
  console.log('   ok   ' + name);
};
const refused = (typed, length) => typeof rules.weakPinReason(typed, length) === 'string';

(async () => {
  ['0000', '1111', '1234', '4321', '1212', '1122', '2580'].forEach((pin) => ok('a 4-digit PIN of ' + pin + ' is refused', refused(pin, 4), true));
  ok('7391 is a fine 4-digit PIN', rules.weakPinReason('7391', 4), null);
  ['000000', '111111', '123456', '654321', '121212', '112233', '123123', '445566'].forEach((pin) => ok('a 6-digit PIN of ' + pin + ' is refused', refused(pin, 6), true));
  ok('482917 is a fine 6-digit PIN', rules.weakPinReason('482917', 6), null);
  ok('the refusal sentence names the length it is for (4)', /0000, 1234/.test(rules.weakPinReason('0000', 4)), true);
  ok('the refusal sentence names the length it is for (6)', /000000, a repeated block/.test(rules.weakPinReason('000000', 6)), true);
  ok('a text of the wrong length is not this rule (the route checks the shape)', rules.weakPinReason('12345', 6), null);
  ok('a missing PIN is not this rule either', rules.weakPinReason(undefined, 4), null);

  ok('an actor signs in with 4 digits', rules.pinRule('actor').length, 4);
  ok('an owner locks the screen with 6 digits', rules.pinRule('entity').length, 6);
  ok('an unknown identity type falls back to the actor rule', rules.pinRule('stranger').length, 4);
  ok('the owner rule refuses 123456 and keeps 482917', [refused('123456', 6), rules.pinRule('entity').weak('482917')], [true, null]);
  assert.throws(() => rules.pinRule('entity').notWeak('111111'), /not easy to guess/);
  checks++;
  console.log('   ok   notWeak throws the sentence for a weak PIN (the express-validator door)');
  ok('notWeak lets a fine PIN through', rules.pinRule('entity').notWeak('482917'), true);
  assert.throws(() => rules.notWeakPin('0000'), /not easy to guess/);
  checks++;
  console.log('   ok   the 4-digit notWeakPin still refuses 0000');

  await rules.clearLockCounter({}, { identity_id: 'shop1', identity_type: 'entity' });
  ok('an owner session clears the lock counter with one statement', statements.length === 1 && /pin_attempts = 0, pin_locked_at = NULL/.test(statements[0]), true);
  statements.length = 0;
  await rules.clearLockCounter({}, { identity_id: 'staff1', identity_type: 'actor' });
  ok('an actor session never touches the lock counter', statements.length, 0);
  failTheWrite = true;
  await rules.clearLockCounter({}, { identity_id: 'shop1', identity_type: 'entity' });
  ok('a failing write is carried on: the sign-in is never blocked by the counter clear', true, true);

  console.log('\n  ' + checks + ' checks, 0 failed');
})().catch((failure) => {
  console.log('FAIL ' + (failure && failure.message));
  process.exitCode = 1;
});
