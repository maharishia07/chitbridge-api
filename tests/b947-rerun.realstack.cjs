'use strict';
/**
 * tests/b947-rerun.realstack.cjs - migration b947 (journal_entry.source_gen): a SECOND and THIRD run on a database that already has it is a no-op (cb-db gate DB-79).
 * HAND FIGURES: the schema was built from every migration (b947 ran once, in the fresh-db build). Running the file twice more changes nothing:
 *   1 the column exists, integer, NOT NULL, default 0 (one column, not two) · 2 journal_entry_src_uq is the three-column index (entity_id, source_ref, source_gen), still UNIQUE and partial (source_ref IS NOT NULL)
 *   3 no journal_entry_src_gen_uq is left over · 4 exactly one index of that name · 5 the journal's insert-only guard is untouched. (The index's refusal of a second row of one generation is proved in bank-line-readd's own check, step 8.)
 * Throwaway database only (the owner connection is the box's throwaway postgres). CARD 16-finance/bank-reconciliation-and-bank-rail
 */
const fs = require('fs'), path = require('path');
const owner = process.env.CB_OWNER_DB_URL || '';
if (!/@(localhost|127\.0\.0\.1|db)[:/]/.test(owner)) { console.error('REFUSED: needs CB_OWNER_DB_URL on the throwaway database'); process.exit(3); }
const { Client } = require('pg');
let pass = 0, fail = 0;
const ok = (what, cond, info) => { if (cond) { pass++; console.log('  ok   ' + what); } else { fail++; console.log('  FAIL ' + what + (info ? '\n         ' + String(info).slice(0, 500) : '')); } };
(async () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'b947_journal_entry_source_gen.sql'), 'utf8');
  const db = new Client({ connectionString: owner });
  await db.connect();
  try {
    for (const run of [2, 3]) {
      let failure = null;
      try { await db.query(sql); } catch (error) { failure = error; }
      ok('run ' + run + ' of the file ends without an error', !failure, failure && failure.message);
    }
    const col = await db.query("SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'journal_entry' AND column_name = 'source_gen'");
    ok('1 one source_gen column: integer, NOT NULL, default 0', col.rows.length === 1 && col.rows[0].data_type === 'integer' && col.rows[0].is_nullable === 'NO' && col.rows[0].column_default === '0', JSON.stringify(col.rows));
    const idx = await db.query("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'journal_entry' AND indexname IN ('journal_entry_src_uq', 'journal_entry_src_gen_uq')");
    const named = idx.rows.filter((row) => row.indexname === 'journal_entry_src_uq');
    ok('2 journal_entry_src_uq: UNIQUE, (entity_id, source_ref, source_gen), partial on source_ref', named.length === 1 && /UNIQUE/.test(named[0].indexdef) && /\(entity_id, source_ref, source_gen\)/.test(named[0].indexdef) && /source_ref IS NOT NULL/.test(named[0].indexdef), JSON.stringify(idx.rows));
    ok('3 no journal_entry_src_gen_uq left over', !idx.rows.some((row) => row.indexname === 'journal_entry_src_gen_uq'), JSON.stringify(idx.rows));
    ok('4 exactly one index of the name', named.length === 1);
    const guard = await db.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'journal_entry'::regclass AND tgname = 'journal_entry_insert_only'");
    ok('5 the insert-only guard of the journal is untouched', guard.rows[0].n === 1);
  } finally { await db.end(); }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
