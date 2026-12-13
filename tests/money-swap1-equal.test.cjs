/**
 * money-swap1-equal.test.cjs - MONEY-STD api swap, batch 1: the answers of ten money sites are EQUAL before and after each moved onto the money door (lib/books-money-ops).
 * The "before" answers (tests/fixtures/money-swap1-before.json) were recorded from the OLD code (develop 7db3b1f10) by `node tests/money-swap1-equal.test.cjs --record`, BEFORE any edit.
 * Each case below feeds hand-made rows to the module and compares the whole answer with that file, so a swap that changed a figure fails here; the source pins fail when a raw sum or
 * difference creeps back into a swapped line.
 *   netOpen (books-engines 333 · 378)         two parties: a bill part-covered by a receipt on account, and a receipt larger than the bill (the rest stays an advance)
 *   project (books-cashflow 112)              the cash view with a held cheque covering part of a bill (a left over, and a bill the cheque covers whole)
 *   settledOf · returnReading (books-period-taxed 34 35 58 70)   set-off and payment rows summed per ledger code; the return's tie
 *   itemsOf (books-suspense 70)               a park cleared in part, in full, and an open one
 *   chequeLines (home-facts-finance 72)       the cheque total on the Finance card
 *   periodDue paid-PAYG sum (books-remit-heads 90)  covered by the source pin only (it reads the store)
 * CARD      16-finance/cash-position
 * Run: node tests/money-swap1-equal.test.cjs   (offline; needs the engines checkout, CB_ENGINES_DIR)
 */
// @guard
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const H = require('./support/books-harness.cjs');
const FIXTURE = path.join(__dirname, 'fixtures', 'money-swap1-before.json');
const RECORD = process.argv.includes('--record') || process.env.MONEY_SWAP_RECORD === '1';
if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }

const OWNER_A = '77777777-7777-4777-8777-777777777777', OWNER_B = '88888888-8888-4888-8888-888888888888';
let seq = 0;
const row = (o) => Object.assign({ item_id: 'i-' + (++seq), party: OWNER_A, side: 'receivable', currency: 'INR', kind: undefined, status: undefined }, o);
const ITEMS = [
  row({ ref_kind: 'bill', kind: 'sale', ref: 'bill:a-1', against_ref: 'bill:a-1', amount_minor: 837000, date: '2026-10-09', due_date: '2026-10-24' }),
  row({ ref_kind: 'advance', kind: 'payment', ref: 'pay:a-1', against_ref: 'pay:a-1', amount_minor: -388000, date: '2026-10-10' }),
  row({ ref_kind: 'allocation', kind: 'payment', ref: 'pay:a-1', against_ref: 'bill:a-1', amount_minor: -388000, date: '2026-10-10' }),
  row({ ref_kind: 'allocation', kind: 'payment', ref: 'pay:a-1', against_ref: 'pay:a-1', amount_minor: 388000, date: '2026-10-10' }),
  row({ ref_kind: 'advance', kind: 'payment', ref: 'pay:a-2', against_ref: 'pay:a-2', amount_minor: -400000, date: '2026-10-12' }),
  row({ party: OWNER_B, ref_kind: 'bill', kind: 'sale', ref: 'bill:b-1', against_ref: 'bill:b-1', amount_minor: 100000, date: '2026-10-05', due_date: '2026-10-20' }),
  row({ party: OWNER_B, ref_kind: 'advance', kind: 'payment', ref: 'pay:b-1', against_ref: 'pay:b-1', amount_minor: -150000, date: '2026-10-08' })
];
const CHEQUES = [{ direction: 'in', payment_id: 'chq-1', party_id: OWNER_B, amount_minor: 30000, date: '2026-10-20', cheque_no: '0001', cheque_date: '2026-10-26' }];
const NAMES = new Map([[OWNER_A, { name: 'Venkat Traders', party_no: 'P-00007' }], [OWNER_B, { name: 'Lakshmi Stores', party_no: 'P-00008' }]]);
const PACK = { currency: 'INR', returns: { id: 'gstr3b' } };
const TAX_ROWS = [
  { entry_id: 'e1', code: '2210', dr_minor: '120000', cr_minor: 0 }, { entry_id: 'e1', code: '2210', dr_minor: 0, cr_minor: '45000' },
  { entry_id: 'e2', code: '2220', dr_minor: 5000, cr_minor: null }, { entry_id: 'e3', code: '2210', dr_minor: 7, cr_minor: 0 }
];
const MOVED = { rows: [{ code: '2210', role: 'gst_out', name: 'GST payable', dr_minor: 10000, cr_minor: 50000 }, { code: '2210', role: 'gst_out', name: 'GST payable', dr_minor: 0, cr_minor: 25000, for: 'taxed' }] };
const SUSPENSE_ROWS = [
  { entry_no: 'J-1', posting_date: '2026-11-01', source_ref: 'manual:bank:x-1', reverses_no: null, signed_minor: 50000, narration: 'unknown credit', other_accounts: [] },
  { entry_no: 'J-2', posting_date: '2026-11-03', source_ref: 'manual:suspense-clear:J-1:1', reverses_no: null, signed_minor: -20000, narration: 'part clear', other_accounts: [] },
  { entry_no: 'J-3', posting_date: '2026-11-02', source_ref: 'manual:bank:x-2', reverses_no: null, signed_minor: -30000, narration: 'unknown debit', other_accounts: [] },
  { entry_no: 'J-4', posting_date: '2026-11-04', source_ref: 'manual:suspense-clear:J-3:1', reverses_no: null, signed_minor: 30000, narration: 'full clear', other_accounts: [] },
  { entry_no: 'J-5', posting_date: '2026-11-05', source_ref: 'manual:bank:x-3', reverses_no: null, signed_minor: 700, narration: 'small', other_accounts: [] }
];
const HELPERS = { plural: (n, w) => n + ' ' + w, toNumber: (v) => Number(v) || 0 };
const DUE_LIST = [{ amount: 12500 }, { amount: '3500' }, { amount: null }, { amount: 100 }];

