'use strict';
/**
 * query-shape.test.js — the SHAPE of a query is not a performance detail, it is a rule.
 *
 * The owner, 2026-08-08: *"this can be improved if we provide the right size server and index etc — I am not worried
 * about the speed now, but it has to be checked for every query, like resolution O(1) and are we using the right
 * index."*
 *
 * That distinction is the whole point of this file. A bigger server fixes CONSTANT cost. It cannot fix SHAPE:
 *
 *     await inside a loop  →  N round trips  →  still N round trips on a faster machine, just each one quicker
 *
 * Every latency problem found in this codebase has been shape, not speed. The availability search ran three
 * sequential queries per store and felt slow with ONE PRODUCT in each — there was no data to be slow about. The
 * import loop called validateItem() per row and fired 2000 identical reads for a rule set that cannot change
 * mid-import. Neither would have been helped by a bigger instance.
 *
 * ── A RATCHET, NOT A BAN ─────────────────────────────────────────────────────────────────────────────────────
 * Some per-item queries are legitimate: fanning a chit out to its recipients is a write per recipient, and RLS
 * genuinely forces one read per entity because each tenant's rows sit behind their own policy. So this does not
 * forbid them. It COUNTS them per file and fails when a count goes UP.
 *
 * That makes the rule cheap to live with and hard to erode: existing debt is recorded, and the next N+1 someone
 * adds has to be argued for by editing this list, in a diff, where it can be seen.
 *
 * Lower a number whenever you remove one. Never raise one without writing why.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const API = path.join(__dirname, '..');

/**
 * Known per-item queries, by file. Each is a deliberate cost someone has looked at.
 *
 * routes/chits.js        the send fan-out and its per-participant reads — a chit genuinely touches each party
 * routes/products.js     the CSV import path — per-row writes; the RULES are already read once (schemaFieldsOf)
 * routes/network-design.js  (budget gone 2026-10-14, T2-SPLIT) its three were the build's per-node writes — one write set per
 *                        node inside the one transaction, now the named steps createNode · updateNode · inviteNode in
 *                        lib/network-build-run.js (a step per node, so no query sits lexically in a loop any more)
 * routes/governance.js   one read per cascade level
 * lib/storage.js         per-file operations
 * src/services/*         the dormant cb_* model
 */
