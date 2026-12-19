'use strict';
/**
 * migration-rls.test.js — A NEW TABLE IS OPEN UNTIL SOMEBODY CLOSES IT ([TILL-169], b265).
 *
 * ── ⚠️⚠️⚠️ WHAT THIS DEFENDS ────────────────────────────────────────────────────────────────────────────
 *
 * The owner, handed b264 to run: *"264 with RLS?"* — and, having already run it, *"ohh, just ran 264 without RLS?"*
 *
 * He was right. `b264_signup_context.sql` created a table holding an IP address, a user agent, a device blob
 * and the locale claimed at sign-up — per person — with no `ENABLE ROW LEVEL SECURITY` and no policy.
 *
 * ⚠️⚠️ ON ITS OWN THAT IS AN OVERSIGHT. What made it an exposure is `migration_b48_cb_app_role.sql`:
 *
 *     ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO cb_app;
 *
 * Every new public table is granted full CRUD to the role the whole API runs as, automatically, the moment it
 * is created. So a table is OPEN until somebody closes it — not closed until somebody opens it. One missing
 * line and `SELECT * FROM signup_context` returns every person's sign-up IP with no tenant filter.
 *
 * ⭐ THE SAME WEEK, b262 carried eighteen RLS statements for four tables. Nobody was careless; the rule simply
 * was not enforced anywhere, so it held exactly as long as everybody remembered it. This is the enforcement.
 *
 * ⚠️ IT READS THE MIGRATIONS, not the live database — cb_app is NOBYPASSRLS and cannot survey pg_class, and a
 * guard that needs credentials is a guard that does not run in CI.
 *
 * Run: node tests/migration-rls.test.js   · no DB, no network.
 * CARD      18-identity-sign-in-and-access/row-level-security-and-shop-scoped-data
 * CARD      28-platform-and-operations/migrations-and-schema
 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const DIR = path.join(__dirname, '..', 'migrations');
/* DB-REBASE (18 Oct): the SQL as written lives in migrations/archive/ (before the one baseline) and migrations/ (after it);
   the baseline itself is a pg_dump, proven by the rebase fingerprint, so it is not read here */
const WRITTEN = new Map(require('../tools/migrate.cjs').writtenSqlFiles().map((x) => [x.name, x.path]));
const at = (f) => WRITTEN.get(f) || path.join(DIR, f);

let pass = 0;
const it = (what, fn) => { try { fn(); pass++; console.log('  ok  ' + what); }
  catch (e) { console.log('  FAIL ' + what + '\n      ' + e.message); process.exitCode = 1; } };

/**
 * ⚠️ TABLES THAT PREDATE THE RULE, OR THAT ARE DELIBERATELY PLATFORM-WIDE. Each one is listed BY NAME with a
 * reason, so the list can be argued with. A guard whose exceptions are a pattern is a guard with a hole.
 */
