// @guard
'use strict';
/**
 * tests/overdue-sums-identity.test.cjs — SPEC-FIGURES 7d (merge-13 part 2, item e): the keyed sums of the follow-up page total, the needs header line, the per-party overdue money and the over-60 pair
 * moved onto ONE fold (lib/books-keyed-sum) and ONE rule (books-needs overdueByParty). No number moves: the OLD bodies are kept HERE ONLY (never in lib/, the one-reader guard would see two readers)
 * and the new functions must give the same objects on the same fixtures, both directions; a mutation (a dropped key, `>` to `>=`, the owed gate removed) makes the identity fail.
 * OWNS      the identity of followTotal, sumNeeds, partyNeeds' overdue_minor and addKeys against their old bodies; the null/empty/zero/negative/no-terms/due-today/disputed/part-paid fixtures
 * Offline, no database. Run: node tests/overdue-sums-identity.test.cjs
 * CARD      16-finance/receivables-and-payables
 */
const assert = require('assert');
const Keyed = require('../lib/books-keyed-sum');
const Needs = require('../lib/books-needs');
const followRowsOf = require('../lib/books-follow-rows');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); fail++; } };
const KEYS = ['not_due', 'd0_30', 'd31_60', 'd61_90', 'd90_plus'];
const follow = followRowsOf(() => ({ AGE_FOLLOWUP: KEYS.map((key) => [key]) }));

/* ── the OLD bodies, as they were on origin/develop before the fold ── */
const oldWorst = (figures) => KEYS.slice(1).reverse().find((key) => figures[key] > 0) || null;
function oldFollowTotal(rows) {
  const total = {};
  KEYS.forEach((key) => { total[key] = 0; });
  let noTerms = 0;
  (rows || []).forEach((row) => {
    if (!row.follow_up) return;
    KEYS.forEach((key) => { total[key] += row.follow_up[key] || 0; });
    noTerms += row.follow_up.no_terms_minor || 0;
  });
  return Object.assign(total, { worst: oldWorst(total), no_terms_minor: noTerms, terms: noTerms > 0 ? 'not_set' : 'ok' });
}
function oldSumNeeds(rows) {
  const out = Needs.empty();
  (rows || []).forEach((row) => {
    const needs = row && row.needs;
    if (!needs || !needs.bills) return;
    out.parties += 1;
    out.bills += needs.bills;
    Needs.KINDS.forEach((kind) => (out[kind] += needs[kind] || 0));
    out.overdue_minor += needs.overdue_minor || 0;
  });
  return out;
}
/** the old partyNeeds loop, minus the reads (flag and marks come in with the bill): party → { bills, <kind>, overdue_minor } */
function oldByParty(bills) {
  const byParty = new Map();
  bills.forEach((bill) => {
    const list = Needs.reasonsOf(bill);
    if (!list.length) return;
    const row = byParty.get(String(bill.party)) || byParty.set(String(bill.party), { bills: 0, overdue_minor: 0 }).get(String(bill.party));
    row.bills += 1;
    list.forEach((kind) => (row[kind] = (row[kind] || 0) + 1));
    if (list.includes('overdue')) row.overdue_minor += Number(bill.owed_minor);
  });
  return byParty;
}
const oldOver = (bucket) => bucket.d61_90 + bucket.d90_plus;