const BUDGET = {
  /**
   * ⚠️⚠️ THESE FIVE WERE RED FOR A WEEK AND NOBODY SAW IT. This test landed 2026-08-08; all five files were
   * changed between the 12th and the 15th, each adding one query inside a loop, and every one of those commits
   * would have failed it. Found on 2026-08-22 only because `C:\dev\suite.cjs` ran everything for the first time.
   *
   * ⚠️ RECORDED, NOT FIXED — AND THE DIFFERENCE MATTERS. `amend`, `assign` and `deliverline` are ENGINE files
   * and therefore LOCKED; changing how they query is Athi's call, not a test author's. Writing a budget here
   * does not make the shape good, it makes the shape KNOWN: the ratchet still refuses a SIXTH file and refuses
   * a second query in any of these five.
   *
   * ⭐ And at least one is inherent rather than accidental: `deliverline` calls the governed
   * `chit_line_deliver()` once per line because each line event IS its own governed record. A batch call would
   * be a different design decision about what a line event is, not an optimisation.
   */
  /* 2026-11-14 (QA-172): lib/deliverline.js, lib/assign.js and routes/network-offers.js now count 0 — their rows are gone. */
  'lib/amend.js': 1,         // ENGINE · locked. Needs Athi before the shape changes.
  'lib/cost.js': 1,          // not engine — a genuine candidate to batch. See BACKLOG.
  'lib/capture.js': 1,       // not engine — a genuine candidate to batch. See BACKLOG.
  /* ⭐ NOT AN N+1 — A RETRY LOOP, and the distinction is the whole reason this budget carries reasons rather
     than only numbers. mint() reads the highest ordinal, then INSERTs; two tills minting a supplier at the
     same moment read the same maximum, and the unique index on lower(user_id) refuses the loser. Losing that
     race is a NORMAL outcome, so it re-reads and tries the next number, at most five times. Batching it would
     mean trusting the read, which is the one thing that cannot be trusted here. */
  'lib/local-identity.js': 1,
  /**
   * ⭐⭐ THREE, AND THE NUMBER CAME DOWN RATHER THAN THE BUDGET GOING UP. It was SEVEN. Athi, 2026-09-11:
   * *"can you compress and load, it takes time?"* — loading 110 cases looped a SELECT and two INSERTs per
   * case, over three hundred sequential round trips between San Francisco and Mumbai, and took a minute and a
   * half. importCases() and recordResults() are now set-based (one read, then unnest() for the writes), which
   * is the fix this budget exists to push people towards.
   *
   * ⚠ WHAT REMAINS IS PER-FEATURE, NOT PER-CASE, and is inherent rather than lazy: importing a .feature file
   * must upsert each Feature's SPEC CLAUSE and learn the version it lands at BEFORE the scenarios under it can
   * cite that version. Batching the clauses would mean giving up the citation, which is the whole point of the
   * file. Sixteen features, and a deliberate manual act — not a hot path.
   */
  'routes/testing.js': 2,
  /* 9 → 11 (2026-09-27): cancel-requested and withdraw (b195/b197, 2026-09-02) write each PARTY's own copy, each
     under that party's RLS context — "a write per recipient", which this file's rule allows by name. */
  'routes/chits.js': 2,   /* T2-SPLIT (2026-10-14): 12 → 10 — the recipient lookup is its own step (sendLookupRecipient), one call per recipient (3 -> 2 on 18 Nov 2026: the bulk-assign loop moved to lib/assign-bulk.js) */
  /* 3 Dec 2026 (PULLRACE): lib/assign-bulk.js now counts 0 — its per-copy holder read is lib/assign-chit lockHolder (the ONE lock path of both assign doors); it is still one locked read per listed copy (capped at 200), the point of the call, not an N+1 */
  'lib/message-post.js': 2,   /* MARK & QUERY PR1 (2026-11-15): the message's timeline lines MOVED here unchanged from routes/chits.js (5 → 3 there): one write per roster party, each party's own timeline row; not new queries */
  /**
   * ⭐ PER-TENANT, BY CONSTRUCTION (2026-09-27, each read before it was budgeted). Each loop is over ENTITIES, and each
   * entity's rows sit behind FORCE RLS keyed on the context withEntity() sets — one statement cannot read or write
   * two tenants, so the loop IS the isolation, not an N+1.
   */
  'lib/network-catalogue.js': 2,   // each store's copy written under that store; each member store read under itself
  'lib/workroute.js': 1,           // each routing target's folder, under that target
  /* ⚠️ ORDER IS THE MEANING: scheduled patches apply in effective_at order, and two patches to ONE product must land
     in sequence — a batched merge would pick one arbitrarily. Due rows per run are few (a shop's price changes). */
  'lib/schedule.js': 1,
  /* 'lib/supply-store.js' — was KNOWN DEBT here (2 round trips per purchase line); batched 2026-09-28 (ensureMany + one
     last-cost UPDATE), so it has none left and its budget is gone. The stock postings stay per line: order-dependent. */
  /* 27 Dec 2026: the SAME loop, moved with its one INSERT (a row per exception, inside the one transaction) out of routes/governance.js, which now counts 0 */
  'lib/governance-doors.js': 1,
  /* routes/products.js — clean since CAT-W1 (14 Oct): the import and the stock feed write through catalogue-write.patchItems, once */
  'lib/storage.js': 2,
  /**
   * ⭐ 2026-11-14 (QA-172): this test was red on main for weeks (not enrolled in CI). Fifteen files crossed 0; each was read, and the introducing commit is named.
   * FIXED instead of budgeted (one statement for the set, behaviour unchanged): lib/ctpreturn.js (c311a58c) · lib/identity-auth.js · lib/netsync.js
   * · routes/catalogue.js (684de292) · src/services/network.js refuseRemoteNodes (7f9652f1; the 1 left there is register()'s mint RETRY loop).
   * BUDGETED, each with its reason:
   */
  'lib/api-keys.js': 2,        // 1d41bbf6: the counted query is RELEASE SAVEPOINT, bookkeeping beside the one read per tenant (RLS: one tenant per statement)
  'lib/books-hooks.js': 3,     // c054fdae/6249278a: per-event asset register, per-counter posted-day check, per-parked-row outbox mark: each runs its own job and must land or fail alone; counters per shop-day are few
  'lib/books-backfill.js': 2,  // walks P-F-02 / S2-F-07 (1129): the ONE-OFF owner press that posts the bills from the chosen start day: each closed counter day goes through postDay and each page of 200 unposted bills through postChit, the poster the nightly sweep uses, each in its own transaction so one bad bill lands in the To-do and never stops the rest; a bill with its entry is not read again; stopped at 25 pages (5,000 bills) and said in the answer. Not a screen read
  'lib/books-nightly.js': 1,   // c054fdae: one read per CLOSED DAY (three days), not per item
  'lib/books-store.js': 2,     // c054fdae: REAL, DEFERRED to cb-accounting: addBalances (ON CONFLICT accumulation per balance key) and insertItems (20 columns) are ledger writes, a few per entry; batching changes money-posting SQL, so it is Athi/cb-accounting's call
  'lib/chit-proposal.js': 1,   // cd4e0d9d: a guard read per LOCAL COPY, each under that copy's own RLS context
  'lib/chit-proposal-claim.js': 1,   // RAIL-269: oneDecision binds and writes each LOCAL COPY in turn inside ONE transaction: each copy sits behind its own RLS context, so the loop is the isolation
  'lib/crm-calls.js': 1,       // 18aaa566: counter artefact: queue() is ONE statement (its own comment); the text counter sees a for-word above it
  'lib/crm-followups.js': 1,   // 39551015: the nightly sweep reads each SHOP under that shop's RLS context
  'lib/finance-terms.js': 1,   // 0752406a: one change-log row per CHANGED key (a few) before the single UPDATE
  'lib/party-contact.js': 1,   // 5569a08a: counter artefact: set() is an if/else of single statements, no loop over items
  'lib/party-fields.js': 3,    // 530e2487/447f9e36: the merge checks read the two list tables SIDES (2, a constant); saveTaxIds is per tax scheme (a few), the clash check names the holder
  'lib/party-restore.js': 1,   // 4634b89d: the two list tables (customer, supplier), a constant 2
  'lib/repeat-supply.js': 1,   // ec88ce10: noteBoth writes each side's note under that side's RLS context
  'lib/reward-store.js': 1,    // a01d22fe: strict claims need each half to land or throw 409; REAL but small (a claim is 2 rows), left for cb-catalogue
  'lib/whatsapp-out.js': 1,    // f4f65a1b: already BATCHED, one INSERT per chunk of REFUSED_CHUNK rows
  'src/services/network.js': 1,
  /* NET-114, row security: a grant is locked and changed only under its giver's binding (the grantee may only read it), so ending a connection binds and reads once a giver; reading under the holders first could narrow this, not done.
     How many givers: 1 for a firm or a joined store; for a tree connection every business in the branch that leaves (no cap of its own). It runs only when a connection is ended. */
  'lib/books-grant-connection.js': 1,
};

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); console.log(`  PASS  ${name}`); pass++; }
  catch (e) { console.log(`  FAIL  ${name}\n        ${e.message}`); fail++; }
};