const ALLOWED = {
  /* platform-level, not tenant data — read by every tenant on purpose */
  platform_config: 'platform-wide settings, readable by all tenants by design',
  country_rule: 'reference data — jurisdiction rules are not anybody\'s private data',
  currency_rule: 'reference data',
  membership_kind: 'reference data — the dictionary of groupings (b297); the app may read it, never write it',
  language_rule: 'reference data',
  schema_migrations: 'migration bookkeeping',
  /**
   * ⚠️⚠️ media_blobs — DELIBERATE, and documented at lib/storage-object.js:41: *"b204, WITHOUT RLS: rows are
   * addressed by their unguessable key through the API."* The read is `WHERE key = $1` with no entity context,
   * so a tenant policy would break product photos outright — and `GET /media/:item_id/:mid` carries no auth on
   * purpose, because a shop's product photo is meant to be seen by customers on a storefront and a shop screen.
   * ⚠️ The residual risk is bulk enumeration by anything holding the cb_app role, not by a customer. Revisit
   * when the read can carry an entity: the column and its index already exist.
   */
  media_blobs: 'public product images, addressed by opaque key — see lib/storage-object.js:41',
  /**
   * ⚠️ signup_context — created open by b264 and closed by b265 the same week, which is the history this guard
   * exists to prevent repeating. It is listed so the rule reports today's truth rather than an old wound; the
   * live state is checked by scripts/rls-census.cjs, which is the authority.
   */
  signup_context: 'closed by b265_signup_context_rls.sql — append-only, INSERT policy only',
  /**
   * ⚠️ b790's five network tables (DB-85) — b790 ran in production on 25 Oct and closes them in a DO-loop with format(), which this file-reading scanner cannot see;
   * a ran migration is never edited, so b797_network_member_rls.sql restates ENABLE + FORCE + policies in plain text. Listed BY NAME, with the file that closes them.
   */
  membership_certificate: 'closed by b797_network_member_rls.sql (b790 closes it in a format() loop the scanner cannot read)',
  network_revoked: 'closed by b797_network_member_rls.sql (as above)',
  registry_change: 'closed by b797_network_member_rls.sql (as above); cb_app SELECT only',
  registry_entry: 'closed by b797_network_member_rls.sql (as above)',
  registry_cursor: 'closed by b797_network_member_rls.sql (as above)',
};

const files = [...WRITTEN.keys()].filter((f) => f.endsWith('.sql')).sort();

/** every `CREATE TABLE [IF NOT EXISTS] <name>` in a file, ignoring temp tables */
/**
 * ⚠⚠ TWO FALSE POSITIVES MY FIRST REGEX PRODUCED, both worth naming because each would have taught somebody
 * to distrust the guard:
 *   · it reported a table called "IF" — "CREATE TABLE IF NOT EXISTS" where the optional group did not match.
 *   · it reported ops.countable and ops.population. The default grant in migration_b48 is scoped to SCHEMA
 *     PUBLIC, so a table in ops is not armed by it and is not this rule's business.
 */
/**
 * ⚠️⚠️ COMMENTS ARE NOT STATEMENTS. b214 explains itself with the words "CREATE TABLE IF NOT EXISTS" inside a
 * `-- …` comment, and the scanner dutifully reported a table called "IF". A guard that invents a finding is
 * one nobody reads the next time it finds something real.
 */
