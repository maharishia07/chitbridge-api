'use strict';
// @type: unit
// @guard
/**
 * tests/books-store-facts.test.cjs - the two small books store reads (lib/books-store-late.js, lib/books-store-start.js), over a scripted stand-in for the database.
 *
 * OWNS      the proof of lateTaxEntries (parameter order: shop, window, close time, tax roles, settle roles; rows carried as they come) and of startFacts
 *           (emptyFacts maps each count to its own fact, reads the window [newDay, oldDay); keepLiveFrom keeps the first day; POSTING_CHIT_SQL names the posting purposes).
 * CALLED BY scripts/guards.cjs (offline; the db module is replaced before the libs load, nothing reaches a network).
 * CARD      14-accounting/README
 */
const assert = require('assert');
const dbPath = require.resolve('../db');
let signedAsked = null;
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { trySavepoint: async (_db, fn) => fn(), query: async () => ({ rows: [] }) } };
const recPath = require.resolve('../lib/bank-rec-log');
require.cache[recPath] = { id: recPath, filename: recPath, loaded: true, exports: { signedBefore: async (_db, e, day) => { signedAsked = [e, day]; return 4; } } };
const { lateTaxEntries } = require('../lib/books-store-late');
const { POSTING_CHIT_SQL, startFacts } = require('../lib/books-store-start');

let n = 0, failed = 0;
const ok = async (what, fn) => { n++; try { await fn(); console.log('  ok ' + n + '  ' + what); } catch (e) { failed++; console.log('  FAIL ' + n + '  ' + what + '\n       ' + e.message); } };
/** a db that records every call and answers from the queue */
const fakeDb = (answers) => { const calls = []; return { calls, query: async (sql, params) => { calls.push({ sql, params }); return answers.shift() || { rows: [] }; } }; };

(async () => {
  await ok('late tax entries: one read, parameters in order shop · from · to · close time · tax roles · settle roles, rows carried as they are', async () => {
    const rows = [{ entry_id: 'j1', dr_minor: '0', cr_minor: '1800' }];
    const db = fakeDb([{ rows }]);
    const got = await lateTaxEntries(db, 'shop', '2026-04-01', '2026-06-30', '2026-07-05T00:00:00Z', ['output_tax'], ['bank', 'output_tax']);
    assert.strictEqual(got, rows);
    assert.strictEqual(db.calls.length, 1);
    assert.deepStrictEqual(db.calls[0].params, ['shop', '2026-04-01', '2026-06-30', '2026-07-05T00:00:00Z', ['output_tax'], ['bank', 'output_tax']]);
  });
  await ok('late tax entries: only entries created after the close, inside the period, never the opening entry, and not a pure tax-and-money settlement', async () => {
    const db = fakeDb([{ rows: [] }]);
    await lateTaxEntries(db, 's', 'a', 'b', 'c', [], []);
    const sql = db.calls[0].sql.replace(/\s+/g, ' ');
    for (const part of ['h.posting_date >= $2::date', 'h.posting_date <= $3::date', 'h.created_at > $4::timestamptz', 'h.is_opening IS NOT TRUE', 'bool_or(role = ANY($5::text[])) AND NOT bool_and(role = ANY($6::text[]))']) assert.ok(sql.includes(part), 'missing: ' + part);
  });
  await ok('books start facts: each count lands in its own fact, and the sign-offs are asked for the old start day', async () => {
    const db = fakeDb([{ rows: [{ n: 7 }] }, { rows: [{ inside: 2, opening: 1 }] }, { rows: [{ n: 3 }] }]);
    const got = await startFacts.emptyFacts(db, 'shop', '2025-07-01T00:00:00Z', '2026-07-01T00:00:00Z', '2025-07-01', '2026-07-01');
    assert.deepStrictEqual(got, { chits: 7, entries_in_window: 2, opening: 1, closed: 3, signed_off: 4 });
    assert.deepStrictEqual(signedAsked, ['shop', '2026-07-01']);
    assert.deepStrictEqual(db.calls[0].params, ['shop', '2025-07-01T00:00:00Z', '2026-07-01T00:00:00Z']);
    assert.deepStrictEqual(db.calls[1].params, ['shop', '2025-07-01', '2026-07-01']);
  });
  await ok('books start facts: the chit count uses the one posting filter and leaves drafts out', async () => {
    const db = fakeDb([{ rows: [{ n: 0 }] }, { rows: [{ inside: 0, opening: 0 }] }, { rows: [{ n: 0 }] }]);
    await startFacts.emptyFacts(db, 's', 'a', 'b', 'c', 'd');
    assert.ok(db.calls[0].sql.includes(POSTING_CHIT_SQL));
    assert.ok(/h\.role <> 'Draft'/.test(db.calls[0].sql));
  });
  await ok('posting filter: invoices, notes, expense and income post; a numbered order and a payment received post too', async () => {
    for (const part of ["'invoice', 'credit_note', 'debit_note', 'expense', 'income'", "'order', 'offer', 'subscription'", "h.business_json ? 'bill_no'", "= 'payment_received'"]) assert.ok(POSTING_CHIT_SQL.includes(part), 'missing: ' + part);
  });
  await ok('keep live-from: the first day the shop\'s own books began is kept (COALESCE), for that shop only', async () => {
    const db = fakeDb([]);
    await startFacts.keepLiveFrom(db, 'shop', '2026-07-01T00:00:00Z');
    assert.ok(/SET live_from = COALESCE\(live_from, \$2::timestamptz\) WHERE entity_id = \$1/.test(db.calls[0].sql));
    assert.deepStrictEqual(db.calls[0].params, ['shop', '2026-07-01T00:00:00Z']);
  });
  console.log('books-store-facts: ' + (n - failed) + ' ok, ' + failed + ' failed');
  if (failed) process.exitCode = 1;
})();