/** Every .js under the directories that talk to the database. */
function sourceFiles() {
  const out = [];
  ['routes', 'lib', 'src/routes', 'src/services'].forEach((d) => {
    const dir = path.join(API, d);
    if (!fs.existsSync(dir)) return;
    fs.readdirSync(dir).filter((f) => f.endsWith('.js')).forEach((f) => out.push(d + '/' + f));
  });
  return out;
}

/**
 * Count `await …query(…)` occurring inside a loop body.
 *
 * Text analysis, not a parser: it will occasionally miscount, which is why the rule is a RATCHET on a number and
 * not a precise audit. A count that moves is the signal; the exact value only has to be stable.
 */
function loopQueries(rel) {
  const lines = fs.readFileSync(path.join(API, rel), 'utf8').split(/\r?\n/);
  let open = null, n = 0;
  lines.forEach((ln, i) => {
    if (/\b(for\s*\(|for\s+await|\.forEach\s*\()/.test(ln)) open = { line: i + 1, brace: 0 };
    if (!open) return;
    open.brace += (ln.match(/\{/g) || []).length - (ln.match(/\}/g) || []).length;
    /**
     * ⚠️ A LOOP THAT ENDS ON ITS OWN LINE HAS ENDED (2026-09-27). `rows.forEach((r) => { set.add(r.id); });` opens and
     * closes on one line, but the loop stayed "open" for a second line, so the query AFTER it — outside it — was
     * counted as inside: 8 of 20 hits were exactly that (keys.js, counters.js, entities.js ×2, profile.js ×2, …).
     * Closed here when the braces balance on the loop's own line and the query is not ON that line.
     */
    if (i + 1 === open.line && open.brace <= 0 && !/await\s+(\w+\.)?(query|db\.query|withEntity)\s*\(/.test(ln)
        && !/\{\s*$/.test(ln) && (/\}\s*\)?\s*;?\s*$/.test(ln) || /\)\s*[^{]*;\s*$/.test(ln))) { open = null; return; }
    if (/await\s+(\w+\.)?(query|db\.query|withEntity)\s*\(/.test(ln) && i + 1 > open.line) { n++; open = null; return; }
    if (open.brace <= 0 && i > open.line + 1) open = null;
  });
  return n;
}

console.log('\nquery shape · a round trip per item is a SHAPE problem, not a speed one');

const found = {};
sourceFiles().forEach((f) => { const n = loopQueries(f); if (n) found[f.replace(/\\/g, '/')] = n; });

t('★★ no file has MORE per-item queries than it is budgeted', () => {
  const worse = Object.keys(found).filter((f) => found[f] > (BUDGET[f] || 0))
    .map((f) => `${f}: ${found[f]} (budget ${BUDGET[f] || 0})`);
  assert.deepStrictEqual(worse, [],
    'A new query inside a loop. If it is genuinely necessary — a per-tenant read behind RLS, a write per '
    + 'recipient — raise the budget in tests/query-shape.test.js AND say why. If it is an N+1, hoist it: read the '
    + 'set once, or batch with = ANY($1).');
});

t('★ the budget does not name files that no longer have any', () => {
  // A budget left behind after the debt is paid quietly re-permits it. Lower it when you fix one.
  const stale = Object.keys(BUDGET).filter((f) => !found[f]);
  assert.deepStrictEqual(stale, [], 'these files are clean now — remove them from BUDGET so it cannot creep back');
});

t('★ every budgeted file is at or under its number (report)', () => {
  Object.keys(BUDGET).sort().forEach((f) => {
    const n = found[f] || 0;
    if (n < BUDGET[f]) console.log(`        ↓ ${f}: ${n} of ${BUDGET[f]} — lower the budget`);
  });
  assert.ok(true);
});

/**
 * The other half of Athi's question: are we using the right index?
 *
 * A `LIKE '%x%'` cannot use a btree, and this is the one pattern that silently degrades from instant to a table
 * scan as data grows — the failure arrives long after the code is written, which is exactly when nobody is
 * looking at it.
 */
t('★★ every leading-wildcard LIKE has a trigram index to support it', () => {
  const offenders = [];
  sourceFiles().forEach((rel) => {
    const src = fs.readFileSync(path.join(API, rel), 'utf8');
    // A parameterised LIKE whose argument is built as '%' + term + '%'
    if (/LIKE\s+\$\d/.test(src) && /'%'\s*\+|\+\s*'%'|'%' \+ /.test(src)) offenders.push(rel.replace(/\\/g, '/'));
  });
  /* migrations/ only (what migrate.cjs runs): b121 lives in archive/ and is NOT in production, so reading archive/ turned this red into a false green (critic, #1259). b859 holds the index. */
  const migrations = fs.readdirSync(path.join(API, 'migrations')).map((f) => path.join(API, 'migrations', f)).filter((p) => fs.statSync(p).isFile()).map((p) => fs.readFileSync(p, 'utf8')).join('\n');
  const hasTrgm = /gin_trgm_ops/.test(migrations);
  assert.ok(!offenders.length || hasTrgm,
    'substring search in ' + offenders.join(', ') + ' with no gin_trgm_ops index anywhere in migrations/. '
    + 'A leading wildcard cannot use a btree, so this is a scan that only shows up at volume.');
  if (offenders.length) console.log('        substring search in: ' + offenders.join(', ') + ' — b859 covers it');
});

console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exitCode = fail ? 1 : 0;