/** the outcome of a call: its answer, or the code it threw (a refusal is an outcome, not a crash) */
async function outcome(run) {
  try { return { value: await run() }; } catch (e) { return { threw: e.code || String(e.message).slice(0, 60) }; }
}
/** hostile inputs, recorded from the OLD code: a figure missing from a tax row, a fraction, a ledger movement that is not a number, a suspense park whose figure is not a number */
async function hostile(Taxed, Store) {
  const bad = {};
  const reading = (movement) => () => Taxed.returnReading({}, 'e', { pack: PACK }, { code: '2210', role: 'gst_out' }, '2026-10-01', '2026-10-31', movement);
  Store.taxEntryLines = async () => [{ entry_id: 'e1', code: '2210', dr_minor: undefined, cr_minor: 0 }, { entry_id: 'e2', code: '2210', dr_minor: null, cr_minor: 5 }];
  bad.settledMissingFigure = await outcome(() => Taxed.settledOf({}, 'e', PACK, '2026-10-01', '2026-10-31'));
  Store.taxEntryLines = async () => [{ entry_id: 'e1', code: '2210', dr_minor: 1.5, cr_minor: 0 }];
  bad.settledFraction = await outcome(() => Taxed.settledOf({}, 'e', PACK, '2026-10-01', '2026-10-31'));
  Store.taxEntryLines = async () => TAX_ROWS; /* the readings below are about the movement, not the tax rows */
  bad.readingNoMovement = await outcome(reading(undefined));
  bad.readingNaNMovement = await outcome(reading(NaN));
  bad.suspenseNaNFigure = await outcome(() => require('../lib/books-suspense').itemsOf([Object.assign({}, SUSPENSE_ROWS[0], { signed_minor: NaN })], '2026-11-10', 'INR'));
  bad.chequeJunkAmounts = await outcome(() => require('../lib/home-facts-finance').chequeLines({ toCollect: 0, toPay: 0, remind: { on: true } }, { dueList: [{ amount: 'abc' }, { amount: undefined }, { amount: 250 }], late: [], next: null, held: [] }, 'INR', HELPERS));
  return bad;
}


/** every answer the swapped sites give, as plain JSON (a Set becomes a list) */
async function answers() {
  const { E, store } = H.load();
  const CF = require('../lib/books-cashflow');
  const out = {};
  const nb = E.netOpen(ITEMS);
  out.netOpen = { by_ref: nb.by_ref, unapplied_by_party: nb.unapplied_by_party };
  const base = { asOf: '2026-10-24', days: 7, currency: 'INR', opening: [{ role: 'cash', code: '1400', name: 'Cash', balance_minor: 701000 }, { role: 'bank', code: '1410', name: 'Bank', balance_minor: -20000 }], receivable_items: ITEMS, payable_items: [], cheques: CHEQUES, promises: [], gst: null, names: NAMES, customerDaysOf: () => null, supplierDaysOf: () => null };
  out.project = JSON.parse(JSON.stringify(CF.project(base), (key, value) => (value instanceof Set ? Array.from(value) : value)));
  const Taxed = require('../lib/books-period-taxed');
  const Store = require('../lib/books-store');
  Store.taxEntryLines = async () => TAX_ROWS;
  const settled = await Taxed.settledOf({}, 'e', PACK, '2026-10-01', '2026-10-31');
  out.settledOf = { byCode: settled.byCode, entries: settled.entries };
  const Period = require('../lib/books-period');
  Period.movementsBetween = async () => MOVED;
  out.returnReading = await Taxed.returnReading({}, 'e', { pack: PACK }, { code: '2210', role: 'gst_out' }, '2026-10-01', '2026-10-31', 15000);
  out.returnReadingTie = await Taxed.returnReading({}, 'e', { pack: PACK }, { code: '2210', role: 'gst_out' }, '2026-10-01', '2026-10-31', 0);
  out.itemsOf = require('../lib/books-suspense').itemsOf(SUSPENSE_ROWS, '2026-11-10', 'INR');
  out.chequeLines = require('../lib/home-facts-finance').chequeLines({ toCollect: 35000, toPay: 0, remind: { on: true } }, { dueList: DUE_LIST, late: [{}], next: null, held: [] }, 'INR', HELPERS);
  out.hostile = await hostile(Taxed, Store);
  void store;
  return JSON.parse(JSON.stringify(out));
}

