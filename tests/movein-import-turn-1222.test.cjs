// @guard
'use strict';
/**
 * tests/movein-import-turn-1222.test.cjs — THE SAME FILES GIVE THE SAME BOOKS: ONE IMPORT PER SHOP AT A TIME, A REPLAY PLANS NOTHING, THE PLANNER DOES NOT DEPEND ON ROW ORDER (lane bas-x3-nondet-1222; BAS-X3-NONDET-1).
 * Made-up figures only. The cause measured on a booked box: a loader retry of a long import ran beside the first one (two imports of one shop), and a second planning pass is not a no-op.
 *   A  tryLockKey: the first holder gets the key, a second transaction on the same shop and key is told false at once, another shop is free, and a released key is free again
 *   B  moveInTurn: the second import is refused at once with code IMPORT_RUNNING, status 409, a plain sentence; the first passes
 *   C  importFailure answers that refusal as 409 IMPORT_RUNNING with Retry-After seconds in params (not the 503 MOVE_IN_NOT_LOADED)
 *   D  moveInPlan takes the turn only for a confirmed import, before any read (source pin); applyLedger skips the link planning for a file whose every journal was already in (source pin)
 *   F  planAssumed over what it already wrote adds no link (a receipt a reversal cancelled never holds an invoice)
 *   E  planAssumed gives the same links for any order of the same rows (a receipt, its reversal and a re-entered receipt of one amount on one day, Xero journal numbers breaking the tie)
 * It goes red when: the try-lock is removed (A, B) · the refusal code or status changes (B, C) · the turn is taken for a preview or after a read (D) · the replay guard is removed (D) · the order tie-break stops being total (E) · cancelled receipts are planned around again (F).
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
  const turnAt = planSource.indexOf('await moveInTurn(db, e)'), readAt = planSource.indexOf('moveInLib.cells(', planSource.indexOf('async function moveInPlan'));
  assert.ok(turnAt > 0 && readAt > turnAt, 'D: the turn comes before the first read'); n++;
  assert.ok(/if \(takesTurn\(req\)\) await moveInTurn/.test(planSource), 'D: the turn is taken through takesTurn'); n++;
  const { takesTurn } = require('../lib/books-movein');
  eq([takesTurn({ path: '/move-in/import', body: {} }), takesTurn({ path: '/move-in/preview', body: { confirm: true } }), takesTurn({ path: '/move-in/preflight', body: { confirm: true } })], [true, false, false], 'D: a preview, even with confirm true, never takes the turn');
  eq([await tryLockKey({ query: async () => ({ rows: [] }) }, 'shop-9', 'move-in-import'), await tryLockKey({ query: async () => ({ rows: [{ got: null }] }) }, 'shop-9', 'move-in-import')], [false, false], 'D: an unknown answer from the lock refuses (fails closed)');
  eq(require('./support/lock-answer.cjs').lockAnswer(require('../lib/xact-lock').TRY_LOCK_SQL).rows[0].got, true, 'D: the shared stand-in answers the lock free');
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

  /* F: a second planning pass over what the first wrote adds no link. Invoice A 59.14 (day 1) paid by receipt R0 (day 2); on day 5 U cancels R0, P 58.64 takes part of A, Q 59.14 follows, V cancels P.
     HAND: P and V cancel each other, U and R0 cancel each other; A is fully open for Q, so Q pays A (rule a). Read in order without removing the cancelled P, Q met only 0.50 open and stayed on account until a second pass linked it. */
  const ev = (kind, no, day, amount) => ({ kind, party_id: party, ref: 'movein-gl:xero:' + no, day, amount, seq: 0 });
  const events = [ev('inv', 10, '2026-07-01', 5914), ev('pay', 20, '2026-07-02', 5914), ev('unpay', 30, '2026-07-05', 5914), ev('pay', 31, '2026-07-05', 5864), ev('pay', 32, '2026-07-05', 5914), ev('unpay', 33, '2026-07-05', 5864)].map((event, seq) => Object.assign(event, { seq }));
  const planOne = Assumed.planAssumed(events, 'AUD');
  eq(planOne.links.map((l) => [l.credit_ref.slice(-2), l.against_ref.slice(-2), l.amount_minor, l.rule].join('|')), ['32|10|5914|a'], 'F: Q pays A on the first pass');
  eq(planOne.settled.map((s) => s.credit_ref.slice(-2) + '>' + s.against_ref.slice(-2)).sort(), ['20>30', '31>33'], 'F: both cancelled pairs are named');
  eq(planOne.onAccount.length, 0, 'F: nothing is left on account');
  const used = new Map();
  planOne.links.concat(planOne.settled).forEach((l) => { used.set(l.credit_ref, (used.get(l.credit_ref) || 0) + l.amount_minor); used.set(l.against_ref, (used.get(l.against_ref) || 0) + l.amount_minor); });
  const secondPass = events.map((event) => Object.assign({}, event, { amount: event.amount - (used.get(event.ref) || 0) })).filter((event) => event.amount > 0);
  const again = Assumed.planAssumed(secondPass, 'AUD');
  eq([again.links.length, again.settled.length], [0, 0], 'F: the second pass over the stored result adds nothing');
  console.log('movein-import-turn-1222: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
