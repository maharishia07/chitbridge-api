'use strict';
/**
 * tests/bank-statement-contradicted.realstack.cjs — FABLE-1130C-01 / REQ-BANK-ONE-STATEMENT: the contradicted-sign-off SQL (bank-status.laterStatements) ON REAL POSTGRES, with rows.
 * OWNS      the proof of the rule "a worked file contradicts a sign-off when a LIVE accept mark, made after it, is for a line DATED INSIDE the signed period; an undo only counts in the SAME account and file"
 * USES      lib/bank-status.js laterStatements · LIVE_ACCEPT · lib/bank-rec-reopen LIVE (the fake-db SQL-text test passed a cross-file undo bug; rows are the proof)
 * FLOW      TEMP tables bank_rec_log and bank_statement_file shadow the real ones for this session only ──▶ marks and sign-offs of the R5 cafe ──▶ laterStatements ──▶ the hand answer beside each case
 * FAILS WHEN  an undo of the same line key in another file or account kills the accept (H14); a later month's file contradicts an earlier sign-off (H12, H13); a re-opened sign-off is flagged (H9); a file nobody worked on contradicts (H7)
 * Run: DATABASE_URL=postgres://… node tests/bank-statement-contradicted.realstack.cjs   (CI only: the throwaway cb_s41 database)
 */
const assert = require('assert');
const { Client } = require('pg');
const ST = require('../lib/bank-status');

const URL = process.env.DATABASE_URL;
if (!URL) { console.log('bank-statement-contradicted.realstack: no DATABASE_URL, nothing to run (CI integration job sets it)'); process.exit(0); }

const E = '4da67cce-f8fd-4775-9cac-bbdbd80569e0';
const uid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const A = uid(1), B = uid(2), C = uid(3), D = uid(4);
const L1 = '2026-10-08|in|33000|L1';

(async () => {
  const db = new Client({ connectionString: URL });
  await db.connect();
  let checks = 0, seq = 0;
  const said = async (seqs, label, want) => {
    const got = await ST.laterStatements(db, E, seqs.map((n) => ({ seq: n })));
    for (const [n, name] of Object.entries(want)) { assert.strictEqual(got.has(n) ? got.get(n).name : null, name, label + ' · sign-off ' + n); checks++; }
  };
  const signoff = async (account, from, to, hash) => { seq++; await db.query("INSERT INTO bank_rec_log (entity_id, account_id, seq, kind, period_from, period_to, file_hash) VALUES ($1, $2, $3, 'statement', $4, $5, $6)", [E, account, seq, from, to, hash]); return seq; };
  const mark = async (account, act, key, hash) => { seq++; await db.query("INSERT INTO bank_rec_log (entity_id, account_id, seq, kind, act, line_key, file_hash) VALUES ($1, $2, $3, 'mark', $4, $5, $6)", [E, account, seq, act, key, hash]); return seq; };
  const file = (id, account, name, hash, from, to) => db.query('INSERT INTO bank_statement_file (entity_id, account_id, id, name, sha256, period_from, period_to) VALUES ($1, $2, $3, $4, $5, $6, $7)', [E, account, id, name, hash, from, to]);
  try {
    await db.query('CREATE TEMP TABLE bank_rec_log (entity_id uuid, account_id uuid, seq bigint, kind text, act text, line_key text, file_hash text, period_from date, period_to date)');
    await db.query('CREATE TEMP TABLE bank_statement_file (entity_id uuid, account_id uuid, id bigint, name text, sha256 text, period_from date, period_to date)');
    /* the R5 cafe: the Q1 sign-off (1 Jul to 30 Sep), then the q2 sign-off (1 Oct to 28 Nov) resting on the q2 file; the October file is worked afterwards */
    const q1 = await signoff(A, '2026-07-01', '2026-09-30', 'q1');
    const q2 = await signoff(A, '2026-10-01', '2026-11-28', 'q2');
    await file(1, A, 'cafe-q2-2026-27.csv', 'q2', '2026-10-01', '2026-11-28');
    await file(2, A, 'cafe-oct-2026-circle.csv', 'oct', '2026-10-08', '2026-10-31');
    await mark(A, 'accept', L1, 'oct'); /* accepted after both sign-offs, a line dated 8 Oct */
    await said([q2], 'H1 the October file contradicts the q2 sign-off', { [q2]: 'cafe-oct-2026-circle.csv' }); /* hand: October line inside 1 Oct to 28 Nov */
    await said([q1], 'H13 the Q1 sign-off ended 30 Sep: an October line is not inside it', { [q1]: null });
    await mark(A, 'undo', L1, 'q2'); /* the SAME line key undone in the OTHER file of the account (H14a) */
    await said([q2], 'H14a an undo in the q2 file does not kill the accept in the October file', { [q2]: 'cafe-oct-2026-circle.csv' });
    await mark(B, 'undo', L1, 'oct'); /* the same key and file hash on ANOTHER account (H14b) */
    await said([q2], 'H14b an undo on another account does not kill it', { [q2]: 'cafe-oct-2026-circle.csv' });
    /* H12: an October sign-off and a card cycle 20 Oct to 19 Nov with one line accepted on 5 Nov: no signed line changed */
    const octSign = await signoff(C, '2026-10-01', '2026-10-31', 'octsign');
    await file(3, C, 'cafe-card-cycle.csv', 'nov', '2026-10-20', '2026-11-19');
    await mark(C, 'accept', '2026-11-05|out|4500|FEE', 'nov');
    await said([octSign], 'H12 a November line never contradicts an October sign-off', { [octSign]: null });
    /* H7: a later file nobody worked on */
    const d = await signoff(D, '2026-10-01', '2026-10-31', 'dsign');
    await file(4, D, 'unworked.csv', 'unworked', '2026-10-01', '2026-10-31');
    await said([d], 'H7 a file with no accept mark never contradicts', { [d]: null });
    /* a real undo (same account, same file, same line) ends the contradiction */
    await mark(A, 'undo', L1, 'oct');
    await said([q2], 'an undo in the same account and file clears it', { [q2]: null });
    /* accepted again: back; then the sign-off is re-opened (H9): not read, never flagged */
    await mark(A, 'accept', L1, 'oct');
    await said([q2], 'accepted again', { [q2]: 'cafe-oct-2026-circle.csv' });
    await mark(A, 'note', 'reopen:' + q2, null);
    await said([q2], 'H9 a re-opened sign-off is never flagged', { [q2]: null });
    console.log('bank-statement-contradicted.realstack ok (' + checks + ' checks)');
  } finally {
    await db.end();
  }
})().catch((err) => { console.error('bank-statement-contradicted.realstack FAILED', err.message); process.exitCode = 1; });