const PINS = [
  ['lib/books-engines.js', /MoneyOps\.sumMinor\(group\.credits, currency/, /group\.credits\.reduce\(\(total, credit\) => total \+/],
  ['lib/books-engines.js', /MoneyOps\.diffMinor\(bill\.outstanding_minor, covered, currency\)/, /outstanding_minor: bill\.outstanding_minor - covered/],
  ['lib/books-cashflow.js', /moneyOps\.diffMinor\(bill\.outstanding_minor, cover\[ref\] \|\| 0, x\.currency\)/, /const left = bill\.outstanding_minor - \(cover/],
  ['lib/books-period-taxed.js', /MoneyOps\.addMinor\(sums\.dr, Number\(line\.dr_minor\), pack\.currency\)/, /sums\.dr \+= /],
  ['lib/books-period-taxed.js', /MoneyOps\.addMinor\(sums\.cr, Number\(line\.cr_minor\), pack\.currency\)/, /sums\.cr \+= /],
  ['lib/books-period-taxed.js', /leftOutMinor = MoneyOps\.diffMinor\(mine\.dr, mine\.cr, ctx\.pack\.currency\)/, /leftOutMinor = mine\.dr - mine\.cr/],
  ['lib/books-period-taxed.js', /MoneyOps\.diffMinor\(ledgerMinor, leftOutMinor, currency\) === returnMinor/, /ledgerMinor - leftOutMinor ===/],
  ['lib/books-remit-heads.js', /moneyOps\.sumMinor\(Object\.keys\(owed\), pack\.currency/, /Object\.keys\(owed\)\.reduce\(/],
  ['lib/books-remit-heads.js', /moneyOps\.addMinor\(answer\.payable_minor, total, pack\.currency\)/, /answer\.payable_minor \+ total/],
  ['lib/books-suspense.js', /MoneyOps\.diffMinor\(Math\.abs\(signed\), Math\.abs\(netMinor\), currency\)/, /Math\.abs\(signed\) - Math\.abs\(netMinor\)/],
  ['lib/home-facts-finance.js', /moneyOps\.sumMinor\(dueList, currency, \(item\) => helpers\.toNumber\(item\.amount\)\)/, /dueList\.reduce\(\(total, item\)/],
  ['lib/books-remit-heads.js', /moneyOps\.sumMinor\(remitHeadsOf\(pack\), pack\.currency, \(item\) => named\.output\[item\.head\] \|\| 0\)/, /remitHeadsOf\(pack\)\.reduce\(\(sum, item\)/]
];

(async () => {
  const now = await answers();
  if (RECORD) {
    const packed = require('zlib').gzipSync(JSON.stringify(now)).toString('base64');
    for (let at = 0; at < packed.length; at += 200) console.log('REC ' + packed.slice(at, at + 200));
    console.log('REC-END ' + Object.keys(now).length);
    return;
  }
  const before = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  let pass = 0, fail = 0;
  const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
  Object.keys(before).forEach((key) => {
    if (key === 'hostile') return; /* judged key by key below */
    let same = true;
    try { assert.deepStrictEqual(now[key], before[key]); } catch (_) { same = false; }
    ok(key + ': the answer equals the one recorded from the old code', same, same ? '' : JSON.stringify(now[key]).slice(0, 400));
  });
  const REFUSES_NOW = ['settledMissingFigure', 'settledFraction'];
  Object.keys(before.hostile).forEach((key) => {
    if (REFUSES_NOW.includes(key)) ok('hostile ' + key + ': the old code gave a made-up figure, the new one REFUSES by name (MONEY_AMOUNT_INVALID)', now.hostile[key].threw === 'MONEY_AMOUNT_INVALID' && before.hostile[key].threw === undefined, JSON.stringify(now.hostile[key]).slice(0, 200));
    else ok('hostile ' + key + ': same outcome as the old code', JSON.stringify(now.hostile[key]) === JSON.stringify(before.hostile[key]), JSON.stringify(now.hostile[key]).slice(0, 200));
  });
  ok('the netOpen fixture is not vacuous: two bills, one advance left on account', Object.keys(before.netOpen.by_ref).length === 2 && Object.keys(before.netOpen.unapplied_by_party).length >= 1, JSON.stringify(before.netOpen));
  const root = path.join(__dirname, '..');
  PINS.forEach(([file, wantSrc, oldSrc]) => {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    ok(file + ': ' + String(wantSrc).slice(1, 60) + ' - on the door, the raw arithmetic is gone', wantSrc.test(src) && !oldSrc.test(src));
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('ERROR ' + (e.stack || e)); process.exitCode = 1; });
