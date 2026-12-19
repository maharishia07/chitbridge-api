// @guard
/**
 * tests/books-payment-outcome.test.cjs — lib/books-payment-outcome: the sign and the sentence of a payment's outcome (FIN-146 / GB-5), hand figures, no database.
 * OWNS      onAccountOf: a usual payment's own row is − (on account = −row), a refund's row is + (on account = +row), a cheque holds nothing, no row = amount − applied and never below 0 ·
 *           outcomeWords: Paid/Received, mode, bills settled, the advance sentence for an amount left on account, the cheque's "held until it clears" sentence
 * CALLED BY scripts/guards.cjs · CI. Pure functions: nothing is read or posted.
 * CARD      14-accounting/README
 * MIN unit-per-rule · MIN refusal-path (a cheque never reports an amount on account) · MIN fail-closed (a missing row never reports a negative amount)
 */
'use strict';
const assert = require('assert');
const { onAccountOf, outcomeWords } = require('../lib/books-payment-outcome');
const ok = (name, got, want) => { assert.deepStrictEqual(got, want, name); console.log('   ok   ' + name); };
const cash = { direction: 'in', mode: 'cash', amount_minor: 50000, currency: 'INR' };

ok('a usual payment IN 500.00: its row is -50000, on account +50000', onAccountOf(cash, { outstanding_minor: -50000 }, false, 0), 50000);
ok('a refund OUT 200.00: its row is +20000, on account +20000 (the sign is kept, GB-5)', onAccountOf({ direction: 'out', mode: 'cash', amount_minor: 20000, currency: 'INR' }, { outstanding_minor: 20000 }, true, 0), 20000);
ok('no row: the amount not applied to bills (500.00 - 300.00)', onAccountOf(cash, undefined, false, 30000), 20000);
ok('fail-closed: no row and more applied than paid is 0, never negative', onAccountOf(cash, undefined, false, 60000), 0);
ok('CUR-1 D0: a payment with NO currency is not comparable: null, never the shop currency, never thrown', [onAccountOf({ direction: 'in', mode: 'cash', amount_minor: 50000 }, undefined, false, 30000), onAccountOf({ direction: 'in', mode: 'cash', amount_minor: 50000 }, { outstanding_minor: -50000 }, false, 0)], [null, null]);
ok('a row figure that arrives as bigint text still reads: -50000 as text is +50000 on account', onAccountOf(cash, { outstanding_minor: '-50000' }, false, 0), 50000);
ok('refusal path: a cheque holds nothing, even with a row', onAccountOf({ direction: 'in', mode: 'cheque', amount_minor: 50000 }, { outstanding_minor: -50000 }, false, 0), 0);

const money = (m) => outcomeWords({ direction: 'in', mode: 'cash', amount_minor: m }, 'INR', 'Mala', [], 0, 0);
ok('received, nothing settled, nothing left', money(50000).startsWith('Received ') && money(50000).includes(' from Mala.') && !money(50000).includes('advance'), true);
ok('one bill settled', outcomeWords(cash, 'INR', 'Mala', [{ against_ref: 'B1' }], 50000, 0).includes('Settled 1 bill ('), true);
ok('two bills settled', outcomeWords(cash, 'INR', 'Mala', [{ against_ref: 'B1' }, { against_ref: 'B2' }], 50000, 0).includes('Settled 2 bills ('), true);
ok('IN, amount left: kept as an advance from them, you owe them', outcomeWords(cash, 'INR', 'Mala', [], 0, 50000).endsWith('kept as an advance from Mala — you owe them this.'), true);
ok('OUT, amount left: left with them as an advance, they owe you', outcomeWords({ direction: 'out', mode: 'cash', amount_minor: 30000 }, 'INR', 'Tej', [], 0, 30000).endsWith('left with Tej as an advance — they owe you this.'), true);
ok('a cheque says it is held until it clears', outcomeWords({ direction: 'in', mode: 'cheque', amount_minor: 50000 }, 'INR', 'Mala', [], 0, 0).includes('Held until it clears'), true);
console.log('\n══ books-payment-outcome: 13 checks ══');
