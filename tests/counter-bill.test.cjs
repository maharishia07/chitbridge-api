// @guard
'use strict';
/**
 * tests/counter-bill.test.cjs — lib/counter-bill.js pickOf(header): THE ONE PICK OF A BILL'S TOTAL (ACC-206 B · R3).
 *
 * OWNS      hand-counted cases for pickOf, from its own what-line: a total is held in up to three stored copies of ONE engine figure (the invoice's
 *           ValDtls.TotInvVal, summary_json.money.total, summary_json.total_value); pickOf only READS them (equality, never arithmetic) and answers
 *           { total, source: 'invoice'|'money'|'legacy'|'withheld'|'none', agree, legacy_net?, differs?, copies }. A copy is a figure only when it is a finite
 *           number or a plain signed decimal text. The DB-backed reads (byRef) are not here; tests/acc-206-readers.test.cjs holds the junk-text fixtures and the SQL twin.
 * CALLED BY .github/workflows/ci.yml (the offline @guard set, scripts/guards-discover.cjs)
 * FLOW      a chit_header-shaped object ──▶ counter-bill.pickOf ──▶ compared with the answer worked by hand HERE. No database, no network.
 * CARD      08-rewards-and-loyalty/points-and-reward-ledger
 *
 * THE HAND COUNT (the figures are whatever the engine stored; pickOf never rounds or sums, so a 0-decimal (JPY 1000) and a 3-decimal (KWD 1234.500) total pass through as they are):
 *   oversight true (the TR-6 operator copy)             -> total null, source withheld, agree true (no figure, never a mismatch)
 *   invoice 100 alone, or with money 100 / total_value 100 -> total 100, source invoice, agree true
 *   money 250 alone                                     -> total 250, source money
 *   total_value 75 alone                                -> total 75, source legacy
 *   nothing, null header, {}                            -> total null, source none, agree true
 *   money 100 + total_value 90, NO stamps               -> total 100, source money, agree true, legacy_net true (the route's own net, no disagreement)
 *   money 100 + total_value 90, WITH stamps             -> total 100, source money, agree FALSE, differs ['total_value']
 *   invoice 100 + money 99                              -> total 100 (the invoice stands), source invoice, agree FALSE, differs ['money']
 *   0 and -50 are figures: money 0 -> total 0 (not "none"), money -50 -> total -50
 *   money '123.456' (text) -> 123.456 ; money '1e3', true, [5], ' 5', '.5', '+5' are no figure
 * Each case below names the one-line change to lib/counter-bill.js that turns it red.
 */
const assert = require('assert');
const { pickOf } = require('../lib/counter-bill');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('   ok   ' + name); };
const invoice = (value) => ({ business_json: { invoice: { ValDtls: { TotInvVal: value } } } });
const pick = (parts) => pickOf(parts);

