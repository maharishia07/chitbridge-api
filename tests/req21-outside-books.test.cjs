'use strict';
/**
 * req21-outside-books.test.cjs — requirement 21 changes who reads the BOOKS and the bank record, and nothing else.
 * HAND: for every person (hat × level × whole-business flag × sight of costs) the pages outside the books answer as they did before the requirement (develop 025ec1a5c), written out here by hand:
 *       outside = a manager who may edit, or a person of the whole business with sight of costs; attendance = a manager who may edit; pay details = a manager who may edit and holds the whole business.
 *       Every page outside the books asks that one answer (source), and the To do, a page of the books, does not.
 * Offline. Run: node tests/req21-outside-books.test.cjs
 */
// @guard
const assert = require('./support/counted-assert.cjs');
const fs = require('fs');
const path = require('path');
const { mayReadPartyMoney, mayReadBooks } = require('../lib/books-readers');
const { payDetailsGate, hoursGate } = require('../lib/pay-details');

const source = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

(async () => {
  let persons = 0;
  for (const hat of ['manager', 'act', 'cashier', 'audit', 'view_only'])
    for (const level of ['viewer', 'commenter', 'editor'])
      for (const whole of [true, false])
        for (const costs of [true, false]) {
          const req = { identity: { identity_id: 'p', identity_type: 'actor', parent_entity_id: 'shop', hat, access_level: level, whole_entity: whole, can_see_costs: costs } };
          const who = [hat, level, whole, costs].join(' ');
          const doesTheWork = hat === 'manager' && level === 'editor';
          assert.strictEqual(await mayReadPartyMoney(req, 'shop'), doesTheWork || (whole && costs), 'outside the books: ' + who);
          assert.strictEqual(!!payDetailsGate(req), doesTheWork && whole, 'pay details: ' + who);
          assert.strictEqual(!!hoursGate(req), doesTheWork, 'attendance: ' + who);
          if (mayReadBooks(req, 'book')) assert.ok(await mayReadPartyMoney(req, 'shop'), 'whoever reads the books reads outside them: ' + who);
          persons++;
        }
  assert.strictEqual(await mayReadPartyMoney({ api_key: 'k', identity: { identity_type: 'entity' } }, 'shop'), false, 'a key');
  console.log('  ok  ' + persons + ' persons answer outside the books as before');

  assert.ok(!/noMoney\(req\)/.test(source('routes/relationships.js')), 'the supplier list asks sight of costs only, as before');
  assert.strictEqual((source('routes/crm.js').match(/await noPartyMoney\(req\)/g) || []).length, 3);
  assert.ok(/noPartyMoney\(ctx\.req\)/.test(source('lib/home-facts-finance.js')));
  assert.ok(/cut\.noMoney\(req\)/.test(source('lib/books-needs.js')) && !/noPartyMoney/.test(source('lib/books-needs.js')), 'the To do is a page of the books');
  assert.ok(/noMoney\(req\)/.test(source('lib/home-waiting.js')) && !/noPartyMoney/.test(source('lib/home-waiting.js')), 'and Home\'s To do sign asks the same answer as the To do');
  assert.ok(/booksGate\('ownerOrAccountant'\)/.test(source('routes/people.js')), 'a pay run written into the books asks the books gate too');
  console.log('  ok  each page asks its one answer');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
