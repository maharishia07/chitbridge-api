/**
 * tests/bankr7-overtaken.test.cjs - AU walk R7-09: a back-dated entry into a signed-off bank month is warned, and the sign-off reads as out of date.
 * OWNS      bank-rec-log.overtakenBy (ONE query: entries on the signed account, dated inside the sign-off's period, made after it was signed; reversals count) · signedOver (the sign-offs holding a date)
 *           · books-manual.flagSignedBank wiring (the flag BANK_MONTH_SIGNED on POST /preview). Hand case: October signed 29 Nov; MJ/2026-27/000007 dated 27 Oct posted later -> overtaken_n 1.
 *           Fails when the query or the flag is removed. Pure: a fake handle, no database.
 * Run: node tests/bankr7-overtaken.test.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const L = require('../lib/bank-rec-log');
(async () => {
  const seen = [];
  const db = { query: async (sql, args) => { seen.push({ sql, args }); return { rows: [{ seq: '12', n: 1 }] }; } };
  const map = await L.overtakenBy(db, 'e1', [{ seq: 12 }, { seq: 13 }]);
  ok(map.get('12') === 1 && !map.has('13'), 'seq 12 overtaken by 1 entry, seq 13 not');
  ok(seen.length === 1, 'ONE query for every statement read');
  ok(/en\.created_at > s\.made_at/.test(seen[0].sql) && /BETWEEN s\.period_from AND s\.period_to/.test(seen[0].sql) && /li\.account_id = s\.account_id/.test(seen[0].sql) && /s\.entity_id = \$1/.test(seen[0].sql), 'dated inside the period, made after the sign-off, on the signed account, this entity');
  ok((await L.overtakenBy(db, 'e1', [])).size === 0 && seen.length === 1, 'no statements, no query');
  const read = fs.readFileSync(require('path').join(__dirname, '..', 'lib', 'bank-rec-log.js'), 'utf8');
  ok(/overtaken_n: overtaken\.get/.test(read), 'the log carries overtaken and overtaken_n on each statement');
  const manual = fs.readFileSync(require('path').join(__dirname, '..', 'lib', 'books-manual.js'), 'utf8');
  ok(/BANK_MONTH_SIGNED/.test(manual) && /await flagSignedBank\(entity, c, out\)/.test(manual), 'the preview flags a date inside a signed bank period (a warning, not a refusal)');
  ok(!/refused\([^)]*BANK_MONTH_SIGNED/.test(manual), 'never a refusal');
  console.log(checks + ' checks');
})().catch((e) => { console.error(e); process.exit(1); });