/* ── fixtures ── */
const rowFollow = (over) => Object.assign({ not_due: 0, d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, no_terms_minor: 0 }, over);
const FOLLOW_ROWS = [
  { follow_up: rowFollow({ not_due: 500, d0_30: 120, no_terms_minor: 40 }) }, { follow_up: rowFollow({ d61_90: 900, d90_plus: 100 }) }, {}, { follow_up: null },
  { follow_up: { d31_60: 70 } }, { follow_up: rowFollow({ d0_30: -30 }) }, { follow_up: rowFollow({ no_terms_minor: 15 }) }
];
const needsOf = (over) => Object.assign(Needs.empty(), over);
const NEEDS_ROWS = [
  { needs: needsOf({ bills: 2, overdue: 1, overdue_minor: 700, no_terms: 1 }) }, { needs: needsOf({ bills: 0, overdue_minor: 99 }) }, { needs: null }, {}, { needs: { bills: 1, disputed: 1 } },
  { needs: needsOf({ bills: 3, query: 1, held: 1, no_tax_invoice: 1, overdue: 2, overdue_minor: 1250 }) }
];
const BILLS = [
  { ref: 'A', party: 'p1', owed_minor: 1000, overdue: true, days_overdue: 40 },                              /* overdue */
  { ref: 'B', party: 'p1', owed_minor: 500, overdue: false, days_overdue: 0 },                              /* not overdue: nothing raised, no row */
  { ref: 'C', party: 'p2', owed_minor: 800, overdue: null, days_overdue: 12 },                              /* null overdue: the fallback path (days_overdue > 0, has terms) */
  { ref: 'D', party: 'p2', owed_minor: 0, overdue: true, days_overdue: 30 },                                /* zero owed: no reason, adds nothing */
  { ref: 'E', party: 'p3', owed_minor: -250, overdue: true, days_overdue: 30 },                             /* negative owed (a credit): no reason */
  { ref: 'F', party: 'p3', owed_minor: 300, no_terms: true, overdue: true, days_overdue: null },            /* ACC-412: a no-terms payable carries BOTH reasons and is in overdue_minor */
  { ref: 'G', party: 'p4', owed_minor: 400, disputed: true, overdue: true, days_overdue: 10 },              /* disputed and overdue */
  { ref: 'H', party: 'p4', owed_minor: 150, overdue: null, no_terms: true, days_overdue: 9 },               /* null overdue + no terms: the fallback says not overdue */
  { ref: 'I', party: 'p5', owed_minor: 600, overdue: false, days_overdue: 0, disputed: false }              /* due today: not overdue */
];
const asObject = (map) => Object.fromEntries([...map.entries()].sort());
const identicalFollow = (followTotal) => JSON.stringify(followTotal(FOLLOW_ROWS)) === JSON.stringify(oldFollowTotal(FOLLOW_ROWS)) && JSON.stringify(followTotal([])) === JSON.stringify(oldFollowTotal([])) && JSON.stringify(followTotal(null)) === JSON.stringify(oldFollowTotal(null));
const newByParty = (bills, overdueOf) => {
  const lists = bills.map((bill) => Needs.reasonsOf(bill)), byParty = new Map();
  bills.forEach((bill, at) => {
    if (!lists[at].length) return;
    const row = byParty.get(String(bill.party)) || byParty.set(String(bill.party), { bills: 0, overdue_minor: 0 }).get(String(bill.party));
    row.bills += 1;
    lists[at].forEach((kind) => (row[kind] = (row[kind] || 0) + 1));
  });
  overdueOf(bills, lists).forEach((minor, party) => { if (byParty.has(party)) byParty.get(party).overdue_minor = minor; }); /* a mutated rule may name a party that raised no reason: the identity then differs, it must not throw */
  return byParty;
};

