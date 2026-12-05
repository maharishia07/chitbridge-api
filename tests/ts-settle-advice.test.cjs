/**
 * ts-settle-advice.test.cjs - TS-4 (Athi, 5 Dec 2026): a payment advice is a READ-ONLY chit-thread line, the FACT and the DATE of payment, never the amount, and nothing is mirrored into the books.
 * Hand figures: a bill of 350.00 marked paid at 2026-12-04T22:30:00Z by a shop in Australia/Sydney: the shop's day is 2026-12-05 (UTC+11), so the line says "Hill Cafe marked this paid on 2026-12-05." and carries no "350".
 * Also: the withdraw check (paidFactsOf and its readers) never reads a thread message, so the advice cannot change what a withdrawal is refused for; and before b931 runs the press survives (savepoint, rollback, logged).
 */
'use strict';
process.env.DATABASE_URL = '';
process.env.NODE_ENV = 'test';
const fs = require('fs');
const path = require('path');
const API = path.join(__dirname, '..');
const paid = require(path.join(API, 'lib', 'chit-paid'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const SHOP = 'a0000000-0000-4000-8000-000000000504', CHIT = 'c0000000-0000-4000-8000-000000000504';
const payment = { method: 'bank', amount: 350, amount_minor: 35000, at: '2026-12-04T22:30:00Z' };
const dbOf = (failDeliver) => {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (/FROM identities/.test(sql)) return { rows: [{ display_name: 'Hill Cafe', timezone: 'Australia/Sydney' }] };
      if (/chit_message_deliver/.test(sql)) { if (failDeliver) throw Object.assign(new Error('violates check constraint chk_chit_messages_msg_type'), { code: '23514' }); return { rows: [{ created_at: new Date().toISOString() }] }; }
      return { rows: [], rowCount: 0 };
    }
  };
};

(async () => {
  const db = dbOf(false);
  const wrote = await paid.adviceLine(db, SHOP, CHIT, payment);
  const deliver = db.calls.find((call) => /chit_message_deliver/.test(call.sql));
  ok('the advice line is written, to the thread (external), kind payment_advice', wrote === true && deliver && deliver.params[4] === 'external' && deliver.params[6] === 'payment_advice', JSON.stringify(deliver));
  ok('the words are the fact and the shop\'s own DAY (UTC 04 Dec 22:30 is 05 Dec in Sydney)', deliver && deliver.params[5] === 'Hill Cafe marked this paid on 2026-12-05.', deliver && deliver.params[5]);
  ok('the amount and the method are NOT in the line', deliver && !/350|35000|bank/.test(deliver.params[5]));
  ok('nothing is posted: no books, no status and no timeline write from the advice', db.calls.every((call) => !/journal|books_|chit_status|state_log|chit_log_/.test(call.sql)));
  ok('the same builder serves both sides (the payer\'s own name; no side named)', paid.adviceWords('Acme Supplies', '2026-12-05') === 'Acme Supplies marked this paid on 2026-12-05.');

  const refused = dbOf(true);
  const failed = await paid.adviceLine(refused, SHOP, CHIT, payment);
  ok('before b931 runs: the CHECK refusal is caught inside a savepoint, the press goes on (false), the transaction is rolled back to it', failed === false && refused.calls.some((call) => /^ROLLBACK TO SAVEPOINT payment_advice/.test(call.sql)) && refused.calls.some((call) => /^SAVEPOINT payment_advice/.test(call.sql)));

  const source = fs.readFileSync(path.join(API, 'lib', 'chit-paid.js'), 'utf8');
  const readers = ['tenderOn', 'receiptInBooks', 'pressInBooks', 'noticeOn', 'paidFactsOf'].map((name) => {
    const at = source.indexOf('async function ' + name + '(');
    return at < 0 ? '' : source.slice(at, source.indexOf('\n}\n', at));
  });
  ok('withdraw is unchanged: none of the paid-fact readers reads a thread message (chit_messages) or the advice kind', readers.every((body) => body.length > 0 && !/chit_messages|payment_advice|ADVICE_TYPE/.test(body)));
  const route = fs.readFileSync(path.join(API, 'routes', 'chits.js'), 'utf8');
  ok('pin: the one Mark-paid door writes the advice beside tellPaid, in the same transaction', /tellPaid\(db, entity_id, chit_id\)[\s\S]{0,200}adviceLine\(db, entity_id, chit_id, payment\)/.test(route));
  ok('pin: the kind is in the one list of thread kinds and in b931', /'payment_advice'/.test(fs.readFileSync(path.join(API, 'lib', 'message-limit.js'), 'utf8')) && /payment_advice/.test(fs.readFileSync(path.join(API, 'migrations', 'b931_msg_type_payment_advice.sql'), 'utf8')));
  console.log('\n   ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('   CRASH ' + (e && e.stack)); process.exit(1); });
