// @guard
'use strict';
/**
 * tests/points-till.test.cjs — points-1224 (Athi, 24 Dec 2026): at the counter redeemed points are a DISCOUNT, never a payment part.
 * OWNS      the proof over the till's OWN functions, lifted out of tools/tally-connector/till.html: one press asks, the offers engine takes it
 *           off, the chit's slot records what was used; a second press undoes; a shrinking bill takes the points down with it; an offers engine
 *           that does not know `redeem` takes NOTHING (fail closed); a 'Points' part on a kept bill is taken off and said.
 * CALLED BY the guard runner (`// @guard`)
 * FLOW      till master text -> functions lifted by name -> vm with the real engines -> RW / PARTS / the engine's line nets
 *
 * The engines are api lib/ (adopted copies). Before the engines release carrying `redeem` is adopted they drop it, so the figure checks run only
 * with CB_ENGINES_SRC=<chitbridge-engines>/src (or after the adopt); the fail-closed checks run always. Run: node tests/points-till.test.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PAGE = fs.readFileSync(path.join(__dirname, '..', 'tools', 'tally-connector', 'till.html'), 'utf8').replace(/\r\n/g, '\n');
const SRC = process.env.CB_ENGINES_SRC;
const CBOffers = SRC ? require(path.resolve(SRC, 'offers.js')).CBOffers : require('../lib/offers-engine').CBOffers;
const CBRewards = require(SRC ? path.resolve(SRC, 'rewards.js') : '../lib/rewards');
const KNOWS = CBOffers.evaluate({ lines: [{ key: 'a', qty: 1, unitPrice: 10 }], redeem: { amount: 1 } }).total === 9 && !!CBRewards.pointsFor;

/** one top-level function of the page by name: a one-liner is its line, else up to the closing brace at column 0 */
function lift(name) {
  const at = PAGE.indexOf('\nfunction ' + name + '(');
  assert.ok(at >= 0, 'till.html: function ' + name + ' is gone');
  const first = PAGE.slice(at + 1, PAGE.indexOf('\n', at + 1));
  return /\}\s*$/.test(first) ? first + '\n' : PAGE.slice(at + 1, PAGE.indexOf('\n}\n', at) + 3);
}
const NAMES = ['rwCanSpend', 'rwPointsFor', 'rwWorth', 'rwRedemption', 'redemptionOf', 'evaluateBill', 'rwRecorded', 'rwEncash', 'withoutPointsParts'];

/** a counter with one programme ("100 points = 1.00" unless said), a cart of nets, and the real engines */
function counter(prices, over) {
  const said = [];
  const ctx = {
    CBOffers: (over && over.offers) || CBOffers, CBRewards, PARTS: [], said,
    S: { offers: (over && over.shopOffers) || [] }, RW: { points: 2000, ask: 0, spend: 0, off: 0 }, answer: null,
    prices, say: (words) => said.push(words), rmoney: (n) => Math.round(n * 100) / 100, shopCur: () => 'AUD', custGroupsNow: () => [],
    rwProg: () => (over && over.prog) || { name: 'Points', redeem: [{ kind: 'money', points: 100, amount: 1 }] }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(NAMES.map(lift).join('') + `
    function price(){ answer = evaluateBill(prices.map(function(p, n){ return { key:'k'+n, item_id:'k'+n, qty:1, unitPrice:p }; })); }
    function billMoney(){ price(); return { net: answer ? answer.total : prices.reduce(function(a,p){ return a + p; }, 0) }; }`, ctx);
  return ctx;
}
let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('  ok ' + name); };
const json = (x) => JSON.parse(JSON.stringify(x === undefined ? null : x));

t('fail closed: an offers engine that drops `redeem` takes nothing, spends nothing and says so', () => {
  const old = { evaluate: (input) => CBOffers.evaluate(Object.assign({}, input, { redeem: undefined })) };
  const c = counter([22], { offers: old });
  if (!CBRewards.pointsFor) c.rwPointsFor = () => 500; /* before the adopt the button itself is absent */
  c.rwEncash();
  assert.deepStrictEqual([c.RW.ask, c.RW.spend, c.PARTS.length, json(c.rwRecorded())], [0, 0, 0, null]);
  assert.ok(/Nothing was taken off/.test(c.said.join(' ')), c.said.join(' '));
});
t('a kept bill from before loses its Points part, is told, and keeps the other parts', () => {
  const c = counter([22]);
  const kept = c.withoutPointsParts([{ how: 'Cash', amount: 10 }, { how: 'Points', amount: 5 }]);
  assert.deepStrictEqual(json(kept), [{ how: 'Cash', amount: 10 }]);
  assert.ok(/discount now, not a payment/.test(c.said[0]));
  assert.deepStrictEqual(json(c.withoutPointsParts(undefined)), []);
});
t('the chit carries the one slot, from the page and from the shop-PC program', () => {
  assert.ok(/redemption: bill\.redemption \|\| undefined/.test(PAGE));
  assert.ok(/redemption: bill\.redemption \|\| undefined/.test(fs.readFileSync(path.join(__dirname, '..', 'tools', 'tally-connector', 'till.js'), 'utf8')));
  assert.ok(!/PARTS\.push\(\{\s*how:\s*'Points'/.test(PAGE), 'points are never a payment part');
});

if (!KNOWS) console.log('  (the adopted engines do not know `redeem` yet: figure checks wait for the adopt, or set CB_ENGINES_SRC)');
else {
  /* 22.00, 2000 points held, 100 = 1.00: everything can go, so 2000 points = 20.00 off; 2.00 left */
  t('one press takes what the balance covers, as a discount: no part, the slot records points and money', () => {
    const c = counter([22]);
    c.RW.points = 500;
    c.rwEncash();
    assert.deepStrictEqual([c.answer.total, c.PARTS.length, json(c.rwRecorded())], [17, 0, { points: 500, worth: 5 }]);
    assert.strictEqual(c.answer.adjustments[0].label, 'Reward points used (500)');
    c.rwEncash(); /* the undo */
    assert.deepStrictEqual([c.RW.ask, c.RW.spend, json(c.rwRecorded())], [0, 0, null]);
  });
  /* asked for 500 points on 22.00, the line then drops to 4.00: 400 points = 4.00, total 0; back to 22.00: 500 again */
  t('a bill that shrinks takes the points down with it, and gives them back when it grows', () => {
    const c = counter([22]);
    c.RW.points = 500;
    c.rwEncash();
    c.prices[0] = 4; c.price();
    assert.deepStrictEqual([c.answer.total, json(c.rwRecorded())], [0, { points: 400, worth: 4 }]);
    c.prices[0] = 22; c.price();
    assert.deepStrictEqual([c.answer.total, json(c.rwRecorded())], [17, { points: 500, worth: 5 }]);
  });
  /* 1 point = 5.00: 17.00 takes 3 points (15.00); the line drops to 12.00: 2 points (10.00), never a money figure no point buys */
  t('money off and points spent always agree, under a coarse rate too', () => {
    const c = counter([17], { prog: { redeem: [{ kind: 'money', points: 1, amount: 5 }] } });
    c.rwEncash();
    assert.deepStrictEqual(json(c.rwRecorded()), { points: 3, worth: 15 });
    c.prices[0] = 12; c.price();
    assert.deepStrictEqual([c.answer.total, json(c.rwRecorded())], [2, { points: 2, worth: 10 }]);
  });
}
console.log('\n' + pass + ' checks passed');
