'use strict';
/**
 * tests/bank-accepted-link.realstack.cjs — R8-04: THE SQL TWIN OF THE LIVE-ACCEPT RULE EQUALS THE JS RULE, ON REAL POSTGRES.
 * bank-source-ref.acceptedFromBankLineSql(alias) is the statement-side twin of liveAcceptsOf + acceptedLineOf (+ "a reversed entry has no link"), used by /attention's no_source count.
 * One fixture (accept; accept then undo; accept, undo, re-accept; accepted then reversed; never accepted; an accept naming the entry by id) is run through BOTH and the answers are compared with each other
 * and with the HAND answer written beside each case: two carried answers compared, no third formula. TEMP tables named bank_rec_log and journal_entry shadow the real ones for this session only; nothing real is touched.
 * Run: DATABASE_URL=postgres://… node tests/bank-accepted-link.realstack.cjs   (CI: the throwaway cb_s41 database)
 */
const assert = require('assert');
const { Client } = require('pg');
const ref = require('../lib/bank-source-ref');
const rec = require('../lib/bank-rec-log');

const URL = process.env.DATABASE_URL;
if (!URL) { console.log('bank-accepted-link.realstack: no DATABASE_URL, nothing to run (CI integration job sets it)'); process.exit(0); }

const ENTITY = '4da67cce-f8fd-4775-9cac-bbdbd80569e0';
const uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
/* the timeline of marks, oldest first (seq is the order) */
const MARKS = [
  { seq: 1, line_key: 'k:L1', act: 'accept', entry_ids: ['MJ/1#1'] }, // E1 accepted
  { seq: 2, line_key: 'k:L2', act: 'accept', entry_ids: ['MJ/2#1'] }, // E2 accepted ...
  { seq: 3, line_key: 'k:L2', act: 'undo', entry_ids: [] }, //          ... then undone
  { seq: 4, line_key: 'k:L3', act: 'accept', entry_ids: ['MJ/3#1'] }, // E3 accepted ...
  { seq: 5, line_key: 'k:L3', act: 'undo', entry_ids: [] }, //          ... undone ...
  { seq: 6, line_key: 'k:L3', act: 'accept', entry_ids: ['MJ/3#1'] }, // ... accepted again
  { seq: 7, line_key: 'k:L4', act: 'accept', entry_ids: ['MJ/4#1'] }, // E4 accepted, then the books reversed it
  { seq: 8, line_key: 'k:L6', act: 'accept', entry_ids: [uid(6) + '#2'] } // E6 named by its id
];
const ENTRIES = [
  { no: 1, entry_no: 'MJ/1', hand: true },
  { no: 2, entry_no: 'MJ/2', hand: false },
  { no: 3, entry_no: 'MJ/3', hand: true },
  { no: 4, entry_no: 'MJ/4', hand: false, reversedBy: 9 },
  { no: 5, entry_no: 'MJ/5', hand: false },
  { no: 6, entry_no: 'MJ/6', hand: true }
];

(async () => {
  const db = new Client({ connectionString: URL });
  await db.connect();
  let checks = 0;
  try {
    await db.query('CREATE TEMP TABLE bank_rec_log (entity_id uuid, account_id uuid, file_hash text, kind text, act text, line_key text, entry_ids text[], seq bigint)');
    await db.query('CREATE TEMP TABLE journal_entry (entity_id uuid, entry_id uuid, entry_no text, reverses_entry_id uuid)');
    for (const mark of MARKS) await db.query("INSERT INTO bank_rec_log VALUES ($1, $6, $7, 'mark', $2, $3, $4, $5)", [ENTITY, mark.act, mark.line_key, mark.entry_ids, mark.seq, uid(77), 'h1']); /* one account, one file: the cross-file undo is bank-statement-contradicted.realstack.cjs */
    for (const entry of ENTRIES) await db.query('INSERT INTO journal_entry VALUES ($1, $2, $3, NULL)', [ENTITY, uid(entry.no), entry.entry_no]);
    await db.query('INSERT INTO journal_entry VALUES ($1, $2, $3, $4)', [ENTITY, uid(9), 'MJ/9', uid(4)]); /* the reversal of E4 */
    const sql = rec.acceptedFromBankLineSql('je');
    const live = ref.liveAcceptsOf(MARKS);
    for (const entry of ENTRIES) {
      const viaSql = (await db.query(`SELECT ${sql} AS linked FROM journal_entry je WHERE je.entity_id = $1 AND je.entry_id = $2`, [ENTITY, uid(entry.no)])).rows[0].linked;
      const viaJs = !!ref.acceptedLineOf({ entry_no: entry.entry_no, entry_id: uid(entry.no) }, live) && !entry.reversedBy;
      assert.strictEqual(viaSql, entry.hand, entry.entry_no + ': SQL equals the hand answer');
      assert.strictEqual(viaJs, entry.hand, entry.entry_no + ': JS equals the hand answer');
      assert.strictEqual(viaSql, viaJs, entry.entry_no + ': SQL equals JS');
      checks += 3;
    }
  } finally {
    await db.end();
  }
  console.log('bank-accepted-link.realstack: ' + checks + ' checks, 0 failed');
})().catch((err) => { console.error(err); process.exit(1); });
