#!/usr/bin/env node
/**
 * records-keeping.test.cjs — CO3 (2026-10-13): THE RECORD-KEEPING CLAIMS, PROVED FROM THE CODE. Offline: reads files, stubs the db.
 * Owner: "well documented in Standards and demonstrable" — each Standards row for these laws names this file as its evidence.
 *
 *   A · Companies (Accounts) Rules r.3(1) proviso / CGST r.56(8): the books' edit trail CANNOT BE DISABLED.
 *       Five tables refuse UPDATE/DELETE by trigger AND by grant; no runtime code can stand a trigger aside; no setting turns the log off;
 *       the masters' writers log every change. (The live twin of A is b305's PROOFS P3/P4 — run on the database.)
 *   B · Retention floors (IN 8 FY / 72 months GST · AU 5–7 y · AE 5–7 y): ONE floor, lib/policy.js RECORDS_FLOOR_YEARS, at least as long
 *       as every registered pack asks; the mint applies it under every copy; the sweep never lists a copy younger than it.
 * CARD      21-compliance-attestation-and-trade/our-obligations-per-country-records-keeping
 */
'use strict';
const CF = require('../tools/chits-files.cjs'); /* the ONE list of chits files (tools/chits-files.cjs) */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '   ' + extra : '')); }
}

/* offline: lib/policy.js and lib/retention.js require ../db (and pg) — a stub stands in; the sweep's SQL is read from it in B5 */
const seen = [];
const dbPath = path.join(ROOT, 'db', 'index.js');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {
  query: async (sql, params) => { seen.push({ sql, params }); return { rows: /count\(\*\)/.test(sql) ? [{ n: 10 }] : [] }; },
  withEntity: async () => { throw new Error('not here'); } } };

/* ── A · the edit trail ─────────────────────────────────────────────────────────────────────────────────────────────── */
const BOOKS = ['journal_entry', 'journal_line', 'party_item', 'books_payment', 'books_change_log'];
const b273 = read('migrations/archive/b273_books_journal.sql');
const b295 = read('migrations/archive/b295_books_payment_advice_update.sql');
for (const t of BOOKS) {
  const fn = t === 'books_payment' ? 'books_payment_guard' : 'books_insert_only';
  const src = t === 'books_payment' ? b295 : b273;
  check('A1 ' + t + ': BEFORE UPDATE OR DELETE trigger → ' + fn,
    new RegExp('CREATE TRIGGER \\w+ BEFORE UPDATE OR DELETE ON ' + t + ' FOR EACH ROW EXECUTE FUNCTION ' + fn + '\\(\\)').test(src));
}
check('A2 cb_app has UPDATE and DELETE revoked on all five', /REVOKE UPDATE, DELETE ON journal_entry, journal_line, party_item, books_payment, books_change_log FROM cb_app/.test(b273));
check('A2 books_payment: the only UPDATE grant is the two advice columns (no money column)',
  /GRANT UPDATE \(advice_chit_id, advice_shared_at\) ON books_payment TO cb_app/.test(b295) && !/GRANT UPDATE ON books_payment/.test(b295));
