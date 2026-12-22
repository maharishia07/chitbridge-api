// @guard
'use strict';
/**
 * tests/movein-import-turn-1222.test.cjs — THE SAME FILES GIVE THE SAME BOOKS: ONE IMPORT PER SHOP AT A TIME, A REPLAY PLANS NOTHING, THE PLANNER DOES NOT DEPEND ON ROW ORDER (lane bas-x3-nondet-1222; BAS-X3-NONDET-1).
 * Made-up figures only. The cause measured on a booked box: a loader retry of a long import ran beside the first one (two imports of one shop), and a second planning pass is not a no-op.
 *   A  tryLockKey: the first holder gets the key, a second transaction on the same shop and key is told false at once, another shop is free, and a released key is free again
 *   B  moveInTurn: the second import is refused at once with code IMPORT_RUNNING, status 409, a plain sentence; the first passes
 *   C  importFailure answers that refusal as 409 IMPORT_RUNNING with Retry-After seconds in params (not the 503 MOVE_IN_NOT_LOADED)
 *   D  moveInPlan takes the turn only for a confirmed import, before any read (source pin); applyLedger skips the link planning for a file whose every journal was already in (source pin)
 *   E  planAssumed gives the same links for any order of the same rows (a receipt, its reversal and a re-entered receipt of one amount on one day, Xero journal numbers breaking the tie)
 * It goes red when: the try-lock is removed (A, B) · the refusal code or status changes (B, C) · the turn is taken for a preview or after a read (D) · the replay guard is removed (D) · the order tie-break stops being total (E).
 * CARD      14-accounting/move-in-from-xero-quickbooks
 */
process.env.NODE_ENV = 'test';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { tryLockKey } = require('../lib/xact-lock');
const { moveInTurn } = require('../lib/books-movein');
const { importFailure } = require('../lib/move-in-not-loaded');
const Assumed = require('../lib/move-in-assumed-links');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };

/** a fake database: one shared set of held keys, a handle per transaction; commit() frees what that handle held */
function fakeDatabase() {
  const held = new Set();
  return (name) => {
    const mine = [];
    return {
      query: async (sql, args) => {
        if (!/pg_try_advisory_xact_lock/.test(sql)) throw new Error('unexpected sql ' + sql);
        const key = args[0] + '|' + args[1];
        if (held.has(key)) return { rows: [{ got: false }] };
        held.add(key); mine.push(key);
        return { rows: [{ got: true }] };
      },
      commit: () => { mine.splice(0).forEach((key) => held.delete(key)); },
      name
    };
  };
}

(async () => {
  const open = fakeDatabase();
  const first = open('first'), second = open('second'), otherShop = open('other');
  eq(await tryLockKey(first, 'shop-1', 'move-in-import'), true, 'A: the first holder gets the key');
  eq(await tryLockKey(second, 'shop-1', 'move-in-import'), false, 'A: a second transaction on the same shop is told at once');
  eq(await tryLockKey(otherShop, 'shop-2', 'move-in-import'), true, 'A: another shop is free');
  first.commit();
  eq(await tryLockKey(second, 'shop-1', 'move-in-import'), true, 'A: a released key is free again');
  second.commit(); otherShop.commit();

  const a = open('a'), b = open('b');
  await moveInTurn(a, 'shop-3'); n++;
  let refused = null;
  try { await moveInTurn(b, 'shop-3'); } catch (error) { refused = error; }
  assert.ok(refused, 'B: the second import is refused'); n++;
  eq([refused.code, refused.status, refused.refused], ['IMPORT_RUNNING', 409, true], 'B: code, status and the refused mark');
  assert.ok(/still running/.test(refused.message) && /Nothing was imported/.test(refused.message)); n++;
  a.commit();
  await moveInTurn(b, 'shop-3'); n++;

  const spec = importFailure(refused, {});
  eq([spec.status, spec.code, spec.params.retry_after_seconds >= 1], [409, 'IMPORT_RUNNING', true], 'C: answered 409 with Retry-After seconds');

  const planSource = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-movein.js'), 'utf8');
  const turnAt = planSource.indexOf('await moveInTurn(db, e)'), readAt = planSource.indexOf('moveInLib.cells(');
  assert.ok(turnAt > 0 && readAt > turnAt, 'D: the turn comes before the first read'); n++;
  assert.ok(/\(req\.body \|\| \{\}\)\.confirm === true\) await moveInTurn/.test(planSource), 'D: only for a confirmed import'); n++;
  const ledgerSource = fs.readFileSync(path.join(__dirname, '..', 'lib', 'move-in-ledger.js'), 'utf8');
  const guardAt = ledgerSource.indexOf('duplicates === journalCount) return out'), applyAt = ledgerSource.indexOf("require('./move-in-assumed-links').applyAssumed(");
  assert.ok(guardAt > 0 && applyAt > guardAt, 'D: a replay returns before the links are planned'); n++;

  /* E: one day, one contact: invoice I1 100.00 (day 1), receipt 20 of 100.00, its reversal 25, a re-entered receipt 30 of 100.00; numbers rank them */
  const party = '33333333-3333-3333-3333-333333333333';
  const rows = [
    { item_id: 1, ref: 'movein-gl:xero:10', party_id: party, ref_kind: 'bill', kind: 'sale', amount_minor: 10000, day: '2026-07-01', dr_asset: false, cr_asset: false, has_other: true },
    { item_id: 2, ref: 'movein-gl:xero:20', party_id: party, ref_kind: 'on_account', kind: 'payment', amount_minor: -10000, day: '2026-07-05', dr_asset: true, cr_asset: false, has_other: false },
    { item_id: 3, ref: 'movein-gl:xero:25', party_id: party, ref_kind: 'bill', kind: 'sale', amount_minor: 10000, day: '2026-07-05', dr_asset: false, cr_asset: true, has_other: false },
    { item_id: 4, ref: 'movein-gl:xero:30', party_id: party, ref_kind: 'on_account', kind: 'payment', amount_minor: -10000, day: '2026-07-05', dr_asset: true, cr_asset: false, has_other: false },
    { item_id: 5, ref: 'movein-gl:xero:12', party_id: party, ref_kind: 'bill', kind: 'sale', amount_minor: 10000, day: '2026-07-05', dr_asset: false, cr_asset: false, has_other: true }
  ];
  const linksOf = (list) => {
    const events = Assumed.inJournalOrder(list).map((row, seq) => ({ kind: Assumed.kindOfRow(row), party_id: row.party_id, ref: row.ref, day: row.day, amount: Math.abs(row.amount_minor), seq }));
    const plan = Assumed.planAssumed(events, 'AUD');
    return { links: plan.links.map((l) => [l.credit_ref, l.against_ref, l.amount_minor, l.rule].join('|')).sort(), settled: plan.settled.map((s) => [s.credit_ref, s.against_ref].join('|')).sort() };
  };
  const want = linksOf(rows);
  let seed = 7;
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
  for (let round = 0; round < 40; round++) {
    const shuffled = rows.map((row) => ({ row, at: next() })).sort((x, y) => x.at - y.at).map((entry) => entry.row);
    eq(linksOf(shuffled), want, 'E: round ' + round + ' = the same links in any row order');
  }
  console.log('movein-import-turn-1222: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
