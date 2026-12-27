'use strict';
/**
 * req21-outside-books.test.cjs — requirement 21 changes who reads the BOOKS and the bank record, and nothing else.
 * HAND: for every person (hat × level × whole-business flag × sight of costs) the pages outside the books answer as they did before the requirement (develop 025ec1a5c), written out here by hand:
 *       outside = a manager who may edit, or a person of the whole business with sight of costs; pay details and attendance = a manager who may edit. Nobody loses and nobody gains.
 *       Every page outside the books asks that one answer (source), and the To do, a page of the books, does not.
 * Offline. Run: node tests/req21-outside-books.test.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { mayReadPartyMoney, mayReadBooks } = require('../lib/books-readers');
const { payDetailsGate } = require('../lib/pay-details');

const source = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
let costsOnRow = false;
const realQuery = db.query;
db.query = async (text, values) => (/SELECT can_see_costs FROM identities/.test(String(text)) ? { rows: [{ can_see_costs: costsOnRow }] } : realQuery(text, values));

(async () => {
  let persons = 0;
  for (const hat of ['manager', 'act', 'cashier', 'audit', 'view_only'])
    for (const level of ['viewer', 'commenter', 'editor'])
      for (const whole of [true, false])
        for (const costs of [true, false]) {
          costsOnRow = costs;
          const req = { identity: { identity_id: 'p', identity_type: 'actor', parent_entity_id: 'shop', hat, access_level: level, whole_entity: whole, can_see_costs: costs } };
          const who = [hat, level, whole, costs].join(' ');
          const doesTheWork = hat === 'manager' && level === 'editor';
          assert.strictEqual(await mayReadPartyMoney(req, 'shop'), doesTheWork || (whole && costs), 'outside the books: ' + who);
          assert.strictEqual(!!payDetailsGate(req), doesTheWork, 'pay details: ' + who);
          if (mayReadBooks(req, 'book')) assert.ok(await mayReadPartyMoney(req, 'shop'), 'whoever reads the books reads outside them: ' + who);
          persons++;
        }
  assert.strictEqual(await mayReadPartyMoney({ api_key: 'k', identity: { identity_type: 'entity' } }, 'shop'), false, 'a key');
  console.log('  ok  ' + persons + ' persons answer outside the books as before');

  assert.ok(!/noMoney\(req\)/.test(source('routes/relationships.js')), 'the supplier list asks sight of costs only, as before');
  assert.strictEqual((source('routes/crm.js').match(/await noPartyMoney\(req\)/g) || []).length, 3);
  assert.ok(/noPartyMoney\(ctx\.req\)/.test(source('lib/home-facts-finance.js')) && /noPartyMoney\(req\)/.test(source('lib/home-waiting.js')));
  assert.ok(/cut\.noMoney\(req\)/.test(source('lib/books-needs.js')) && !/noPartyMoney/.test(source('lib/books-needs.js')), 'the To do is a page of the books');
  assert.ok(/booksGate\('ownerOrAccountant'\)/.test(source('routes/people.js')), 'a pay run written into the books asks the books gate too');
  console.log('  ok  each page asks its one answer');
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