const guard = (b295.match(/FUNCTION books_payment_guard\(\)[\s\S]*?\$t\$;/) || [''])[0];
check('A2 books_payment_guard lets through only an UPDATE of the advice columns, and raises on everything else (DELETE too)',
  /IF TG_OP = 'UPDATE'\s+AND \(to_jsonb\(NEW\) - 'advice_chit_id' - 'advice_shared_at'\) = \(to_jsonb\(OLD\)/.test(guard) && /END IF;\s+RAISE EXCEPTION/.test(guard));

/* no later migration takes a books trigger away. Judged BY NAME: "ON public.journal_entry" is the same table as "ON journal_entry". The five *_insert_only triggers are put back whole (BEFORE UPDATE OR
 * DELETE, FOR EACH ROW, their own function, no WHEN) after the last drop and wherever they are made; their two functions are not rewritten; any other books trigger dropped is made again under its name.
 * A DROP whose name or table is not written out (format(), string joining) cannot be judged, so only a file listed here may (b925 remakes its own books_touch_ins and books_touch_upd; neither guards a row).
 * NOT LOOKED FOR: DROP ... CASCADE, DROP TABLE, RENAME, session_replication_role, a function body built by format(). */
const ONLY = BOOKS.map((t) => t + '_insert_only');
const BUILT_DROPS = { 'b925_client_health_rollup.sql': 1 };
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, '');
const fnOf = (t) => (t === 'books_payment' ? 'books_payment_guard' : 'books_insert_only');
const DROP = /DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?(\w+)\s+ON\s+(?:ONLY\s+)?(?:public\.)?(\w+)(?![\w.%'"|])/gi;
const whole = (t) => new RegExp('CREATE\\s+(?:OR\\s+REPLACE\\s+)?TRIGGER\\s+' + t + '_insert_only\\s+BEFORE\\s+(?:UPDATE\\s+OR\\s+DELETE|DELETE\\s+OR\\s+UPDATE)\\s+ON\\s+(?:public\\.)?' + t + '\\s+FOR\\s+EACH\\s+ROW\\s+EXECUTE\\s+(?:FUNCTION|PROCEDURE)\\s+(?:public\\.)?' + fnOf(t) + '\\s*\\(\\s*\\)', 'gi');
function takenAway(file, sql) {
  const found = [], s = noComments(sql);
  for (const t of BOOKS) if (new RegExp('DISABLE TRIGGER[^;]*|ALTER TABLE ' + t + '\\s+DISABLE', 'i').test(s) && s.includes(t)) found.push(file + ' disables on ' + t);
  const plain = [...s.matchAll(DROP)];
  if ((s.match(/DROP\s+TRIGGER/gi) || []).length > plain.length && !BUILT_DROPS[file]) found.push(file + ' drops a trigger whose name or table is built at run time');
  if (/(?:CREATE\s+(?:OR\s+REPLACE\s+)?|ALTER\s+)FUNCTION\s+(?:public\.)?(?:books_insert_only|books_payment_guard)\b/i.test(s)) found.push(file + ' rewrites the function that refuses a change');
  for (const m of plain) {
    const name = m[1].toLowerCase(), table = m[2].toLowerCase();
    if (!BOOKS.includes(table) || ONLY.includes(name)) continue;
    if (!new RegExp('CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER\\s+' + name + '\\b[^;]*?\\sON\\s+(?:public\\.)?' + table + '\\b', 'i').test(s.slice(m.index))) found.push(file + ' drops ' + name + ' on ' + table);
  }
  for (const t of BOOKS) {
    const drops = plain.filter((m) => m[1].toLowerCase() === t + '_insert_only' && m[2].toLowerCase() === t);
    if (drops.length && !whole(t).test(s.slice(drops[drops.length - 1].index))) found.push(file + ' drops ' + t + '_insert_only and does not put it back whole');
    const made = (s.match(new RegExp('CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER\\s+' + t + '_insert_only\\b', 'gi')) || []).length;
    if (made !== (s.match(whole(t)) || []).length) found.push(file + ' makes ' + t + '_insert_only in a weaker shape');
  }
  return found;
}
const migs = fs.readdirSync(path.join(ROOT, 'migrations')).filter((f) => /^b(\d+)/.test(f) && +/^b(\d+)/.exec(f)[1] > 273);
const dropped = [];
for (const f of migs) dropped.push(...takenAway(f, read('migrations/' + f)));
check('A3 no later migration disables or drops a books trigger', dropped.length === 0, dropped.join(' · '));

/* the A3 rule itself, on made-up texts: "pass" must find nothing, "fail" must find something */
const DROPPED = 'DROP TRIGGER IF EXISTS journal_entry_insert_only ON journal_entry;';
const PUT = 'CREATE TRIGGER journal_entry_insert_only BEFORE UPDATE OR DELETE ON journal_entry FOR EACH ROW EXECUTE FUNCTION books_insert_only();';
const A3 = [
  ['pass', 'b971 as written', read('migrations/b971_bank_line_claim.sql')],
  ['pass', 'b904 as written', read('migrations/b904_journal_entry_must_balance.sql')],
  ['pass', 'a drop in a comment', '-- ' + DROPPED + '\n/* ' + DROPPED + ' */'],
  ['pass', 'dropped and put back whole, the other spelling', DROPPED + '\nCREATE TRIGGER journal_entry_insert_only BEFORE DELETE OR UPDATE ON public.journal_entry FOR EACH ROW EXECUTE FUNCTION public.books_insert_only();'],
  ['fail', 'the insert-only trigger dropped', DROPPED],
  ['fail', 'the same with public.', 'DROP TRIGGER IF EXISTS journal_entry_insert_only ON public.journal_entry;'],
  ['fail', 'dropped, only another trigger made', DROPPED + '\nCREATE TRIGGER other_guard BEFORE UPDATE OR DELETE ON journal_entry FOR EACH ROW EXECUTE FUNCTION books_insert_only();'],
  ['fail', 'made again AFTER INSERT', DROPPED + '\nCREATE TRIGGER journal_entry_insert_only AFTER INSERT ON journal_entry FOR EACH ROW EXECUTE FUNCTION books_insert_only();'],
  ['fail', 'made again only in a comment', DROPPED + '\n-- ' + PUT],
  ['fail', 'made again with a function that does nothing', DROPPED + '\n' + PUT.replace('books_insert_only()', 'do_nothing()')],
  ['fail', 'made again WHEN (false)', DROPPED + '\n' + PUT.replace('FOR EACH ROW', 'FOR EACH ROW WHEN (false)')],
  ['fail', 'replaced without a drop', 'CREATE OR REPLACE TRIGGER journal_entry_insert_only AFTER INSERT ON journal_entry FOR EACH ROW EXECUTE FUNCTION books_insert_only();'],
  ['fail', 'the refusing function rewritten', 'CREATE OR REPLACE FUNCTION books_insert_only() RETURNS trigger LANGUAGE plpgsql AS $t$ BEGIN RETURN NEW; END $t$;'],
  ['fail', 'dropped, put back, dropped again', DROPPED + '\n' + PUT + '\n' + DROPPED],
  ['fail', 'another books trigger dropped and not made again', 'DROP TRIGGER IF EXISTS books_bank_line_release ON journal_entry;'],
  ['fail', 'a drop built by format()', "EXECUTE format('DROP TRIGGER IF EXISTS x ON public.%I', t);"],
];
for (const [want, what, sql] of A3) {
  const said = takenAway('made-up.sql', sql);
  check('A3 ' + want + ': ' + what, want === 'pass' ? said.length === 0 : said.length > 0, said.join(' · '));
}
check('A3 pass: b925 as written, listed by its name', takenAway('b925_client_health_rollup.sql', read('migrations/b925_client_health_rollup.sql')).length === 0);
check('A3 fail: the same text under another file name', takenAway('b999_other.sql', read('migrations/b925_client_health_rollup.sql')).length > 0);

/* no runtime code can stand the triggers aside (only an owner/superuser could; cb_app owns none — b305 P4) */
const RUNTIME = ['lib', 'routes', 'db', 'middleware', 'scripts', 'tools', 'server.js'];
/* the ONE known use, allowed with its reason: a dev loader that refuses any dotted (remote) host and any sealed NODE_ENV */
const ALLOWED = { 'tools/sim-load.cjs': 'LOCAL ONLY: refuses a non-localhost --db and a sealed NODE_ENV; wipes a simulated shop', 'tools/sim-load-wipe.cjs': 'the wipe step of tools/sim-load.cjs (split out of it; only ever called from there, behind its LOCAL ONLY rule)' };
const hits = [];
for (const r of RUNTIME) (function walk(rel) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return;
  if (fs.statSync(abs).isDirectory()) { for (const f of fs.readdirSync(abs)) if (f !== 'node_modules') walk(path.join(rel, f)); return; }
  if (!/\.(c?js|mjs)$/.test(rel)) return;
  const s = fs.readFileSync(abs, 'utf8');
  if (/DISABLE\s+TRIGGER|session_replication_role|DROP\s+TRIGGER|ALTER\s+TABLE\s+(journal_entry|journal_line|party_item|books_payment|books_change_log)\s+DISABLE/i.test(s)) hits.push(rel.split(path.sep).join('/'));
})(r);
const bad = hits.filter((h) => !ALLOWED[h]);
check('A4 no runtime code disables, drops or alters a books trigger', bad.length === 0, bad.join(' · '));
check('A4 the allowed exception is still local-only', /LOCAL ONLY — THIS MUST NEVER TOUCH PRODUCTION/.test(read('tools/sim-load.cjs')));

/* no setting can switch the log off: no policy flag, no books_setting column names it */
const policy = require(path.join(ROOT, 'lib/policy.js'));
const TRAIL = /audit|change_?log|edit_?log|trail/i;
check('A5 no policy flag can switch the edit log off', !Object.keys(policy.FLAGS).some((k) => TRAIL.test(k)) &&
  !Object.values(policy.FLAGS).some((f) => Array.isArray(f.keys) && f.keys.some((k) => TRAIL.test(k))));
const settingCols = (read('migrations/archive/b272_books_ledger.sql').match(/CREATE TABLE IF NOT EXISTS books_setting \(([\s\S]*?)\n\);/) || ['', ''])[1];
check('A5 books_setting has no column that switches the edit log off', settingCols.length > 0 && !TRAIL.test(settingCols), settingCols.slice(0, 80));

/* the masters' writers log every change (who · when · field · old → new) through the one writer, books-store logChange */
const WRITERS = { 'lib/books.js': ['ledger_account', 'fiscal_period', 'books_setting'], 'routes/books.js': ['books_setting'],
  'lib/finance-terms.js': [], 'lib/party-fields.js': [] };
for (const [f, tables] of Object.entries(WRITERS)) {
  const s = read(f);
  check('A6 ' + f + ' writes the change log', /logChange\(|INSERT INTO books_change_log/.test(s));
  for (const t of tables) check('A6 ' + f + ' logs ' + t, new RegExp("table_name: '" + t + "'").test(s));
}
check('A6 the change log has ONE writer', /async function logChange\(db, e, change\)[\s\S]*INSERT INTO books_change_log/.test(read('lib/books-store.js')));

/* ── B · the retention floor ───────────────────────────────────────────────────────────────────────────────────────── */
check('B1 RECORDS_FLOOR_YEARS is 9 (IN s.128(5): 8 financial years after the year, counted from the mint)', policy.RECORDS_FLOOR_YEARS === 9);
check('B1 RECORDS_FLOOR_DAYS is never a day short of 9 calendar years', policy.RECORDS_FLOOR_DAYS >= Math.ceil(9 * 365.25));
check('B1 the shop-settable floor cannot hold it (it sits UNDER the flag, not in it)', !('records_floor_days' in policy.FLAGS));

const reg = require(path.join(ROOT, 'lib/regulation.js'));
const packs = reg.list();
const over = packs.filter((p) => typeof p.retentionYears === 'number' && p.retentionYears > policy.RECORDS_FLOOR_YEARS);
check('B2 the floor is at least every registered pack\'s retentionYears (' + packs.map((p) => p.id + ':' + (p.retentionYears == null ? '—' : p.retentionYears)).join(' ') + ')', over.length === 0, over.map((p) => p.id).join(' '));
/* ACC-364 (locked 2026-11-20): the figure lives in the PACK (IN 8 financial years, Companies Act 2013 s.128(5); AU 5; AE 5); books-pack.js types no number */
const yearsOf = (id) => (packs.find((p) => p.id === id) || {}).retentionYears;
check('B2b the IN pack states 8 years, AU 5, AE 5 (hand: s.128(5) eight financial years)', yearsOf('IN') === 8 && yearsOf('AU') === 5 && yearsOf('AE') === 5, [yearsOf('IN'), yearsOf('AU'), yearsOf('AE')].join('/'));
check('B2b books-pack.js reads pack.retentionYears and types no retention number', /pack.retentionYears/.test(read('lib/books-pack.js')) && !/retentionYearss*[:=]s*d/.test(read('lib/books-pack.js')));

const chits = CF.read(ROOT);
check('B3 the mint puts the records floor under every copy (retainDaysFor → retention.copyRetention)', /return copyRetention\(floor, _reqDays, /.test(chits) &&
  /const days = Math\.max\(RECORDS_FLOOR_DAYS, floor, requested \|\| 0\)/.test(read('lib/retention.js')));
const retainDays = (shopFloor, requested) => Math.max(policy.RECORDS_FLOOR_DAYS, shopFloor, requested || 0);
check('B3 a shop floor of 0 and a sender asking 1 day still keep 9 years', retainDays(0, 1) === policy.RECORDS_FLOOR_DAYS);
check('B3 a longer ask is honoured', retainDays(90, 5000) === 5000);

const b305 = read('migrations/archive/b305_records_floor.sql');
check('B4 b305 sets the schema default to the same 9 years', /SET DEFAULT \(now\(\) \+ interval '9 years'\)/.test(b305));
check('B4 b305 only lengthens (every UPDATE is guarded by "< created_at + 9 years")', (b305.match(/UPDATE chit_status/g) || []).length === 2 &&
  (b305.match(/< created_at \+ interval '9 years'/g) || []).length >= 4 && !/DELETE FROM/i.test(b305));

/* the sweep: stub the db and read the SQL it would run */
(async () => {
  const retention = require(path.join(ROOT, 'lib/retention.js'));
  const out = await retention.planRetirement();
  const due = seen.find((q) => /retire_at <= now\(\)/.test(q.sql));
  check('B5 the sweep stays a dry run', out.mode === 'dry-run');
  check('B5 the sweep never lists a copy younger than the floor', !!due && /created_at <= now\(\) - make_interval\(years => \$1::int\)/.test(due.sql) &&
    Array.isArray(due.params) && due.params[0] === policy.RECORDS_FLOOR_YEARS);
  console.log('\nrecords-keeping: ' + fail + ' failed · ' + (pass + fail) + ' checks');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('  ✗ ' + e.message); process.exit(1); });
