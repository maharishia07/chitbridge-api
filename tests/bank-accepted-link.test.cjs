#!/usr/bin/env node
// @type: unit
/**
 * tests/bank-accepted-link.test.cjs — R8-04 (Fable walk R8, 29 Nov 2026): the auditor's Day book entry MJ/2026-27/000006 (ACCOUNT KEEPING FEE, typed, then ACCEPTED against the 30 Oct statement line)
 * said "No receipt" and named no statement line, while the Bank page knew the pair. The accept already stores it (bank_rec_log act 'accept': line_key, entry_ids, how, file_hash); this proves the readers:
 * ONE live-accept rule (bank-source-ref.liveAcceptsOf, used by exceptionsOf AND the Day book link), ONE shape, an undo and a reversal each drop the link, a partial read shows none.
 * OWNS      the offline guard of bank-rec-log.acceptedLinksIn and bank-source-ref's accepted readers.   CALLED BY scripts/guards.cjs.   CARD 14-accounting
 */
'use strict';
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ref = require('../lib/bank-source-ref');
const rec = require('../lib/bank-rec-log');
const schema = require('../lib/schema');
schema.hasTable = async () => true; /* the table exists in this run; the SQL itself is proven on real Postgres by bank-accepted-link.realstack.cjs */
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('  ok   ' + name); };
const E = '4da67cce-f8fd-4775-9cac-bbdbd80569e0';
const MJ6 = { entry_no: 'MJ/2026-27/000006', entry_id: '11111111-1111-4111-8111-111111111111', bank_line: null };
/* the walk's pair, as sit-au holds it (seq 302): line 34b19870236d:L7 accepted onto MJ/2026-27/000006#2 */
const accept = (seq, key, ids, extra) => Object.assign({ seq, line_key: key, act: 'accept', how: 'matched', entry_ids: ids, file_hash: 'h', account_code: '1500', file_name: 'cafe-oct-2026-circle.csv' }, extra || {});
const undo = (seq, key) => ({ seq, line_key: key, act: 'undo', how: null, entry_ids: [] });
const dbOf = (rows) => {
  const db = { calls: 0, last: null, query: async (sql, params) => { db.calls += 1; db.last = { sql, params }; return { rows }; } };
  return db;
};
const linkOf = async (item, rows) => { await rec.acceptedLinksIn(dbOf(rows), E, [item]); return item.bank_line; };
const fresh = (over) => Object.assign({}, MJ6, over || {});

