#!/usr/bin/env node
// @guard
/**
 * b950 — the index that answers "was this taken back?" on party_item (lane db-reversal-index-1218, 18 Dec 2026).
 * WHY. books-cash-docs openPayments asks NOT EXISTS (reversal r WHERE r.reverses = p.ref OR r.ref = p.ref) once per on_account row; with no index starting
 *      (entity_id, reverses) the planner read the whole shop for each row: 41.9 s on the xero3 book (4,396 payments, 57,745 party_item rows), 44 ms with the index.
 * WHAT THIS PINS (static, offline): the migration holds the one index (entity_id, reverses) WHERE ref_kind = 'reversal', built CONCURRENTLY with no BEGIN/COMMIT,
 *      the RUN copy is the same SQL, and the reader still asks by r.reverses on a reversal row (so the index is the one it uses). Undo the migration → red.
 * CARD      28-platform-and-operations/migrations-and-schema
 */
const fs = require('fs');
const path = require('path');
const M = path.join(__dirname, '..', 'migrations');
const bare = (sql) => sql.replace(/--[^\n]*/g, '');
let fails = 0;
const ok = (name, cond) => { console.log((cond ? '  ok   ' : '  FAIL ') + name); if (!cond) fails++; };

const file = fs.readdirSync(M).find((f) => /^b\d+_party_item_reversal_index\.sql$/.test(f));
ok('the migration file exists', !!file);
const sql = file ? fs.readFileSync(path.join(M, file), 'utf8') : '';
const code = bare(sql).replace(/\s+/g, ' ');
ok('index on party_item (entity_id, reverses) WHERE ref_kind = reversal, IF NOT EXISTS',
  /CREATE INDEX CONCURRENTLY IF NOT EXISTS party_item_reversal_idx ON (public\.)?party_item USING btree \(entity_id, reverses\) WHERE \(ref_kind = 'reversal'\);/.test(code));
ok('no BEGIN/COMMIT (CONCURRENTLY cannot run in a transaction)', !/\b(BEGIN|COMMIT)\b/i.test(code));
ok('a rollback line and a check line in the header', /ROLL BACK:.*DROP INDEX/.test(sql) && /CHECK \(read-only/.test(sql));
const run = fs.readdirSync(M).find((f) => /^RUN-.*b950-party-item-reversal-index\.sql$/.test(f));
ok('the RUN copy exists and carries the same SQL', !!run && bare(fs.readFileSync(path.join(M, run), 'utf8')).trim() === bare(sql).trim());
const reader = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-cash-docs.js'), 'utf8');
ok('the reader still asks by r.reverses on a reversal row', /r\.ref_kind = 'reversal' AND \(r\.reverses = p\.ref OR r\.ref = p\.ref\)/.test(reader));
console.log(fails ? '\n' + fails + ' FAILED' : '\nall green');
process.exitCode = fails ? 1 : 0;