(async () => {
  await t('followTotal: same object as the old body on null, no-follow_up, zero, negative and missing-key rows, and on empty / null input', () => {
    assert.ok(identicalFollow(follow.followTotal), JSON.stringify([follow.followTotal(FOLLOW_ROWS), oldFollowTotal(FOLLOW_ROWS)]));
    assert.strictEqual(follow.followTotal(FOLLOW_ROWS).no_terms_minor, 55);
    assert.strictEqual(follow.followTotal(FOLLOW_ROWS).worst, 'd90_plus');
  });
  await t('followTotal: worst, terms and no_terms_minor come from this ONE entry point and no_terms_minor is not summed twice', () => {
    const total = follow.followTotal([{ follow_up: rowFollow({ no_terms_minor: 7, d0_30: 3 }) }, { follow_up: rowFollow({ no_terms_minor: 5 }) }]);
    assert.deepStrictEqual([total.no_terms_minor, total.terms, total.worst, total.d0_30], [12, 'not_set', 'd0_30', 3]);
    assert.strictEqual(Object.keys(total).filter((key) => key === 'no_terms_minor').length, 1);
  });
  await t('sumNeeds: same object as the old body (a row with needs.bills = 0 adds no party; null, empty and missing needs add nothing; empty and null input)', () => {
    assert.deepStrictEqual(Needs.sumNeeds(NEEDS_ROWS), oldSumNeeds(NEEDS_ROWS));
    assert.deepStrictEqual(Needs.sumNeeds([]), oldSumNeeds([]));
    assert.deepStrictEqual(Needs.sumNeeds(null), oldSumNeeds(null));
    assert.strictEqual(Needs.sumNeeds(NEEDS_ROWS).parties, 3);
    assert.strictEqual(Needs.sumNeeds(NEEDS_ROWS).overdue_minor, 1950);
  });
  await t('partyNeeds: the per-party rows and overdue_minor equal the old loop on overdue, not overdue, fallback, zero, negative, no-terms (ACC-412), disputed and due-today bills', () => {
    assert.deepStrictEqual(asObject(newByParty(BILLS, Needs.overdueByParty)), asObject(oldByParty(BILLS)));
    const mine = Needs.overdueByParty(BILLS, BILLS.map((bill) => Needs.reasonsOf(bill)));
    assert.deepStrictEqual(asObject(mine), { p1: 1000, p2: 800, p3: 300, p4: 400 });
    assert.ok(Needs.reasonsOf(BILLS[5]).includes('no_terms') && Needs.reasonsOf(BILLS[5]).includes('overdue'), 'the no-terms payable carries both reasons');
    assert.deepStrictEqual(Needs.reasonsOf(BILLS[8]), [], 'due today is not overdue');
  });
  await t('over-60 pair: addKeys equals the old hand add on a filled bucket, and a missing key is 0 where the old body gave NaN (the engine always fills the buckets)', () => {
    const bucket = { d61_90: 250, d90_plus: 40, d0_30: 9 };
    assert.strictEqual(Keyed.addKeys(bucket, ['d61_90', 'd90_plus']), oldOver(bucket));
    assert.strictEqual(Keyed.addKeys({ d61_90: 5 }, ['d61_90', 'd90_plus']), 5);
    assert.ok(Number.isNaN(oldOver({ d61_90: 5 })), 'the old body gave NaN');
    assert.strictEqual(Keyed.addKeys(null, ['d61_90', 'd90_plus']), 0);
  });
  await t('mutations: a dropped key, > changed to >=, and the owed gate removed each make the identity fail (the test bites)', () => {
    const droppedKey = (items, keys, pick) => Keyed.sumKeyed(items, keys.slice(0, -1), pick);
    const mutatedFollow = followRowsOf(() => ({ AGE_FOLLOWUP: KEYS.map((key) => [key]) }));
    assert.ok(identicalFollow(mutatedFollow.followTotal), 'the unmutated one is identical');
    assert.notDeepStrictEqual(droppedKey(FOLLOW_ROWS, KEYS, (row) => row && row.follow_up), Keyed.sumKeyed(FOLLOW_ROWS, KEYS, (row) => row && row.follow_up));
    const gateOff = (bills, lists) => { const out = new Map(); bills.forEach((bill, at) => { if (bill.overdue || (lists[at] || []).includes('overdue')) out.set(String(bill.party), (out.get(String(bill.party)) || 0) + Number(bill.owed_minor)); }); return out; };
    assert.notDeepStrictEqual(asObject(newByParty(BILLS, gateOff)), asObject(oldByParty(BILLS)), 'without the owed gate (reasonsOf) the zero and negative rows move the number');
    const geOne = (bills, lists) => { const out = new Map(); bills.forEach((bill, at) => { if ((lists[at] || []).includes('overdue') || Number(bill.days_overdue) >= 0) out.set(String(bill.party), (out.get(String(bill.party)) || 0) + Number(bill.owed_minor)); }); return out; };
    assert.notDeepStrictEqual(asObject(newByParty(BILLS, geOne)), asObject(oldByParty(BILLS)), '>= 0 days would count a bill due today');
  });
  await t('cost-blind: after the fold a supplier row still loses the money of what is overdue and keeps the counts (dues-view blindDuesRow, W15-114/R4)', () => {
    const view = require('../lib/dues-view'), needs = Needs.sumNeeds(NEEDS_ROWS);
    const seen = view.blindDuesRow({ party_id: 'p9', side: 'supplier', balance_minor: -500, needs });
    assert.strictEqual(seen.needs.overdue_minor, null);
    assert.strictEqual(seen.needs.bills, needs.bills);
    assert.strictEqual(seen.needs.parties, needs.parties);
    assert.strictEqual(view.blindDuesRow({ party_id: 'p1', side: 'customer', needs }).needs.overdue_minor, 1950, 'a customer row is not purchase money');
  });
  await t('fail closed: a pick that throws makes the sum throw (never a half-made total); a non-object pick adds nothing; a non-finite value adds 0, never NaN', () => {
    assert.throws(() => Keyed.sumKeyed([1], ['a'], () => { throw new Error('unreadable'); }), /unreadable/);
    assert.deepStrictEqual(Keyed.sumKeyed([1, 2], ['a'], () => 'text'), { a: 0 });
    assert.deepStrictEqual(Keyed.sumKeyed([{ a: 'x' }, { a: undefined }, { a: 4 }], ['a'], (item) => item), { a: 4 });
  });
  await t('sources: the three folds ask the one fold / the one rule, and the old loops are gone from lib/ (one reader each)', () => {
    const fs = require('fs'), path = require('path'), code = (file) => fs.readFileSync(path.join(__dirname, '..', 'lib', file), 'utf8').split('\n').filter((line) => !/^\s*(\*|\/\*|\/\/)/.test(line)).join('\n');
    assert.ok(/sumKeyed\(/.test(code('books-follow-rows.js')) && !/total\[key\] \+=/.test(code('books-follow-rows.js')));
    assert.ok(/sumKeyed\(/.test(code('books-needs.js')) && /overdueByParty\(bills, lists\)/.test(code('books-needs.js')) && !/overdue_minor \+=/.test(code('books-needs.js')));
    assert.ok(/addKeys\(/.test(code('books-practice.js')) && !/d61_90 \+ /.test(code('books-practice.js')));
  });
  console.log('\n' + (fail ? '  FAILED ' + fail : '  passed ' + pass) + ' · ' + (pass + fail) + ' checks\n');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
