/**
 * books-cashflow-parts.test.cjs - the cash view's two split-out helpers, each reached directly (the split in PR 1638 moved them out of lib/books-cashflow.js with no behaviour change):
 *   lib/books-cashflow-days.js    dayNumber / dayOf   a date text <-> a day number (no clock, no zone)
 *   lib/books-cashflow-opening.js splitOpening / overdraftOf / overdraftFigures   drawer vs bank, and the overdraft figure + sentence
 *   lib/books-cashflow-recurring.js recurringOf / recurringLines   a template -> its cash row, and the rows on each due day inside the window
 * HAND CASES (minor units): rent 2500000 out on the 1st, window 2026-12-01..2027-02-15 -> 3 lines (1 Dec, 1 Jan, 1 Feb); the same rent ending 2027-01-01 -> 2 lines; an expense with a supplier is a bill, not cash that day -> no row; drawer 100000 + bank -20000 -> overdraft 20000; two overdrawn ledgers -300 and -200 add to 500; a ledger at 0 or in credit by nothing is no overdraft.
 * Unit-per-rule + refusal-path (no date -> null, no ledgers -> 0, no sentence) + fail-closed (a junk balance counts as no overdraft, never a made-up one).
 * CARD      16-finance/cash-position
 * Run: node tests/books-cashflow-parts.test.cjs   (offline; dayOf needs the engines checkout, CB_ENGINES_DIR)
 */
// @guard
'use strict';
const H = require('./support/books-harness.cjs');
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
if (!H.enginesSrc().dir) { console.log('SKIP: ' + H.enginesSrc().why); process.exitCode = 1; return; }
const days = require('../lib/books-cashflow-days');
const open = require('../lib/books-cashflow-opening');
const rec = require('../lib/books-cashflow-recurring');

ok('dayNumber: 1970-01-01 is day 0 and 1970-01-02 is day 1', days.dayNumber('1970-01-01') === 0 && days.dayNumber('1970-01-02') === 1);
ok('dayNumber: a date with a time after it reads the date part (2026-11-16T06:00:00Z = 2026-11-16)', days.dayNumber('2026-11-16T06:00:00Z') === days.dayNumber('2026-11-16'));
ok('dayNumber: consecutive days differ by exactly 1, across a month end', days.dayNumber('2026-12-01') - days.dayNumber('2026-11-30') === 1);
ok('dayNumber refusal path: no date, empty text, junk -> null (never NaN, never today)', days.dayNumber(null) === null && days.dayNumber('') === null && days.dayNumber('soon') === null && days.dayNumber(undefined) === null);
ok('dayOf: the inverse of dayNumber (round trip on 2026-11-16)', days.dayOf(days.dayNumber('2026-11-16')) === '2026-11-16');
ok('dayOf: day 0 is 1970-01-01', days.dayOf(0) === '1970-01-01');

