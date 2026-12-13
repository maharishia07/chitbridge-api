/**
 * money-swap2-equal.test.cjs - MONEY-STD api swap, batch 2: the answers of ten money sites are EQUAL before and after each moved onto the money door (lib/books-money-ops).
 * The "before" answers (tests/fixtures/money-swap2-before.json) are recorded from the OLD code (develop 7db3b1f10) by `node tests/money-swap2-equal.test.cjs --record`, BEFORE any edit.
 * Each case feeds hand-made rows to the module and compares the whole answer with that file, so a swap that changed a figure fails here; the source pins fail when a raw sum or
 * difference creeps back into a swapped line. Hostile cases (a figure missing, a fraction, text) are recorded from the old code too; the verdict on each is stated below.
 *   paidSinceClose · subtractPaidSince (books-period-carried 19 37 38 41)   a closed period's payments since the close, per head, forward and reverse charge
 *   adjust (books-credit-waits 218 225)        a waiting purchase leaving its period, a claimed one coming in, a return against a waiting purchase
 *   suspenseNote (move-in 1907)                the Suspense sentence with both control balances clearing
 *   excessWarning (books 853)                  a payment larger than what is open
 *   overlayBooks (till-summary 180)            the Trend month made of the days the books answered
 *   adviceBody (books-payment-advice 113)      the advance left on account after the bills a payment settled
 * CARD      14-accounting/README
 * Run: node tests/money-swap2-equal.test.cjs   (offline; needs the engines checkout, CB_ENGINES_DIR)
 */
// @guard
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const H = require('./support/books-harness.cjs');
const FIXTURE = path.join(__dirname, 'fixtures', 'money-swap2-before.json');
const RECORD = process.argv.includes('--record') || process.env.MONEY_SWAP_RECORD === '1';
if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }

const PACK = { id: 'AU', currency: 'AUD', taxLedgers: { gst: { input: 'gst_paid', output: 'gst_collected' } }, asset_classes: [], returns: { creditWaits: { waiting_role: 'gst_paid_waiting' } } };
const HEADS = [{ head: 'gst', output: 'gst_out', rcm: 'gst_rcm' }, { head: 'cess', output: 'cess_out' }];
const minorMap = (map, names, suffix) => names.reduce((out, name) => Object.assign(out, { [name + suffix]: map[name] || 0 }), {});
const carriedOf = () => require('../lib/books-period-carried')({ headsOf: () => HEADS, rcmHeadsOf: () => ['gst'], minorMap });

const LINES = [
  { entry_id: 'e1', code: '5000', account_role: 'purchases', account_name: 'Purchases', dr_minor: 15000, cr_minor: 0, tax_rate: 10 },
  { entry_id: 'e1', code: '2310', account_role: 'gst_paid', account_name: 'GST paid', dr_minor: 1500, cr_minor: 0, tax_rate: 10 },
  { entry_id: 'e1', code: '2000', account_role: 'payables', account_name: 'Creditors', dr_minor: 0, cr_minor: 16500 }
];
const RETURN_LINES = [{ entry_id: 'r1', code: '2310', account_role: 'gst_paid', account_name: 'GST paid', dr_minor: 0, cr_minor: 400, tax_rate: 10 }];
const entryOf = (over) => Object.assign({ id: 'e1', posting: '2026-08-10', own: 'BAS:2026-Q1', tax_minor: 1500, lines: LINES, held: null, claimed_in: null, claimed_end: null, state: 'waiting', as_booked: false }, over);
const rowsOf = () => [{ code: '5000', role: 'purchases', dr_minor: 15000, cr_minor: 0 }, { code: '2310', role: 'gst_paid', dr_minor: 1500, cr_minor: 400 }];
const Q1 = { key: 'BAS:2026-Q1', start: '2026-07-01', end: '2026-09-30' }, Q2 = { key: 'BAS:2026-Q2', start: '2026-10-01', end: '2026-12-31' };
const withReturn = (over) => entryOf(Object.assign({ pair: [{ posting: '2026-09-02', lines: RETURN_LINES }] }, over));
const NOTE_PLAN = { control: { debtors_minor: 440000, creditors_minor: -220000 }, rows: [{ what: 'Unknown Ledger', data: { unmoved_minor: 350000 } }, { what: 'Cash', data: {} }] };
const DAY_ROWS = [{ day: '2026-03-02', sold: { minor: 118000, currency: 'AUD' }, taken: { minor: 100000, currency: 'AUD' }, bills: 3 }, { day: '2026-03-09', sold: { minor: 50000, currency: 'AUD' }, taken: { minor: 50000, currency: 'AUD' }, bills: 1 }, { day: '2026-03-16', sold: { minor: 7, currency: 'AUD' }, taken: { minor: 7, currency: 'AUD' }, bills: 1 }];
const SHOP = { fyStart: 4, currency: 'AUD' };
const NOW = Date.parse('2026-03-20T00:00:00Z');
const PAYMENT = { payment_id: 'p1', direction: 'in', currency: 'AUD', amount_minor: 50000, mode: 'upi', received_at: '2026-11-04T05:00:00Z' };
const CONTEXT = { me: 'Shop', party: { name: 'Bob' }, settled: [{ amount_minor: 30000, against_ref: 'bill:1' }, { amount_minor: 0, against_ref: 'bill:2' }], entry_no: 'R-1' };

