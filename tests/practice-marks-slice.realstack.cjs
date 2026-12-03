'use strict';
/**
 * tests/practice-marks-slice.realstack.cjs — FIRM LIST (3 Dec 2026): the practice's SET-BASED marks read (books-practice-marks.addMarksSlice: ONE readBatch for several clients, each client's first statement names its own entity)
 * gives every client ITS OWN figures, never another client's, on a REAL Postgres with row-level security (the per-statement binding switch is the access question). Fixture and runner as mis-practice-batch.realstack.cjs.
 * Run on a throwaway database that has the api's migrations:
 *   ADMIN=postgres://postgres:...@host/db APP=postgres://cb_app:...@host/db node tests/practice-marks-slice.realstack.cjs
 * ADMIN seeds three clients (rows only under this run's own ids, deleted at the end), APP (the app role, RLS on) reads them. Without both variables it says so and exits 0 (not part of the offline guard).
 * The fixture differs per client (A has n queries, B n + 1), so a figure carried to the wrong client shows. The slice time is printed.
 * CARD      04-network/ACC-176-AUDITOR-GRANT
 */
const assert = require('assert');
const crypto = require('crypto');
const ADMIN = process.env.ADMIN || process.env.TRUTH_DB, APP = process.env.APP || process.env.DATABASE_URL; /* CI names them TRUTH_DB (the owner role) and DATABASE_URL (cb_app) */
if (!ADMIN || !APP) { console.log('skipped: needs ADMIN and APP (a throwaway migrated database)'); process.exitCode = 0; return; }
process.env.DATABASE_URL = APP;
process.env.NODE_ENV = 'test';
const { Client } = require('pg');
const canon = require('../lib/canon');
const M = require('../lib/books-practice-marks');
const uuid = () => crypto.randomUUID();
const QS = '2026-10-01', TODAY = '2026-11-16';
const MESSAGE = "INSERT INTO chit_messages (sender_entity_id, sender_display_name, thread_type, message_text, entity_id, subject_type, subject_id, msg_type) VALUES ($1,'Sender','external','hello',$2,'mark',$3,'info')";
(async () => {
  const admin = new Client({ connectionString: ADMIN });
  await admin.connect();
  const q = (s, p) => admin.query(s, p);
  const unchanged = canon.seal(['successor_id'], { successor_id: null });
  const ids = [];
  let pass = 0;
  try {
    for (let i = 0; i < 3; i++) {
      const bid = 'BR-SLICE-' + crypto.randomBytes(4).toString('hex');
      const id = (await q("INSERT INTO identities (bridge_id, display_name, country) VALUES ($1,$2,'AU') RETURNING identity_id", [bid, 'Slice client ' + i])).rows[0].identity_id;
      ids.push(id);
      const entries = [];
      for (let k = 1; k <= 6 + i; k++) entries.push((await q("INSERT INTO journal_entry (entity_id, entry_no, posting_date, fiscal_year, period, event_type, currency, total_minor) VALUES ($1,$2,$3,'FY2026-27',4,'sale','AUD',10000) RETURNING entry_id", [id, 'J' + k, '2026-10-' + String(1 + k).padStart(2, '0')])).rows[0].entry_id);
      const mark = async (subject, cls, kind, thread) => q("INSERT INTO review_mark (entity_id, adopter, subject_id, thread_id, kind, class, seal, seal_how, note, by_identity_id, by_entity_id, by_policy, via_kind) VALUES ($1,'acc.audit',$2,$3,$4,$5,$6::jsonb,'successor','n',$1,$1,'grant:auditor','grant')", [id, String(subject), thread || uuid(), kind, cls, JSON.stringify(unchanged)]);
      await mark(entries[0], 'clear', 'checked');
      const t1 = uuid(), t2 = uuid();
      await mark(entries[2], 'open', 'query', t1);
      await mark(entries[3], 'hold', 'on_hold');
      if (i > 0) await mark(entries[4], 'open', 'query', t2);
      await q(MESSAGE, [id, id, t1]);
    }
    /* ONE slice of all three clients (one message) against each client read ALONE under its own binding */
    const rows = ids.map((id) => ({ entity_id: id, quarter_start: QS, setting: { country: 'AU', enabled: true, fy_start_month: 7 }, month_rows: [] }));
    const began = Date.now();
    await M.addMarksSlice(rows, TODAY);
    const sliceMs = Date.now() - began;
    for (let i = 0; i < ids.length; i++) {
      const alone = await M.markFigures(ids[i], QS, TODAY);
      assert.ok(rows[i].queries, 'client ' + i + ' has its marks from the slice');
      assert.deepStrictEqual([rows[i].queries.open, rows[i].queries.on_us, rows[i].entries_checked, rows[i].entries_of], [alone.open, alone.on_us, alone.checked, alone.of], 'client ' + i + ': the slice answers what the client alone answers (no figure from another client)');
      pass++;
    }
    assert.ok(rows[0].queries.open >= 2, 'the fixture shows something: ' + JSON.stringify(rows[0].queries));
    assert.strictEqual(rows[1].queries.open, rows[0].queries.open + 1, 'B has one more query than A, and it is on B only');
    assert.strictEqual(rows[2].queries.open, rows[1].queries.open, 'C has the same open queries as B, its own entries differ');
    pass += 2;
    console.log(pass + ' passed, 0 failed (3 clients in ONE slice: each row = its own client alone, A never carries B; slice ' + sliceMs + ' ms)');
  } finally {
    for (const id of ids) {
      for (const sql of ['DELETE FROM chit_messages WHERE entity_id = $1', 'DELETE FROM review_mark WHERE entity_id = $1', 'DELETE FROM journal_entry WHERE entity_id = $1', 'DELETE FROM identities WHERE identity_id = $1']) await q(sql, [id]).catch(() => {});
    }
    await admin.end();
  }
})().catch((e) => { console.error('FAIL', e.stack || e); process.exitCode = 1; });