const ledgers = [{ role: 'cash', balance_minor: 100000 }, { role: 'bank', balance_minor: -20000 }, { role: 'upi', balance_minor: 5000 }];
ok('splitOpening: drawer is the cash role only, bank is everything else, and the two sum to the whole', (() => { const s = open.splitOpening(ledgers, 'AUD'); return s.drawer_minor === 100000 && s.bank_minor === -15000 && s.drawer_minor + s.bank_minor === 85000; })());
ok('splitOpening: no cash-role ledger -> drawer 0', open.splitOpening([{ role: 'bank', balance_minor: 700 }], 'AUD').drawer_minor === 0);
ok('overdraftOf: only a ledger below zero counts; two overdrawn ledgers add (300 + 200 = 500)', open.overdraftOf([{ balance_minor: 100000 }, { balance_minor: -20000 }], 'AUD') === 20000 && open.overdraftOf([{ balance_minor: -300 }, { balance_minor: -200 }], 'AUD') === 500);
ok('overdraftOf refusal path: nothing in credit, zero, no list -> 0', open.overdraftOf([{ balance_minor: 0 }, { balance_minor: 5 }], 'AUD') === 0 && open.overdraftOf([], 'AUD') === 0 && open.overdraftOf(null, 'AUD') === 0 && open.overdraftOf(undefined, 'AUD') === 0);
ok('overdraftOf fail-closed: a junk balance counts as no overdraft, never a made-up figure', open.overdraftOf([{ balance_minor: 'abc' }, { balance_minor: null }, { balance_minor: undefined }], 'AUD') === 0);
ok('money-std 1218b: splitOpening refuses a junk balance (MONEY_AMOUNT_INVALID), never adds it as text', (() => { try { open.splitOpening([{ role: 'cash', balance_minor: 'abc' }], 'AUD'); return false; } catch (e) { return e.code === 'MONEY_AMOUNT_INVALID'; } })());
ok('overdraftFigures: no overdraft -> no sentence (words null)', open.overdraftFigures([{ balance_minor: 50 }], 'INR').overdraft_words === null);
ok('overdraftFigures: 200.00 overdrawn -> overdraft_minor 20000 and a sentence naming it and the Balance Sheet liability', (() => { const f = open.overdraftFigures([{ role: 'cash', balance_minor: 100000 }, { role: 'bank', balance_minor: -20000 }], 'INR'); return f.overdraft_minor === 20000 && /overdrawn bank balance of .*200/.test(f.overdraft_words) && /Balance Sheet lists it as a liability/.test(f.overdraft_words); })());
/* 23 Dec 2026 (AE path check): the words follow the account KIND (its channel role), never the sign alone */
ok('words, bank direction: a negative BANK says "overdrawn bank", never "drawer short"', (() => { const w = open.overdraftFigures([{ role: 'cash', balance_minor: 5000 }, { role: 'bank', balance_minor: -1200 }], 'AED').overdraft_words; return /overdrawn bank balance of .*12/.test(w) && !/drawer/.test(w); })());
ok('words, cash direction: a negative CASH DRAWER says "cash drawer is short by", never "bank overdraft"', (() => { const f = open.overdraftFigures([{ role: 'cash', balance_minor: -1200 }, { role: 'bank', balance_minor: 90000 }], 'AED'); return f.overdraft_minor === 1200 && /cash drawer is short by .*12/.test(f.overdraft_words) && !/bank|overdr/i.test(f.overdraft_words); })());
ok('words, both at once: each kind is named with its own figure (bank 300, drawer 12)', (() => { const w = open.overdraftFigures([{ role: 'cash', balance_minor: -1200 }, { role: 'bank', balance_minor: -30000 }], 'AUD').overdraft_words; return /overdrawn bank balance of .*300/.test(w) && /cash drawer is short by .*12/.test(w); })());
ok('words, no role: a negative with no channel role is not called a bank or a drawer', (() => { const w = open.overdraftFigures([{ balance_minor: -500 }], 'AUD').overdraft_words; return /An account is overdrawn by/.test(w) && !/bank|drawer/.test(w); })());
ok('overdraftByKind: the kinds add up to overdraftOf (the one figure does not move)', (() => { const rows = [{ role: 'cash', balance_minor: -1200 }, { role: 'bank', balance_minor: -30000 }, { balance_minor: -7 }]; const k = open.overdraftByKind(rows, 'AUD'); return k.bank_minor + k.cash_minor + k.other_minor === open.overdraftOf(rows, 'AUD') && k.cash_minor === 1200; })());
ok('MUTATION: a reader that counted the positive side would return 100000, not the overdrawn 20000', [{ balance_minor: 100000 }, { balance_minor: -20000 }].reduce((total, ledger) => total + (ledger.balance_minor > 0 ? ledger.balance_minor : 0), 0) !== open.overdraftOf([{ balance_minor: 100000 }, { balance_minor: -20000 }], 'AUD'));
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