ok('withheld: the operator copy has no figure and never a mismatch, whatever the other copies say (RED if: the oversight check moves after standingCopy)', () => {
  const answer = pick({ summary_json: { oversight: true, money: { total: 5 }, total_value: 9 } });
  assert.strictEqual(answer.total, null);
  assert.strictEqual(answer.source, 'withheld');
  assert.strictEqual(answer.agree, true);
});
ok('invoice stands when it is the only copy, or every other set copy equals it (RED if: standingCopy tests money before invoice)', () => {
  assert.deepStrictEqual([pick(invoice(100)).total, pick(invoice(100)).source, pick(invoice(100)).agree], [100, 'invoice', true]);
  const all = pick(Object.assign(invoice(100), { summary_json: { money: { total: 100 }, total_value: 100 } }));
  assert.deepStrictEqual([all.total, all.source, all.agree], [100, 'invoice', true]);
});
ok('money is the figure when there is no invoice: 250 -> source money (RED if: the money branch answers source "invoice")', () => {
  const answer = pick({ summary_json: { money: { total: 250 } } });
  assert.deepStrictEqual([answer.total, answer.source, answer.agree], [250, 'money', true]);
});
ok('legacy is total_value alone (a chit before the engine figure): 75 -> source legacy (RED if: legacy is answered as "money")', () => {
  const answer = pick({ summary_json: { total_value: 75 } });
  assert.deepStrictEqual([answer.total, answer.source, answer.agree], [75, 'legacy', true]);
});
ok('none: a header with no copy, a null header and {} all answer total null, source none, agree true - never throw (RED if: `header &&` guards are removed)', () => {
  [{ summary_json: {} }, null, {}].forEach((header) => {
    const answer = pick(header);
    assert.deepStrictEqual([answer.total, answer.source, answer.agree], [null, 'none', true]);
  });
});
ok('a chit with NO stamps whose total_value is the route\'s own net beside money.total is legacy_net, not a disagreement (RED if: the `!summary.stamps` test is dropped)', () => {
  const answer = pick({ summary_json: { money: { total: 100 }, total_value: 90 } });
  assert.deepStrictEqual([answer.total, answer.source, answer.agree, answer.legacy_net], [100, 'money', true, true]);
  assert.strictEqual(answer.differs, undefined);
});
ok('a STAMPED chit whose copies differ answers the engine\'s figure, flagged agree false, naming what differs (money 100 vs total_value 90; invoice 100 vs money 99) (RED if: agree is hard-coded true)', () => {
  const stamped = pick({ summary_json: { stamps: { engine: 1 }, money: { total: 100 }, total_value: 90 } });
  assert.deepStrictEqual([stamped.total, stamped.source, stamped.agree, stamped.differs], [100, 'money', false, ['total_value']]);
  const two = pick(Object.assign(invoice(100), { summary_json: { money: { total: 99 } } }));
  assert.deepStrictEqual([two.total, two.source, two.agree, two.differs], [100, 'invoice', false, ['money']]);
});
ok('zero and negative are figures: money 0 answers 0 (not none), money -50 answers -50, invoice 0 stands (RED if: a falsy test replaces `!== null`)', () => {
  assert.deepStrictEqual([pick({ summary_json: { money: { total: 0 }, total_value: 0 } }).total, pick({ summary_json: { money: { total: 0 } } }).source], [0, 'money']);
  assert.strictEqual(pick({ summary_json: { money: { total: -50 } } }).total, -50);
  assert.deepStrictEqual([pick(invoice(0)).total, pick(invoice(0)).source], [0, 'invoice']);
});
ok('the figure passes through as stored in a 0-decimal and a 3-decimal currency: JPY 1000 stays 1000, KWD 1234.5 stays 1234.5, a text "123.456" reads 123.456 (RED if: pickOf rounds to 2 decimals)', () => {
  assert.strictEqual(pick({ summary_json: { money: { total: 1000 } } }).total, 1000);
  assert.strictEqual(pick({ summary_json: { money: { total: 1234.5 } } }).total, 1234.5);
  assert.strictEqual(pick({ summary_json: { money: { total: '123.456' }, total_value: '123.456' } }).total, 123.456);
});
ok('only a finite number or a plain signed decimal text is a figure: "1e3", true, [5], " 5", ".5", "+5", NaN, Infinity are NONE, so the next copy answers (RED if: numberOf uses Number() on any value)', () => {
  ['1e3', true, [5], ' 5', '.5', '+5', NaN, Infinity].forEach((junk) => {
    const answer = pick({ summary_json: { money: { total: junk }, total_value: '7' } });
    assert.deepStrictEqual([answer.total, answer.source], [7, 'legacy']);
  });
});
ok('a money.total of oversight false is an ordinary bill: 5 -> money (RED if: the check reads truthiness of the key and not `=== true`)', () => {
  const answer = pick({ summary_json: { oversight: false, money: { total: 5 } } });
  assert.deepStrictEqual([answer.total, answer.source], [5, 'money']);
});
ok('the answer always carries the three copies it read: { invoice, money, total_value }, null where a copy is absent (RED if: copies is left out of any branch)', () => {
  assert.deepStrictEqual(pick({ summary_json: { money: { total: 250 } } }).copies, { invoice: null, money: 250, total_value: null });
  assert.deepStrictEqual(pick({ summary_json: { oversight: true, money: { total: 5 } } }).copies, { invoice: null, money: 5, total_value: null });
  assert.deepStrictEqual(pick(null).copies, { invoice: null, money: null, total_value: null });
});

console.log(n + ' checks');