(async () => {
  await ok('R8-04: the walk entry names its line: via accepted, file, line, how, account', async () => {
    const link = await linkOf(fresh(), [accept(302, '34b19870236d:L7', ['MJ/2026-27/000006#2'])]);
    assert.deepStrictEqual(link, { via: 'accepted', file_name: 'cafe-oct-2026-circle.csv', line_no: 7, date: null, how: 'matched', account_code: '1500' });
  });
  await ok('the engine line key gives the line date', async () => {
    const link = await linkOf(fresh(), [accept(5, '2026-10-30|out|1250|', ['MJ/2026-27/000006#1'])]);
    assert.strictEqual(link.date, '2026-10-30');
    assert.strictEqual(link.line_no, null);
  });
  await ok('not accepted = no link (a match never accepted stays "no source")', async () => {
    assert.strictEqual(await linkOf(fresh(), []), null);
  });
  await ok('a later UNDO drops the link; a later re-accept brings it back', async () => {
    assert.strictEqual(await linkOf(fresh(), [accept(1, 'k:L7', ['MJ/2026-27/000006#2']), undo(2, 'k:L7')]), null);
    const again = await linkOf(fresh(), [accept(1, 'k:L7', ['MJ/2026-27/000006#2']), undo(2, 'k:L7'), accept(3, 'k:L7', ['MJ/2026-27/000006#2'])]);
    assert.strictEqual(again.via, 'accepted');
  });
  await ok('a REVERSED entry gets no link', async () => {
    assert.strictEqual(await linkOf(fresh({ reversed_by: 'MJ/2026-27/000009' }), [accept(1, 'k:L7', ['MJ/2026-27/000006#2'])]), null);
  });
  await ok('an entry posted from a line keeps its posted link (the read is not even asked)', async () => {
    const item = fresh({ bank_line: ref.postedLinkOf('manual:bank:a1b2c3d4e5f60718293a4b5c-6') });
    const db = dbOf([accept(1, 'k:L7', ['MJ/2026-27/000006#2'])]);
    await rec.acceptedLinksIn(db, E, [item]);
    assert.strictEqual(item.bank_line.via, 'posted');
    assert.strictEqual(db.calls, 0, 'no read for an entry that already names its line');
  });
  await ok('another entry on the page is not given this line; an entry is found by number OR id', async () => {
    const other = fresh({ entry_no: 'MJ/2026-27/000007', entry_id: '22222222-2222-4222-8222-222222222222' });
    const byId = fresh({ entry_no: 'RV/2026-27/000002', entry_id: '33333333-3333-4333-8333-333333333333' });
    const items = [fresh(), other, byId];
    await rec.acceptedLinksIn(dbOf([accept(1, 'k:L7', ['MJ/2026-27/000006#2']), accept(2, 'k:L8', ['33333333-3333-4333-8333-333333333333#1'])]), E, items);
    assert.deepStrictEqual(items.map((x) => x.bank_line && x.bank_line.line_no), [7, null, 8]);
  });
  await ok('ONE bounded read for a whole page; a PARTIAL read (past the bound) shows no link, never a wrong one', async () => {
    const db = dbOf([accept(1, 'k:L7', ['MJ/2026-27/000006#2'])]);
    const items = [fresh(), fresh({ entry_no: 'X/1', entry_id: 'x1' }), fresh({ entry_no: 'X/2', entry_id: 'x2' })];
    await rec.acceptedLinksIn(db, E, items);
    assert.strictEqual(db.calls, 1, 'one query for three entries');
    assert.ok(/LIMIT 2001/.test(db.last.sql), 'bounded');
    const many = Array.from({ length: 2001 }, (_, at) => accept(at + 1, 'k:L' + at, ['MJ/2026-27/000006#2']));
    assert.strictEqual(await linkOf(fresh(), many), null);
  });
  await ok('ONE live rule: exceptionsOf and the Day book link both call liveAcceptsOf, neither keeps a copy', () => {
    const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', name), 'utf8');
    const log = read('bank-rec-log.js');
    assert.ok(/liveAcceptsOf\(marks\)/.test(log) && /liveAcceptsOf\(found\.rows\)/.test(log), 'both call it');
    assert.ok(!/last\.set\(mark\.line_key/.test(log) && !/split\('#'\)\[0\]/.test(log), 'bank-rec-log keeps no copy of the rule or of the entry-key split');
    const posted = { entry_id: 'a', entry_no: 'MJ/2026-27/000006', source_ref: 'manual:bank:a1b2c3d4e5f60718293a4b5c-6', posting_date: '2026-10-30', total_minor: 1250, currency: 'AUD' };
    assert.strictEqual(rec.exceptionsOf([posted], [accept(1, 'k:L7', ['MJ/2026-27/000006#2'])]).length, 0, 'accepted: not an exception');
    assert.strictEqual(rec.exceptionsOf([posted], [accept(1, 'k:L7', ['MJ/2026-27/000006#2']), undo(2, 'k:L7')]).length, 1, 'undone: an exception again');
  });
  await ok('ONE shape for both vias; the Day book and the ledger ask the one reader before the evidence is attached', () => {
    assert.deepStrictEqual(ref.postedLinkOf('ev:expense:bank:a1b2c3d4e5f60718293a4b5c-6'), { via: 'posted', file_name: null, line_no: 6, date: null, how: null, account_code: null });
    assert.strictEqual(ref.postedLinkOf('walkin:t1:2026-10-01'), null);
    const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'books.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-ledger-read.js'), 'utf8'); /* the Day book in the route, the ledger in its steps */
    assert.strictEqual((route.match(/bank-rec-log'\)\.(acceptedLinksIn|ledgerItems)\(/g) || []).length, 2, 'Day book + ledger, the one reader (bank-rec-log owns bank_rec_log)');
    assert.ok(!/bank-accepted-link/.test(route), 'no second reader module');
    assert.ok(/acceptedLinksIn\((?:h|handle), e, entries\);[^]*?Evidence\.attach\((?:h|handle), entries/.test(route));
  });
  console.log('bank-accepted-link: ' + pass + ' passed');
})().catch((err) => { console.error(err); process.exit(1); });