/** the outcome of a call: its answer, or the code it threw (a refusal is an outcome, not a crash) */
function outcome(run) {
  try { return { value: JSON.parse(JSON.stringify(run())) }; } catch (e) { return { threw: e.code || String(e.message).slice(0, 60) }; }
}
const overlayOf = (days) => outcome(() => require('../lib/till-summary').overlayBooks([], 'month', { state: 'read', days, first: '2026-03-02' }, SHOP, NOW).map((x) => x.totals.gross));

/** every answer the swapped sites give, as plain JSON */
function answers() {
  const out = {};
  const Carried = carriedOf();
  out.paidSinceClose = outcome(() => Carried.paidSinceClose(PACK, [{ role: 'gst_out', dr_minor: 100 }, { role: 'gst_out', dr_minor: 50 }, { role: 'gst_rcm', dr_minor: 7 }, { role: 'cess_out', dr_minor: 3 }]));
  const subtract = (stillToPay, since, sinceRcm, stored) => () => {
    const answer = { still_to_pay_minor: stillToPay, rcm_minor: { gst: 20 } };
    Carried.subtractPaidSince(answer, PACK, stored || { paid_rcm: { gst: 5 } }, since, sinceRcm);
    return answer;
  };
  out.subtractPaidSince = outcome(subtract({ gst_minor: 200, cess_minor: 2 }, { gst: 150, cess: 3 }, { gst: 7 }));
  out.subtractNothingPaid = outcome(subtract({ gst_minor: 200 }, {}, {}));
  out.subtractOverpaid = outcome(subtract({ gst_minor: 100, cess_minor: 9 }, { gst: 400, cess: 9 }, { gst: 90 }, { paid_rcm: {} }));
  out.subtractNoStill = outcome(subtract({}, { gst: 10 }, {}));
  const Waits = require('../lib/books-credit-waits');
  out.adjustWaiting = outcome(() => Waits.adjust(rowsOf(), { entries: [entryOf()] }, Q1, { pack: PACK }));
  out.adjustClaimedLater = outcome(() => Waits.adjust([], { entries: [entryOf({ claimed_in: 'BAS:2026-Q2', state: 'claimed' })] }, Q2, { pack: PACK }));
  out.adjustEarlierClaimedHere = outcome(() => Waits.adjust(rowsOf(), { entries: [entryOf({ claimed_in: 'BAS:2026-Q2', state: 'claimed' })] }, Q1, { pack: PACK }));
  out.adjustReturnAgainstWaiting = outcome(() => Waits.adjust(rowsOf(), { entries: [withReturn()] }, Q1, { pack: PACK }));
  const MI = require('../lib/move-in');
  out.suspenseNote = outcome(() => [MI.suspenseNote(-570000, NOTE_PLAN, 'AUD', false), MI.suspenseNote(-570000, NOTE_PLAN, 'AUD', true), MI.suspenseNote(0, { control: { debtors_minor: 100, creditors_minor: -100 }, rows: [] }, 'AUD', false), MI.suspenseNote(0, { control: { debtors_minor: 0, creditors_minor: 0 }, rows: [] }, 'AUD', false)]);
  const Books = require('../lib/books');
  out.excessWarning = outcome(() => [Books.excessWarning(80000, 50000, 'AUD', 'in', 'Bob'), Books.excessWarning(80001, 0, 'AUD', 'out', 'Acme')]);
  out.overlayBooks = overlayOf(DAY_ROWS);
  const Advice = require('../lib/books-payment-advice');
  out.adviceBody = outcome(() => Advice.adviceBody(PAYMENT, CONTEXT));
  out.adviceBodyOnAccountGiven = outcome(() => Advice.adviceBody(PAYMENT, Object.assign({}, CONTEXT, { on_account_minor: 12000 })));
  out.adviceBodyOverApplied = outcome(() => Advice.adviceBody(Object.assign({}, PAYMENT, { amount_minor: 20000 }), CONTEXT));
  out.hostile = {
    paidFractionRow: outcome(() => carriedOf().paidSinceClose(PACK, [{ role: 'gst_out', dr_minor: 1.5 }])),
    paidMissingRow: outcome(() => carriedOf().paidSinceClose(PACK, [{ role: 'gst_out', dr_minor: undefined }])),
    paidNaNRow: outcome(() => carriedOf().paidSinceClose(PACK, [{ role: 'gst_out', dr_minor: NaN }])),
    paidTextRow: outcome(() => carriedOf().paidSinceClose(PACK, [{ role: 'gst_out', dr_minor: 'abc' }])),
    subtractFraction: outcome(subtract({ gst_minor: 200.5 }, { gst: 10 }, {})),
    subtractTextStill: outcome(subtract({ gst_minor: 'abc' }, { gst: 10 }, {})),
    adjustMissingRowFigure: outcome(() => Waits.adjust([{ code: '2310', role: 'gst_paid', dr_minor: undefined, cr_minor: 0 }, { code: '5000', role: 'purchases', dr_minor: 1, cr_minor: 0 }], { entries: [entryOf()] }, Q1, { pack: PACK })),
    adjustFractionLine: outcome(() => Waits.adjust(rowsOf(), { entries: [entryOf({ lines: [Object.assign({}, LINES[1], { dr_minor: 10.5 })] })] }, Q1, { pack: PACK })),
    adjustMissingCr: outcome(() => Waits.adjust([{ code: '2310', role: 'gst_paid', dr_minor: 0, cr_minor: undefined }], { entries: [withReturn()] }, Q1, { pack: PACK })),
    noteControlMissing: outcome(() => MI.suspenseNote(-100, { control: { debtors_minor: undefined, creditors_minor: -50 }, rows: [] }, 'AUD', false)),
    noteControlFraction: outcome(() => MI.suspenseNote(-100, { control: { debtors_minor: 10.5, creditors_minor: 0 }, rows: [] }, 'AUD', false)),
    excessNaNAmount: outcome(() => Books.excessWarning(NaN, 50000, 'AUD', 'in', 'Bob')),
    excessMissingOpen: outcome(() => Books.excessWarning(80000, undefined, 'AUD', 'in', 'Bob')),
    excessTextOpen: outcome(() => Books.excessWarning(80000, 'abc', 'AUD', 'in', 'Bob')),
    overlayFractionDay: overlayOf([Object.assign({}, DAY_ROWS[0], { sold: { minor: 100.5, currency: 'AUD' } })]),
    overlayTextDay: overlayOf([Object.assign({}, DAY_ROWS[0], { sold: { minor: 'abc', currency: 'AUD' } })]),
    adviceNoAmount: outcome(() => Advice.adviceBody(Object.assign({}, PAYMENT, { amount_minor: undefined }), CONTEXT)),
    adviceNullAmount: outcome(() => Advice.adviceBody(Object.assign({}, PAYMENT, { amount_minor: null }), CONTEXT)),
    adviceFractionAmount: outcome(() => Advice.adviceBody(Object.assign({}, PAYMENT, { amount_minor: 50000.5 }), CONTEXT))
  };
  return JSON.parse(JSON.stringify(out));
}

