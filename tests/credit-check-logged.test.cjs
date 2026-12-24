// @guard
/**
 * credit-check-logged.test.cjs — FIN-185: a credit limit that could not be checked lets the sale through, as before, and is no longer silent: one warning names the shop and the cause.
 * UNIT      lib/finance-terms.js creditSaleCheck
 * CARD      16-finance/finance-terms
 * It goes red when: the failed check writes no line · the line carries the customer or the amount · a check that worked writes one · the sale starts to be blocked (that is the owner's decision, not this test's).
 */
'use strict';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
const Terms = require('../lib/finance-terms'), log = require('../lib/logger'), db = require('../db'), hooks = require('../lib/books-hooks'), schema = require('../lib/schema');
const Books = require('../lib/books'), Engines = require('../lib/books-engines');
const { ok, done } = require('./lib/cat-proof-kit.cjs');
const said = [];
log.warn = (message, context) => said.push({ message, context });
schema.hasColumn = async () => false;
schema.hasTable = async () => true;
hooks.isOn = async () => ({ enabled: true, country: 'IN', functional_currency: 'INR' });
const CUSTOMER = 'c0000000-0000-4000-8000-0000000000aa';
const bill = (currency) => ({ currency, customer: { entity_id: CUSTOMER }, client_ref: 'NEW-1', payment: { parts: [{ how: 'On credit', amount: 4321 }] } });
const about = () => said.filter((one) => /credit limit was not checked/.test(one.message));

(async () => {
  db.withEntity = async () => { throw Object.assign(new Error('connection lost'), { code: '08006' }); };
  const failed = await Terms.creditSaleCheck('E1', bill('INR'));
  ok('the check fails: the sale is let through, as before', failed.over === false && !failed.mismatch, JSON.stringify(failed));
  ok('…and ONE warning says so, with the shop and the cause', about().length === 1 && about()[0].context.entity_id === 'E1' && about()[0].context.err === '08006', JSON.stringify(said));
  ok('the line holds neither the customer nor the amount', !JSON.stringify(about()).includes(CUSTOMER) && !/4321/.test(JSON.stringify(about())), JSON.stringify(about()));

  said.length = 0;
  const waiting = [];
  db.withEntity = async (entity, run) => run({ query: async (sql) => ({ rows: /FROM chit_header h/.test(String(sql)) ? waiting : [{ credit_days: null, credit_limit_minor: '1000000' }] }) });
  Books.controlOf = async () => ({ account_id: 'A' });
  Books.partyItems = async () => [{ party_id: CUSTOMER }];
  Engines.receivables = () => ({ outstanding: () => ({ by_party: { [CUSTOMER]: 600000 } }) });
  const over = await Terms.creditSaleCheck('E1', bill('INR'));
  ok('owed 6,000.00 and a bill of 4,321.00 against a limit of 10,000.00 is over by hand (1032100 > 1000000)', over.over === true && over.after_minor === 1032100, JSON.stringify(over));
  ok('a check that worked writes no such line', about().length === 0, JSON.stringify(said));
  waiting.push({ business_json: Object.assign(bill('USD'), { client_ref: 'OLD-1' }) });
  const mixed = await Terms.creditSaleCheck('E1', bill('INR'));
  ok('two currencies are still refused by name, not logged as a failed check', !!mixed.mismatch && about().length === 0, JSON.stringify(mixed));
  done();
})().catch((e) => { console.error(e); process.exitCode = 1; });
