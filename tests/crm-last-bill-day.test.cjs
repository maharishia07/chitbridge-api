/* CRM record bills.last_at is ONE format, a day (YYYY-MM-DD): a chit says an ISO moment, the ledger a day, the record says a day either way (cb-api refusal of #1530). Fails when the ISO form comes back. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crm = require('../lib/crm');
let n = 0; const ok = (what, fn) => { fn(); n++; };
ok('a chit moment alone is said as its day', () => assert.strictEqual(crm.lastBillDay('2026-10-12T22:30:00.000Z', null), '2026-10-12'));
ok('a ledger day alone stays a day', () => assert.strictEqual(crm.lastBillDay(null, '2026-10-12'), '2026-10-12'));
ok('the newest by day wins across the two formats, and the answer is never an ISO moment', () => {
  const out = crm.lastBillDay('2026-10-12T23:59:59.000Z', '2026-10-13');
  assert.strictEqual(out, '2026-10-13'); assert.ok(/^\d{4}-\d\d-\d\d$/.test(out), 'last_at must be YYYY-MM-DD, got ' + out);
});
ok('a Date is said as a day too; no bills is null', () => { assert.strictEqual(crm.lastBillDay(new Date('2026-11-01T10:00:00Z')), '2026-11-01'); assert.strictEqual(crm.lastBillDay(null, null), null); });
ok('the record builds last_at only through lastBillDay', () => assert.ok(/last_at: crmLib\.lastBillDay\(/.test(fs.readFileSync(path.join(__dirname, '..', 'routes', 'crm.js'), 'utf8'))));
console.log(n + ' checks');
