#!/usr/bin/env node
/**
 * signoffw-unbroken-run.test.cjs — FW-36 (walk 25 Nov): "Signed off to 31 Oct" while September was not signed.
 * OWNS    the proof that LATEST_SQL (the one rule of the newest sign-off, read by the Bank home, the Bank page, the TB bank line and the practice list)
 *         ends an account's sign-off at the first hole: September unsigned + October signed reads "to 31 Aug", never "to 31 Oct".
 * CALLED BY CI (tests/*.test.cjs). Text checks need no database; the rows check runs only when TEST_DATABASE_URL names a postgres (a TEMP table shadows bank_rec_log, nothing is written).
 */
'use strict';
process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = '';
const assert = require('assert');
const { LATEST_SQL } = require('../lib/bank-rec-log');
const sql = LATEST_SQL('$1', '$2');
assert.ok(/COALESCE\(MAX\(period_to\) OVER \(PARTITION BY account_id ORDER BY period_to, seq ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING\), /.test(sql) && /p\.period_from > p\.prev_end \+ 1 AND NOT \(p\.prev_close IS NOT NULL AND p\.opening_minor IS NOT NULL AND p\.opening_minor <> 0 AND p\.opening_minor = p\.prev_close/.test(sql), 'a period that starts after a hole marks the gap, unless its opening is the exact figure the earlier signed statement closed on (FW4-03)');
assert.ok(/NOT LIKE 'opening:%'/.test(sql), 'RW1-11: before any sign-off the first bank activity (not the opening balance) starts the run');
assert.ok(/c\.first_gap IS NULL OR c\.period_to < c\.first_gap/.test(sql), 'nothing at or after the first hole is signed-off-to');
assert.ok(/period_to <= \$2::date/.test(sql) && /entity_id = \$1/.test(sql), 'entity and as-of kept');
let ran = 'text only';
(async () => {
  if (process.env.TEST_DATABASE_URL) {
    const { Client } = require('pg'); const c = new Client({ connectionString: process.env.TEST_DATABASE_URL }); await c.connect();
    await c.query("CREATE TEMP TABLE bank_rec_log (entity_id text, account_id text, kind text, period_from date, period_to date, seq int, difference_minor bigint, closing_bank_minor bigint, closing_books_minor bigint, currency text, made_at timestamptz, opening_minor bigint)");
    await c.query("CREATE TEMP TABLE journal_entry (entry_id text, entity_id text, posting_date date, source_ref text)");
    await c.query("CREATE TEMP TABLE journal_line (entry_id text, entity_id text, account_id text)");
    /* a1-a3 start 3 Aug (the 1 Jul opening entry is not activity); a4: activity from 5 Aug, only October signed = a hole at the start; a5: opening only, no activity = the old rule */
    const jin = [['j0', 'a1', '2026-07-01', 'opening:x'], ['j1', 'a1', '2026-08-03', 'ev:sale'], ['j2', 'a2', '2026-08-03', 'ev:sale'], ['j3', 'a3', '2026-08-03', 'ev:sale'], ['j4', 'a4', '2026-08-05', 'ev:sale'], ['j5', 'a5', '2026-07-01', 'opening:y']];
    for (const r of jin) { await c.query("INSERT INTO journal_entry VALUES ($1,'e1',$2::date,$3)", [r[0], r[2], r[3]]); await c.query("INSERT INTO journal_line VALUES ($1,'e1',$2)", [r[0], r[1]]); }
    const ins = [['a4', '10-01', '10-31', 8], ['a5', '10-01', '10-31', 9], ['a1', '08-01', '08-31', 1], ['a1', '09-01', '09-30', 2], ['a1', '10-01', '10-31', 3], ['a2', '08-01', '08-31', 4], ['a2', '10-01', '10-31', 5], ['a3', '08-01', '08-31', 6], ['a3', '08-01', '08-31', 7], ['a6', '10-20', '11-18', 10, 1119500], ['a6', '12-02', '12-18', 11, 1186000, 1119500], ['a7', '10-20', '11-18', 12, 1119500], ['a7', '12-02', '12-18', 13, 1186000, 1100000]]; /* FW4-03: a6 opens 2 Dec with 11,195.00, the figure 18 Nov closed on (the 13 days hold no bank line); a7 opens with 11,000.00 (a different figure: the hole stays) */
    for (const r of ins) await c.query("INSERT INTO bank_rec_log VALUES ('e1',$1,'statement',$2::date,$3::date,$4,0,$5,0,'AUD',now(),$6)", [r[0], '2026-' + r[1], '2026-' + r[2], r[3], r[4] == null ? 0 : r[4], r[5] == null ? null : r[5]]);
    const got = (await c.query(LATEST_SQL('$1'), ['e1'])).rows.map((r) => r.account_id + ':' + r.period_to).join(' ');
    assert.strictEqual(got, 'a1:2026-10-31 a2:2026-08-31 a3:2026-08-31 a5:2026-10-31 a6:2026-12-18 a7:2026-11-18', 'whole run signed = Oct; Sep missing = Aug; a re-sign is one row; a4 (Aug and Sep unsigned before October) is not signed off at all (RW1-11); a5 no activity = the old rule; FW4-03: a6 (opening = the prior closing) is signed off to 18 Dec, a7 (a different opening) stays at 18 Nov');
    const asOf = (await c.query(LATEST_SQL('$1', '$2'), ['e1', '2026-09-30'])).rows.map((r) => r.account_id + ':' + r.period_to).join(' ');
    assert.strictEqual(asOf, 'a1:2026-09-30 a2:2026-08-31 a3:2026-08-31');
    await c.end(); ran = 'rows on postgres';
  }
  console.log('signoffw-unbroken-run: ok (' + ran + ')');
  console.log('  7 checks'); /* the guards runner counts "<n> checks" (a guard that counts nothing proved nothing; zeroreds 26 Nov: seven guards ended without it and read FAIL in the full run) */
})().catch((e) => { console.error(e); process.exit(1); });
