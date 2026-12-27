#!/usr/bin/env node
// @type: unit
// @guard
'use strict';
/**
 * ord-110-round-figures.test.cjs - ORD-110: a round's amounts are checked against the stored ones.
 *
 * OWNS      the proof over replacementOf (lib/chit-proposal) and movesMoney (lib/cost-write), lifted: a cleared figure keeps the line's; an invoice's own total is judged with or without a summary
 * CALLED BY CI. No database, no network.
 * CARD      01-rail-core-the-chit/chits-routes
 * Run: node tests/ord-110-round-figures.test.cjs
 */
const vm = require('vm');
const { ok, done } = require('./lib/cat-proof-kit.cjs');
const { liftFns } = require('./lib/lift-fn.cjs');

const lifted = (file, names, context) => {
  vm.createContext(context);
  vm.runInContext(liftFns(file, names) + '\n' + names.map((name) => 'this.' + name + ' = ' + name + ';').join(''), context);
  return context;
};
const line = lifted('lib/chit-proposal.js', ['replacementOf'], { amend: require('../lib/amend'), Number, Object });
const cleared = line.replacementOf({ line: { quantity: 3, price: null } }, { price: 40, quantity: 2 }, { price: 40, quantity: 2 });
ok('quantity 3 with a cleared price: the line keeps 40.00', cleared.price === 40 && cleared.quantity === 3, JSON.stringify(cleared));

async function moves(summaryTotal, invoiceTotal) {
  const cost = lifted('lib/cost-write.js', ['movesMoney'], {
    Number, String, require: () => require('../lib/counter-bill'), MONEY_HELD: '',lockedRows: async () => [{ total_value: '99.00', currency_code: 'INR' }], otherCurrency: () => false,
    writtenTotal: async () => summaryTotal, expectedTotal: async () => 99, roundMoney: (value) => Math.round(value * 100) / 100
  });
  const round = { proposal_id: 'p', invoice: invoiceTotal == null ? undefined : { ValDtls: { TotInvVal: invoiceTotal } } };
  return cost.movesMoney({}, 'shop', 'chit', round, [], null);
}

(async () => {
  ok('an invoice with another total and no summary total: it moves money', (await moves(undefined, 1)) === true);
  ok('an invoice with the stored total and no summary total: it does not', (await moves(undefined, 99)) === false);
  ok('a summary that agrees and an invoice that does not: it moves money', (await moves(99, 1)) === true);
  ok('neither carries a total: it does not', (await moves(undefined, null)) === false);
  done();
})();
