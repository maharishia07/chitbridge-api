/**
 * scripts/books-breaks.cjs: break each books guard once; every break must turn its test red; every file is restored from a COPY (never git).
 * OWNS       the list of deliberate breaks of the books guards (each names the guard test it must turn red).
 * CALLED BY  by hand (node scripts/books-breaks.cjs [repo root]); never by CI. DB-3 (21 Oct 2026): migration paths point at migrations/archive/.
 * FLOW       for each break: copy the file, apply the break, run the guard test, expect red, restore the copy.
 * CARD       16-finance/books-store
 */
const fs = require('fs'),
  path = require('path'),
  { spawnSync } = require('child_process');
const repoRoot = process.argv[2] || path.join(__dirname, '..');
const CHITS = require('../tools/chits-files.cjs'); /* the ONE list of chits files: a break finds its anchor wherever the code lives now */
const BREAKS = [
  [
    "books-writer",
    "routes/books.js",
    "router.openapi = { paths: pathsOf(), schemas: {} };\nmodule.exports = router;",
    "router.openapi = { paths: pathsOf(), schemas: {} };\nasync function sneak(db) { await db.query('UPDATE journal_line SET dr_minor = 0 WHERE entity_id = $1', ['x']); }\nmodule.exports = router;",
    "a route writes journal_line"
  ],
  [
    "books-writer",
    "lib/books.js",
    "  voucherTypeOfEntry,\n  postEntry,",
    "  voucherTypeOfEntry,\n  writeJournal,\n  postEntry,",
    "a write helper is exported"
  ],
  [
    "books-writer",
    "routes/chits.js",
    "      setImmediate(() => {\n        hooks.afterChit(sender_id, chit_id, callerId);",
    "      setImmediate(async () => {\n        await hooks.afterChit(sender_id, chit_id, callerId);",
    "the chit awaits the ledger"
  ],
  [
    "books-writer",
    "migrations/archive/b273_books_journal.sql",
    "ALTER TABLE party_item       ENABLE ROW LEVEL SECURITY;  ALTER TABLE party_item       FORCE ROW LEVEL SECURITY;",
    "ALTER TABLE party_item       ENABLE ROW LEVEL SECURITY;",
    "party_item not FORCE RLS"
  ],
  [
    "books-writer",
    "migrations/archive/b273_books_journal.sql",
    "REVOKE UPDATE, DELETE ON journal_entry, journal_line, party_item, books_payment, books_change_log FROM cb_app;",
    "",
    "cb_app keeps UPDATE/DELETE on the journal"
  ],
  [
    "books-writer",
    "lib/books-nightly.js",
    "module.exports = { check, runAll, start };",
    "async function fix(h, e) { await S.addBalances(h, e, []); }\nmodule.exports = { check, runAll, start };",
    "the nightly job calls a journal write"
  ],
  [
    "books-store-sql",
    "lib/books-store.js",
    "AS tries FROM journal_entry WHERE entity_id = $1 AND source_ref = $2 ORDER BY created_at DESC, entry_id DESC LIMIT 1`,\n    [e, ref]",
    "AS tries FROM journal_entry WHERE entity_id = $1 AND source_ref = $2 ORDER BY created_at DESC, entry_id DESC LIMIT 1`,\n    [e]",
    "a bind parameter missing"
  ],
  [
    "books-post",
    "lib/books-balance-rows.js",
    "    if (l.party_id) addToBalance(l.account_id, l.party_id, l);",
    "",
    "the party grain of the balances is skipped"
  ],
  [
    "books-post",
    "lib/books.js",
    "periodsOf(groups), { strict: !!strict, pack });",
    "periodsOf(groups), { strict: false, pack });",
    "a typed date in a locked month is moved silently"
  ],
  [
    "books-post",
    "lib/books.js",
    "  return seen ? require('./books-duplicate').replayOf(handle, seen, entryEvent, opts, isoDay(seen.posting_date)) : null;",
    "  return null;",
    "the idempotency check is gone"
  ],
  [
    "books-post",
    "lib/books-carry-help.js",
    "  if (first.ok !== false || !first.suspense_minor) return first;",
    "  return first;",
    "a read of the next year drops Suspense (an empty carry that balances)"
  ],
  [
    "books-hooks",
    "lib/books-hooks.js",
    "    if (!options.retry) await park(entity, waitingJob, String((e && e.message) || e), event.source_chit_id, event.source_ref);\n",
    "",
    "a failed post is not parked"
  ],
  [
    "books-hooks",
    "lib/books-hooks.js",
    "    if (!setting) return { off: true };\n    return postChit(entity, chit_id, { setting: setting, by });",
    "    return postChit(entity, chit_id, { setting: setting || {}, by });",
    "the off switch is ignored by the hook"
  ],
  [
    "acc-223-238-cancel",
    "lib/books-hooks.js",
    "  const held = refusedOwnCopy(input, copy) ? refusedNone(input, copy) : moneyHold(copy, business, base);",
    "  const held = moneyHold(copy, business, base);",
    "ACC-223: a cancelled own copy posts again (the classify gate is gone)"
  ],
  [
    "acc-223-238-cancel",
    "lib/books-hooks-reverse.js",
    "    if (!(failure && failure.code === '23505')) throw failure;",
    "    throw failure;",
    "ACC-238: a lost reversal race rolls the cancel back (23505 is no duplicate)"
  ],
  [
    "acc-223-238-cancel",
    "lib/chit-move.js",
    "  return require('./books-hooks').takeBackCancelled(entity_id, chit_id, by.id);",
    "  return null;",
    "ACC-238: the status door never calls the books (only the sender, through the sent copy, did)"
  ],
  [
    "books-routes",
    "routes/books.js",
    "router.get('/dues', auth, moneyReader, onDues,",
    "router.get('/dues', auth, moneyReader, on,",
    "/dues 404s while the ledger is off (the S-F-07 rule is the opposite of the old one: an empty 200 is the answer)"
  ],
  [
    "books-routes",
    "routes/books.js",
    "router.post('/write-off', auth, owner, on,",
    "router.post('/write-off', auth, on,",
    "a co-assist may write off"
  ],
  [
    "books-routes",
    "lib/books-contract.js",
    "  [(e) => LOCKS.includes(e.code), (e) => coded(409, e.code, e)],",
    "  [(e) => LOCKS.includes(e.code), (e) => plain(409, 'BOOKS_CONFLICT', e)],",
    "PERIOD_LOCKED loses its code"
  ],
  [
    "books-tally",
    "tools/tally-connector/adapters/tally.js",
    "bills: [{ name: ref, type: 'Agst Ref', amount }]",
    "bills: [{ name: ref, type: 'New Ref', amount }]",
    "the connector's Receipt changes"
  ],
  [
    "books-tally",
    "lib/books-tally.js",
    "  if (!bills.length || bills.reduce((total, entry) => total + entry.minor, 0) !== lineMinor) return [{ name: billName(entryNo), type: 'On Account', minor: lineMinor }];",
    "  if (!bills.length) return [{ name: billName(entryNo), type: 'On Account', minor: lineMinor }];",
    "bill references may not add up to the line"
  ],
  [
    "migration-rerunnable",
    "migrations/archive/b272_books_ledger.sql",
    "DROP FUNCTION IF EXISTS ops.f_books_enabled();",
    "",
    "RETURNS TABLE without a DROP"
  ],
  [
    "migration-lint",
    "migrations/archive/b273_books_journal.sql",
    "  entry_id          uuid NOT NULL,\n  entity_id         uuid NOT NULL,\n  line_no",
    "  entry_id          uuid NOT NULL REFERENCES journal_entry (entry_id),\n  entity_id         uuid NOT NULL,\n  line_no",
    "a foreign key inside CREATE TABLE IF NOT EXISTS"
  ],
  [
    "entity-cast-guard",
    "migrations/b958_pay_item.sql",
    "  USING (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid)\n  WITH CHECK (entity_id = NULLIF(current_setting('app.current_entity', true), '')::uuid);",
    "  USING (entity_id = current_setting('app.current_entity', true)::uuid)\n  WITH CHECK (entity_id = current_setting('app.current_entity', true)::uuid);",
    "an unguarded ::uuid cast"
  ],
  [
    "books-writer",
    "db/index.js",
    "'party_item', 'party_tax_id',",
    "'party_tax_id',",
    "party_item missing from the RLS tripwire"
  ],
  [
    "books-fixes",
    "lib/books.js",
    "    return settingRow || { entity_id: entity, enabled: false };",
    "    return settingRow;",
    "M1: a shop with no row reads as \"not migrated\" again"
  ],
  [
    "books-fixes",
    "lib/books.js",
    "  for (const p of plan) if (!p.named && several) p.own_doc = true;",
    "",
    "M2: several parties in one entry share one document"
  ],
  [
    "books-fixes",
    "lib/books.js",
    "      if (p.named) throw twoPartiesRefusal(p.named);\n      p.own_doc = true;",
    "      if (p.named) throw twoPartiesRefusal(p.named);",
    "M2: a reference another party already holds is reused"
  ],
  [
    "books-fixes",
    "lib/books-hooks.js",
    "  return cached ? cached.s : null;\n}",
    "  onCache.set(String(entity), { s: null, until: Date.now() + 600000 });\n  return null;\n}",
    "M3: a failed read of the switch is cached as off"
  ],
  [
    "books-fixes",
    "lib/books-hooks.js",
    "    if (setting.walkin_grain === 'bill') return { ok: true, empty: true, grain: 'bill' };\n",
    "",
    "M4: grain \"bill\" and the day still posts"
  ],
  [
    "books-fixes",
    "lib/books-hooks.js",
    "  const take = found.filter((item) => postedOwn.indexOf('bill:' + item.id) < 0 && postedOwn.indexOf('walkin-late:' + item.id) < 0);",
    "  const take = found;",
    "M4: a bill posted on its own rides the day too"
  ],
  [
    "books-fixes",
    "lib/books-hooks.js",
    "  const covered = Array.isArray(dayEntry.source_chit_ids)\n    ? dayEntry.source_chit_ids.map(String).indexOf(String(chit_id)) >= 0\n    : new Date(dayEntry.created_at) >= new Date(copy.created_at);",
    "  const covered = new Date(dayEntry.created_at) >= new Date(copy.created_at);",
    "M7: a bill in flight at day close waits for ever"
  ],
  [
    "books-fixes",
    "lib/books-nightly.js",
    "        const result = await hooks.postChit(entity, c.chit_id, { setting: setting });",
    "        const result = { none: true };",
    "M6: the sweep finds chits and posts none"
  ],
  [
    "books-fixes",
    "lib/books-nightly.js",
    "    const from = window.began && window.began > from0 ? window.began : from0;",
    "    const from = from0;",
    "M6: the sweep reaches behind the day the ledger began"
  ],
  [
    "books-fixes",
    "lib/books-nightly.js",
    "  const days = closed.filter((item) => !beganDay || item >= beganDay);",
    "  const days = closed;",
    "M6: a walk-in day from before the ledger began is posted"
  ],
  [
    "books-dates-tz",
    "lib/books-engines.js",
    "    return date.getFullYear() + '-' + p(date.getMonth() + 1) + '-' + p(date.getDate());",
    "    return date.toISOString().slice(0, 10);",
    "M8: a date column is read in UTC again"
  ],
  [
    "books-counter-snapshot",
    "routes/till.js",
    "if (snap.booksOn) body.books = true;",
    "body.books = true;",
    "M5: the snapshot says books: true to every shop"
  ],
  [
    "books-counter-snapshot",
    "routes/till.js",
    "const { dues, duesCut } = booksOn && found.rows.some((x) => x.has_party_item) ?",
    "const { dues, duesCut } = found.rows.some((x) => x.has_party_item) ?",
    "M5: the dues query runs for a shop with no ledger"
  ],
  [
    "books-counter-snapshot",
    "lib/books-dues.js",
    "WHERE entity_id = $1 AND side = 'receivable'",
    "WHERE entity_id = $1",
    "F2: payable rows are summed into what a customer owes"
  ],
  [
    "books-counter-snapshot",
    "lib/books-dues.js",
    "due_date: Engines.ymd(due.due_date),",
    "due_date: due.due_date ? new Date(due.due_date).toISOString().slice(0, 10) : null,",
    "M8: the snapshot's due date is a day early"
  ],
  [
    "key-scopes",
    "middleware/auth.js",
    "['POST', /^\\/api\\/till\\/alias$/],",
    "['POST', /^\\/api\\/till\\/alias$/], ['POST', /^\\/api\\/books\\/payments$/],",
    "M9: a counter key reaches /api/books/payments"
  ],
  [
    "books-fixes",
    "routes/books.js",
    "router.post('/payments', auth, noKey, editor, payOut('body'), onceOnly, on,",
    "router.post('/payments', auth, editor, payOut('body'), onceOnly, on,",
    "M9: the second fence is gone from /payments"
  ],
  [
    "books-fixes",
    "lib/books.js",
    "  if (!on || !(on.customer || on.supplier)) throw refuse(",
    "  if (!on) throw refuse(",
    "M9: a payment to an id on neither list"
  ],
  [
    "books-fixes",
    "lib/books.js",
    "if (first && typedDay < first) throw refuse('That date is before this ledger began (",
    "if (false) throw refuse('That date is before this ledger began (",
    "M9: a typed date years before the ledger"
  ],
  [
    "books-fixes",
    "lib/books.js",
    "return first && entryDay < first ? { entryDay: first, early: true } : { entryDay, early: false };",
    "return { entryDay, early: false };",
    "M9: a chit dated 2020 creates financial year 2019-20"
  ],
  [
    "books-fixes",
    "routes/books.js",
    "      if (!p.storage_path) return { no_file: true };",
    "",
    "M10: a pack with no file is acknowledged"
  ],
  [
    "books-fixes",
    "routes/books.js",
    "      has_file: !!pack.storage_path,\n      file: '/api/books/packs/' + id + '/file',\n",
    "",
    "M10: GET /packs/:id loses has_file and file"
  ],
  [
    "books-fixes",
    "lib/books.js",
    "const again = await paymentReplay(handle, entity, payment); /* AW-F-01",
    "const again = null; /* AW-F-01",
    "M11: a replayed payment is judged by its new body"
  ],
  [
    "books-fixes",
    "routes/books.js",
    "source_ref: ref ? 'wo:' + ref : null,",
    "source_ref: null,",
    "M11: a write-off pressed twice posts twice"
  ],
  [
    "books-fixes",
    "routes/books.js",
    "waiting.map(require('../lib/books-hooks').waitingRow)",
    "[]",
    "M12: /health names no waiting post"
  ],
  [
    "books-fixes",
    "lib/books-cheques-list.js",
    "return NEXT_STEPS.filter((step) => {",
    "return [].filter((step) => {",
    "M12: the cheque list offers no next step"
  ],
  [
    "books-fixes",
    "lib/books-store.js",
    "${OPEN_ROWS_SQL} ORDER BY tries, id LIMIT $2 OFFSET $3",
    "${OPEN_ROWS_SQL} ORDER BY id LIMIT $2 OFFSET $3",
    "F6: stuck rows starve a new one"
  ],
  [
    "books-fixes",
    "lib/books.js",
    "if (entryEvent.strict_date) typedDate(setting, packOf(setting), on, false);",
    "",
    "M9: a cheque cleared on a typed date in 2099 creates that year"
  ],
  [
    "books-writer",
    "migrations/archive/b272_books_ledger.sql",
    "REVOKE DELETE ON books_setting, ledger_account, fiscal_period, books_counter FROM cb_app;\n",
    "",
    "F16: cb_app keeps DELETE on the ledger's setup tables"
  ],
  [
    "books-writer",
    "migrations/archive/b273_books_journal.sql",
    "-- ⚠️⚠️ RUN AS postgres IN THE SUPABASE SQL EDITOR — WITHOUT RLS.",
    "-- ⚠️⚠️ RUN IN THE SUPABASE SQL EDITOR.",
    "F23: a SQL file no longer says who runs it"
  ],
  [
    "books-writer",
    "lib/books-tally.js",
    "every voucher is a ledger-only voucher",
    "every voucher is an accounting voucher",
    "F24: \"accounting\" in the file a shop downloads"
  ]
];
let caught = 0;
const missed = [];
for (const [test, file, from, to, what] of BREAKS) {
  const sourcePath = path.join(repoRoot, CHITS.anchorFile(repoRoot, file, from)),
    copy = sourcePath + '.breakcopy';
  const orig = fs.readFileSync(sourcePath, 'utf8');
  fs.writeFileSync(copy, orig);
  const crlf = orig.includes('\r\n');
  let text = crlf ? orig.replace(/\r\n/g, '\n') : orig;
  if (text.split(from).length !== 2) {
    console.log('  ??   ' + test + ' — anchor not found once: ' + what);
    fs.unlinkSync(copy);
    missed.push(what + ' (no anchor)');
    continue;
  }
  text = text.replace(from, () => to);
  fs.writeFileSync(sourcePath, crlf ? text.replace(/\n/g, '\r\n') : text);
  const list = ['.test.cjs', '.test.js'].map((x) => path.join(repoRoot, 'tests', test + x)).find((item) => fs.existsSync(item));
  const testRun = spawnSync(process.execPath, [list], { encoding: 'utf8', timeout: 120000, env: process.env });
  fs.writeFileSync(sourcePath, fs.readFileSync(copy, 'utf8'));
  fs.unlinkSync(copy);
  const wentRed = testRun.status !== 0;
  if (wentRed) caught++;
  else missed.push(test + ': ' + what);
  console.log('  ' + (wentRed ? 'caught' : 'MISSED') + '  ' + test.padEnd(22) + what);
}
console.log('\n' + caught + '/' + BREAKS.length + ' caught' + (missed.length ? ' · MISSED: ' + missed.join(' | ') : ''));
process.exit(missed.length ? 1 : 0);
