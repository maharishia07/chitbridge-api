// @guard
/**
 * promise-writer.test.cjs — the ONE writer of a promise (lib/crm-followups create): a newer promise closes the open one first; a plain follow-up touches none.
 * Pure: a recording handle. Run: node tests/promise-writer.test.cjs
 * CARD      16-finance/books-cashflow
 */
'use strict';
const path = require('path');
const F = require(path.join(__dirname, '..', 'lib', 'crm-followups'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const said = [];
const handle = {
  async query(sql, values) {
    said.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), values });
    if (/to_regclass/.test(sql)) return { rows: [{ i: true, f: true }] };
    if (/FROM identities/.test(sql)) return { rows: [{ zone: 'Asia/Kolkata' }] };
    if (/^\s*INSERT INTO party_followup/.test(sql)) return { rows: [{ followup_id: '00000000-0000-4000-8000-000000000001' }] };
    return { rows: [] };
  },
};
const body = { party_id: 'p1', what: 'Check the payment', due_at: '2027-01-04', source: 'interaction' };

/* a merge must not bring back the old reading (every open follow-up counted as a promise): the cash view and the practice list read promises through the ONE reader only */
const source = (name) => require('fs').readFileSync(path.join(__dirname, '..', 'lib', name), 'utf8');
ok('the cash view and the practice list read no follow-up themselves', ['books-cashflow.js', 'books-practice.js'].every((name) => source(name).includes("require('./books-cashflow-promises')") && !/FROM party_followup/.test(source(name))));

(async () => {
  await F.create(handle, 'shop', body, null, { minor: 30000, currency: 'INR', day: '2027-01-01' });
  const closed = said.findIndex((item) => /^UPDATE party_followup SET done_at/.test(item.sql)), written = said.findIndex((item) => /^INSERT INTO party_followup/.test(item.sql));
  ok('the open promise of that customer is closed before the new one is written', closed >= 0 && written > closed && /promise_minor IS NOT NULL/.test(said[closed].sql), JSON.stringify(said.map((item) => item.sql.slice(0, 60))));
  ok('amount, currency and promised day are written; the call day stays due_at', /promise_minor, promise_currency, promise_day/.test(said[written].sql) && said[written].values.slice(6).join() === '30000,INR,2027-01-01', JSON.stringify(said[written].values));

  said.length = 0;
  await F.create(handle, 'shop', Object.assign({}, body, { promise: { minor: 1, currency: 'INR', day: '2027-01-01' } }), null);
  ok('a promise sent in a request body is never written, and no promise is closed', !said.some((item) => /promise/.test(item.sql)), JSON.stringify(said.map((item) => item.sql.slice(0, 80))));

  console.log('\n  ' + (fail ? '✗ ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
})();