const REFUSES_NOW = ['paidFractionRow', 'paidNaNRow', 'paidTextRow', 'subtractFraction', 'subtractTextStill', 'adjustFractionLine', 'noteControlFraction', 'excessNaNAmount', 'excessTextOpen', 'overlayFractionDay', 'overlayTextDay', 'adviceFractionAmount'];
const BLANK_ZERO_NOW = ['paidMissingRow', 'adjustMissingRowFigure', 'adjustMissingCr', 'noteControlMissing', 'excessMissingOpen', 'adviceNoAmount'];
const PINS = [
  ['lib/books-period-carried.js', /moneyOps\.addMinor\(bucket\[x\.head\] \|\| 0, payRow\.dr_minor, pack\.currency\)/, /\(bucket\[x\.head\] \|\| 0\) \+ payRow/],
  ['lib/books-period-carried.js', /Math\.max\(0, moneyOps\.diffMinor\(answer\.still_to_pay_minor\[head \+ '_minor'\] \|\| 0, since\[head\] \|\| 0, pack\.currency\)\)/, /\|\| 0\) - \(since\[head\] \|\| 0\)/],
  ['lib/books-period-carried.js', /total = moneyOps\.addMinor\(total, answer\.still_to_pay_minor\[head \+ '_minor'\], pack\.currency\)/, /total \+= answer\.still_to_pay_minor/],
  ['lib/books-period-carried.js', /total = moneyOps\.addMinor\(total, Math\.max\(0, moneyOps\.diffMinor\(/, /total \+= Math\.max\(0, \(\(answer\.rcm_minor/],
  ['lib/books-credit-waits.js', /row\.dr_minor = MoneyOps\.addMinor\(Number\(row\.dr_minor\), sign \* minor, ctx\.pack\.currency\)/, /row\.dr_minor = Number\(row\.dr_minor\) \+ sign/],
  ['lib/books-credit-waits.js', /row\.cr_minor = MoneyOps\.diffMinor\(Number\(row\.cr_minor\), minor, ctx\.pack\.currency\)/, /row\.cr_minor = Number\(row\.cr_minor\) - minor/],
  ['lib/move-in.js', /require\('\.\/books-money-ops'\)\.addMinor\(control\.debtors_minor, control\.creditors_minor, currency\)/, /control\.debtors_minor \+ control\.creditors_minor/],
  ['lib/books.js', /moneyOps\.diffMinor\(amount_minor, open_minor, currency\)/, /const over = amount_minor - open_minor/],
  ['lib/till-summary.js', /require\('\.\/books-money-ops'\)\.sumMinor\(days, shop\.currency, \(item\) => item\.sold\.minor\)/, /days\.reduce\(\(sum, item\) => sum \+ item\.sold\.minor/],
  ['lib/books-payment-advice.js', /moneyOps\.diffMinor\(payment\.amount_minor, applied, currency\)/, /payment\.amount_minor - applied/]
];

(async () => {
  const now = answers();
  if (RECORD) {
    const packed = require('zlib').gzipSync(JSON.stringify(now)).toString('base64');
    for (let at = 0; at < packed.length; at += 200) console.log('REC ' + packed.slice(at, at + 200));
    console.log('REC-END ' + Object.keys(now).length);
    process.exitCode = 3; /* a record run exits non-zero so sit-api-tests prints its lines */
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
    ok(key + ': the recorded answer is a real one, not a refusal', before[key].value !== undefined, JSON.stringify(before[key]).slice(0, 200));
  });
  /* hostile cases: where the old code made up a figure (a fraction, text, NaN) the door REFUSES by name (REFUSES_NOW); where a figure was missing the old code made NaN and this door
     reads blank as 0 (BLANK_ZERO_NOW; after the engines re-vendor blank is strict and refuses too); every other case keeps its old outcome */
  Object.keys(before.hostile).forEach((key) => {
    const was = before.hostile[key], is = now.hostile[key];
    if (REFUSES_NOW.includes(key)) ok('hostile ' + key + ': the old code gave a made-up figure, the new one REFUSES by name (MONEY_AMOUNT_INVALID)', is.threw === 'MONEY_AMOUNT_INVALID' && was.threw === undefined, JSON.stringify(is).slice(0, 200));
    else if (BLANK_ZERO_NOW.includes(key)) ok('hostile ' + key + ': a missing figure was NaN, it now reads 0 (answer differs, no refusal yet)', is.threw === undefined && JSON.stringify(is) !== JSON.stringify(was), JSON.stringify(is).slice(0, 200));
    else ok('hostile ' + key + ': same outcome as the old code', JSON.stringify(is) === JSON.stringify(was), JSON.stringify(is).slice(0, 200));
  });
  const root = path.join(__dirname, '..');
  PINS.forEach(([file, wantSrc, oldSrc]) => {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    ok(file + ': ' + String(wantSrc).slice(1, 60) + ' - on the door, the raw arithmetic is gone', wantSrc.test(src) && !oldSrc.test(src));
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})().catch((e) => { console.log('ERROR ' + (e.stack || e)); process.exitCode = 1; });