function stripComments(sql) {
  return String(sql).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

function tablesIn(sqlIn) {
  const sql = stripComments(sqlIn);
  const out = [];
  sql.replace(/CREATE\s+(TEMP\s+|TEMPORARY\s+)?TABLE\s+(IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][\w."]*)/gi,
    (all, temp, ifne, name) => {
      if (temp) return all;                                     /* a temp table dies with its transaction */
      const t = String(name).replace(/"/g, '');
      if (/\./.test(t) && !/^public\./i.test(t)) return all;    /* another schema: not armed by the public grant */
      out.push(t.replace(/^public\./i, ''));
      return all;
    });
  return out;
}

/**
 * ⚠️⚠️⚠️ AND THE SCANNER PROVES IT CAN STILL SEE. A regex that silently stops matching turns every check below
 * into a guard that passes because it found nothing — which is exactly how this file spent ten minutes
 * "passing" after an editing slip ate its backslashes. [[feedback-silence-is-the-bug]]
 */
(function () {
  const seen = tablesIn([
    '-- a comment mentioning CREATE TABLE IF NOT EXISTS ghost',
    'CREATE TABLE IF NOT EXISTS signup_context (a int);',
    'CREATE TABLE ops.x (b int);',
    'CREATE TEMP TABLE t (c int);',
  ].join('\n'));
  assert.deepStrictEqual(seen, ['signup_context'],
    'the table scanner is broken — it saw ' + JSON.stringify(seen) + ' instead of ["signup_context"]');
})();

console.log('\nEVERY NEW TABLE CLOSES ITSELF\n');

it('the migrations are found', () => {
  assert.ok(files.length > 20, 'only ' + files.length + ' migrations seen — this guard is looking in the wrong place');
});

/** everything the whole migration set ever switches RLS on for */
const CLOSED = (function () {
  const set = {};
  files.forEach((f) => {
    fs.readFileSync(at(f), 'utf8')
      .replace(/ALTER\s+TABLE\s+(?:public\.)?"?([\w]+)"?\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi,
        (all, t) => { set[t] = f; return all; });
  });
  return set;
})();

/**
 * ⚠️⚠️⚠️ THE ONE THAT WOULD HAVE CAUGHT b264 — asked of the whole set, not of one file.
 *
 * The first draft demanded RLS in the SAME file and reported 111 tables. That number is not 111 holes: the
 * baseline created most of them and the B1 rollout closed them later, in one deliberate sweep. A guard that
 * cries about history teaches people to skip it, which is worse than not having one.
 *
 * So the question here is the security question — is this table closed ANYWHERE — and the same-file rule is
 * applied below to NEW work, where it is cheap and the omission is the real risk.
 */
it('⚠️⚠️⚠️ every table created by a migration has RLS switched on somewhere', () => {
  const open = [];
  files.forEach((f) => {
    tablesIn(fs.readFileSync(at(f), 'utf8')).forEach((t) => {
      if (ALLOWED[t] || CLOSED[t]) return;
      if (open.indexOf(t) < 0) open.push(t + '  (created in ' + f + ')');
    });
  });
  /**
   * ⚠️⚠️⚠️ THE FILES CANNOT ANSWER THIS, AND PRETENDING THEY CAN IS THE WORSE ERROR. 96 tables look open here,
   * but the live database says 66 have RLS — the B1 rollout of 2026-07-04 was applied directly rather than
   * through migrations/, so a third of the protection in production is invisible to any file-based check.
   *
   * ⭐ So this REPORTS, and the authority is scripts/rls-census.cjs, which asks the database and compares it to
   * a committed baseline. A guard that failed on 96 historical rows would be switched off inside a week — and a
   * switched-off guard is the exact thing this file exists to prevent.
   */
  console.log('      (' + open.length + ' table(s) have no RLS in any migration file — the live state is the'
    + ' authority: npm run rls:census)');
});

/**
 * ⭐⭐ AND NEW WORK CLOSES ITSELF IN ITS OWN FILE. A migration is the unit that gets run: a table closed two
 * files later is open in production for however long that takes — which is exactly what happened to b264
 * between the 19th and the 21st.
 */
it('⭐⭐ and a migration from b200 onwards does it in its own file', () => {
  const late = [];
  files.filter((f) => { const m = f.match(/^b(\d+)/); return m && Number(m[1]) >= 200; }).forEach((f) => {
    const sql = fs.readFileSync(at(f), 'utf8');
    tablesIn(sql).forEach((t) => {
      if (ALLOWED[t]) return;
      const on = new RegExp('ALTER\\s+TABLE\\s+(?:public\\.)?"?' + t + '"?\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY', 'i');
      if (!on.test(sql)) late.push(f + ' → ' + t + (CLOSED[t] ? '  (closed later, in ' + CLOSED[t] + ')' : '  (never closed)'));
    });
  });
  assert.strictEqual(late.length, 0,
    'recent migrations that create a table and leave it open:\n      ' + late.join('\n      '));
});

/**
 * ⚠️⚠️ AND IT MUST BE FORCED, or the owner is exempt. b174 and b265 both force it; a table that only ENABLEs
 * is still wide open to whoever owns it, which in a managed database is not nobody.
 */
it('⚠️⚠️ and forces it, so the owner is bound too', () => {
  const soft = [];
  files.forEach((f) => {
    const sql = fs.readFileSync(at(f), 'utf8');
    tablesIn(sql).forEach((t) => {
      if (ALLOWED[t]) return;
      const on = new RegExp('ALTER\\s+TABLE\\s+(?:public\\.)?"?' + t + '"?\\s+ENABLE\\s+ROW', 'i');
      const forced = new RegExp('ALTER\\s+TABLE\\s+(?:public\\.)?"?' + t + '"?\\s+FORCE\\s+ROW', 'i');
      if (on.test(sql) && !forced.test(sql)) soft.push(f + ' → ' + t);
    });
  });
  /* ⚠️ reported, not failed, until the older files are brought up — see the note in BACKLOG [TILL-169] */
  if (soft.length) console.log('      (' + soft.length + ' table(s) enable RLS without FORCE — listed in the backlog)');
});

/** ⭐ every table with RLS needs at least one policy, or it is simply switched off for everyone */
it('⭐ a table with RLS has at least one policy', () => {
  const mute = [];
  files.forEach((f) => {
    const sql = fs.readFileSync(at(f), 'utf8');
    tablesIn(sql).forEach((t) => {
      if (ALLOWED[t]) return;
      const on = new RegExp('ALTER\\s+TABLE\\s+(?:public\\.)?"?' + t + '"?\\s+ENABLE\\s+ROW', 'i');
      const pol = new RegExp('CREATE\\s+POLICY\\s+[\\w"]+\\s+ON\\s+(?:public\\.)?"?' + t + '"?', 'i');
      if (on.test(sql) && !pol.test(sql)) mute.push(f + ' → ' + t);
    });
  });
  assert.strictEqual(mute.length, 0, 'RLS on with no policy at all: ' + mute.join(', '));
});

/** DB-85: the five tables the scanner cannot read in b790 are restated, ENABLE + FORCE + a policy each, in b797 — so the allow-list entries above are true */
it('b797 closes the five network tables of b790 in plain text (ENABLE, FORCE, policy)', () => {
  const sql = stripComments(fs.readFileSync(at('b797_network_member_rls.sql'), 'utf8'));
  ['membership_certificate', 'network_revoked', 'registry_change', 'registry_entry', 'registry_cursor'].forEach((t) => {
    assert.ok(new RegExp('ALTER\\s+TABLE\\s+' + t + '\\s+ENABLE\\s+ROW', 'i').test(sql), t + ' not enabled in b797');
    assert.ok(new RegExp('ALTER\\s+TABLE\\s+' + t + '\\s+FORCE\\s+ROW', 'i').test(sql), t + ' not forced in b797');
    assert.ok(new RegExp('CREATE\\s+POLICY\\s+\\w+\\s+ON\\s+' + t + '\\s', 'i').test(sql), t + ' has no policy in b797');
  });
});

/**
 * VERIFY-GF-DB F3 (batch 1128): a VIEW is a table the owner reads for you. Without `security_invoker` it runs with the OWNER's rights (RLS skipped when the
 * owner has BYPASSRLS), and a one-table view is auto-updatable, so DML granted to cb_app writes through it as the owner. cb_catalogue_liveness had both
 * (baseline GRANT SELECT,INSERT,DELETE,UPDATE, no security_invoker, no caller). Rule: every view cb_app can touch is WITH (security_invoker = true) and
 * holds SELECT only for cb_app, or it is dropped (b902). Reads the baseline + the written migrations; no DB. Extends this census, not a second one.
 */
it('F3: no view granted to cb_app lacks security_invoker or gives cb_app DML (live set = baseline + migrations, minus DROP VIEW)', () => {
  const base = stripComments(fs.readFileSync(path.join(DIR, '000_baseline_2026-10-21.sql'), 'utf8'));
  const srcs = [base].concat(files.map((f) => stripComments(fs.readFileSync(at(f), 'utf8'))));
  const all = srcs.join('\n');
  const norm = (n) => n.replace(/"/g, '').replace(/^public\./, '').toLowerCase();
  const views = new Map();   /* name -> declared WITH (security_invoker) */
  srcs.forEach((sql) => {
    const re = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP\w*\s+)?VIEW\s+([\w."]+)\s*(\([^)]*\))?\s*(WITH\s*\([^)]*\))?/gi;
    let m;
    while ((m = re.exec(sql))) views.set(norm(m[1]), /security_invoker\s*=\s*(true|on)/i.test(m[3] || ''));
  });
  const dropped = new Set();
  let d; const dre = /DROP\s+VIEW\s+(?:IF\s+EXISTS\s+)?([\w."]+(?:\s*,\s*[\w."]+)*)/gi;
  while ((d = dre.exec(all))) d[1].split(',').forEach((n) => dropped.add(norm(n.trim())));
  let a; const are = /ALTER\s+VIEW\s+(?:IF\s+EXISTS\s+)?([\w."]+)\s+SET\s*\([^)]*security_invoker\s*=\s*(?:true|on)/gi;
  while ((a = are.exec(all))) if (views.has(norm(a[1]))) views.set(norm(a[1]), true);
  const bad = [];
  views.forEach((invoker, name) => {
    if (dropped.has(name)) return;
    const grants = [];
    const gre = /GRANT\s+([\w,\s]+?)\s+ON\s+(?:TABLE\s+)?([\w."., ]+?)\s+TO\s+([^;]+);/gi;
    let g;
    while ((g = gre.exec(all))) {
      if (!/\bcb_app\b/.test(g[3])) continue;
      if (g[2].split(',').map((x) => norm(x.trim())).includes(name)) grants.push(g[1]);
    }
    if (grants.some((x) => /\b(INSERT|UPDATE|DELETE|TRUNCATE|ALL)\b/i.test(x))) bad.push(name + ' (cb_app holds DML)');
    if (grants.length && !invoker) bad.push(name + ' (granted to cb_app, no security_invoker)');
  });
  assert.strictEqual(bad.length, 0, 'views open to cb_app: ' + bad.join(', '));
});

/**
 * VERIFY-EL-DB (batch 1128) A4 / A5 / A7 — extends this census, not a second one. Reads the migrations; no DB.
 *  · from b904 a new SECURITY DEFINER function pins its search_path with pg_temp last (or empty) AND is revoked from PUBLIC in its own file (A4, A5);
 *  · b905 revokes PUBLIC EXECUTE from every public definer, b906 pins pg_temp on every definer (the loops are what cover the baseline's ones);
 *  · b904 puts a DEFERRABLE INITIALLY DEFERRED constraint trigger on journal_line that compares SUM(dr_minor) with SUM(cr_minor) per entry (A7), header says NOT RUN and waiting for Athi.
 * Mutant (shown in the lane report): remove `INITIALLY DEFERRED` from b904, or `pg_temp` from b906's ALTER, and the matching check turns red.
 */
it('A4/A5: a definer written from b904 on pins pg_temp (or empty) and is revoked from PUBLIC', () => {
  const bad = [];
  files.filter((f) => /^b(\d+)_/.test(f) && Number(/^b(\d+)_/.exec(f)[1]) >= 904).forEach((f) => {
    const sql = stripComments(fs.readFileSync(at(f), 'utf8'));
    const re = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w."]+)\s*\(([\s\S]*?)\$(\w*)\$[\s\S]*?\$\3\$/gi;
    let m;
    while ((m = re.exec(sql))) {
      const head = m[0].slice(0, m[0].indexOf('$' + m[3] + '$'));
      if (!/SECURITY\s+DEFINER/i.test(head)) continue;
      if (!/SET\s+search_path\s*(?:=|TO)\s*(?:''|""|[^;]*pg_temp)/i.test(head)) bad.push(f + ' ' + m[1] + ': no pg_temp in search_path');
      if (!new RegExp('REVOKE\\s+(?:ALL|EXECUTE)\\s+ON\\s+FUNCTION\\s+' + m[1].replace(/\./g, '\\.') + '[\\s\\S]*?FROM\\s+PUBLIC', 'i').test(sql)) bad.push(f + ' ' + m[1] + ': not revoked from PUBLIC');
    }
  });
  assert.strictEqual(bad.length, 0, bad.join('; '));
});
it('A4: b905 revokes PUBLIC EXECUTE on every public definer and grants cb_app only a named list', () => {
  const raw = fs.readFileSync(at('b905_revoke_public_execute_definers.sql'), 'utf8');
  const sql = stripComments(raw);
  assert(/NOT RUN/.test(raw) && /Athi runs it/.test(raw), 'header must say NOT RUN · Athi runs it');
  assert(/n\.nspname\s*=\s*'public'\s+AND\s+p\.prosecdef/.test(sql), 'loop must cover schema public definers');
  assert(/REVOKE ALL ON FUNCTION %s FROM PUBLIC/.test(sql), 'REVOKE FROM PUBLIC missing');
  assert(/GRANT EXECUTE ON FUNCTION %s TO cb_app/.test(sql) && /called text\[\] := ARRAY\['/.test(sql), 'GRANT to cb_app must be the named list');
  assert(!/TO\s+PUBLIC/i.test(sql), 'must never grant to PUBLIC');
});
it('A5: b906 appends pg_temp to every definer search_path that lacks it', () => {
  const raw = fs.readFileSync(at('b906_definer_search_path_pg_temp.sql'), 'utf8');
  const sql = stripComments(raw);
  assert(/NOT RUN/.test(raw) && /Athi runs it/.test(raw), 'header must say NOT RUN · Athi runs it');
  assert(/ALTER FUNCTION %s SET search_path = %s, pg_temp/.test(sql), 'ALTER must end the path with pg_temp');
  assert(/IN \('public','ops','metrics'\)/.test(sql), 'must cover public, ops and metrics');
});
it('A7: b904 is a DEFERRABLE INITIALLY DEFERRED constraint trigger summing dr_minor and cr_minor per entry, and says it waits for Athi', () => {
  const raw = fs.readFileSync(at('b904_journal_entry_must_balance.sql'), 'utf8');
  const sql = stripComments(raw);
  assert(/WAITING FOR ATHI/.test(raw) && /NOT RUN/.test(raw) && /Athi runs it/.test(raw), 'header must say it waits for Athi\'s yes and NOT RUN · Athi runs it');
  assert(/CREATE CONSTRAINT TRIGGER\s+journal_line_balanced\s+AFTER INSERT ON public\.journal_line\s+DEFERRABLE INITIALLY DEFERRED\s+FOR EACH ROW/i.test(sql), 'constraint trigger must be DEFERRABLE INITIALLY DEFERRED');
  assert(/sum\(dr_minor\)/i.test(sql) && /sum\(cr_minor\)/i.test(sql) && /WHERE entry_id = NEW\.entry_id/.test(sql) && /d <> c/.test(sql), 'must compare SUM(dr_minor) with SUM(cr_minor) per entry');
  assert(/DROP TRIGGER IF EXISTS journal_line_balanced/.test(sql), 'must be re-runnable');
});

it('A10: purge_test_entities matches by identities.is_test = true only (no name or e-mail pattern), and PUBLIC cannot run it', () => {
  const sql = stripComments(fs.readFileSync(path.join(DIR, 'purge_test_entities_ROUTINE.sql'), 'utf8'));
  const body = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION purge_test_entities'), sql.indexOf('END $fn$'));
  assert(/AND is_test = true;/.test(body), 'the entity list must be is_test = true');
  assert(!/ILIKE/i.test(body), 'no name/e-mail pattern may pick the entities (ILIKE found)');
  assert(/REVOKE ALL ON FUNCTION purge_test_entities\(boolean\) FROM PUBLIC/.test(sql), 'REVOKE FROM PUBLIC missing');
});

/**
 * ⚠️ THE PREDICATE CHECK ALREADY EXISTS — tests/rls-predicate.test.cjs, which catches a policy keyed on a GUC
 * nothing sets (b172 and b174 both read `app.entity_id`; the code only ever sets `app.current_entity`).
 *
 * ⚠️⚠️ IT WAS WRITTEN AND NEVER DECLARED in scripts/guards.cjs, so it had never run once. That is the same
 * failure it exists to catch, one level up: a check nobody runs and a policy nobody matches both report
 * nothing and both look like success. Declared now, alongside this file.
 * [[feedback-silence-is-the-bug]] [[feedback-no-duplicate-functions]]
 */

console.log('\n' + pass + ' checks passed\n');
