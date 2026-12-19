// @guard
// tests/settlement-gst-words-1219.test.cjs - SETTLEMENT-WORDS-1219: a moved-in entry whose GST sits against a bank line and a liability or equity ledger with no role (a loan, a payroll clearing account) is read as a settlement as before
// (its GST leaves the boxes) and the return NAMES it with its GST. Words only: no figure moves.
// Made-up fixture (AU, all A$, one GST ledger 2210 role gst_paid; imported ledgers carry NO role unless stated):
//   S1 Dr loan 100.00 · Dr GST 10.00 · Cr bank 110.00          named: GST 10.00
//   S2 Dr bank 55.00 · Cr clearing 50.00 · Cr GST 5.00          named: GST 5.00 (the other direction: counted as an amount, never netted)
//   T1 Dr GST 15.00 · Dr PAYG 30.00 · Cr bank 45.00             NOT named: the PAYG ledger has a role
//   T2 Dr loan 100.00 · Dr GST 10.00 · Cr equity 110.00         NOT named: no bank line
//   T3 Dr purchases 100.00 · Dr GST 10.00 · Cr bank 110.00      NOT named: an ordinary purchase, read into 1B
//   T4 Dr GST 7.00 · Cr card 7.00 (a role-less bank account that is a liability, is_money)   NOT named: the money line is not a "loose" ledger
//   K1 Dr ato-ledger 20.00 · Dr GST 2.00 · Cr bank 22.00        NAMED, a known false positive: an imported tax-office ledger with no role, paid from the bank (said in the PR)
// Expected: S1+S2 count 2, GST 15.00; with K1 count 3, 17.00; one sentence naming the amount; the 1B row (the purchase, 10.00) is identical with or without the named entries.
const assert = require('assert');
const Store = require('../lib/books-store');
const MovedIn = require('../lib/books-movedin-tax');
const AU = require('../lib/reg-au');
let n = 0;
const eq = (got, want, what) => { assert.deepStrictEqual(got, want, what + ' - got ' + JSON.stringify(got)); n++; };
const A = {
  bank: ['1100', 'bank', 'asset'], gst: ['2210', 'gst_paid', 'liability'], loan: ['2300', null, 'liability'], clearing: ['2310', null, 'liability'], payg: ['2220', 'payg_withholding_payable', 'liability'],
  equity: ['3000', null, 'equity'], purch: ['5000', null, 'expense'], ato: ['2400', null, 'liability'], card: ['2500', null, 'liability']
};
const L = (entry, key, dr, cr) => Object.assign({ entry_id: entry, code: A[key][0], role: A[key][1], nature: A[key][2], dr_minor: Math.round(dr * 100), cr_minor: Math.round(cr * 100) }, key === 'card' ? { is_money: true } : {});
const S = [L('S1', 'loan', 100, 0), L('S1', 'gst', 10, 0), L('S1', 'bank', 0, 110), L('S2', 'bank', 55, 0), L('S2', 'clearing', 0, 50), L('S2', 'gst', 0, 5)];
const T = [
  L('T1', 'gst', 15, 0), L('T1', 'payg', 30, 0), L('T1', 'bank', 0, 45),
  L('T2', 'loan', 100, 0), L('T2', 'gst', 10, 0), L('T2', 'equity', 0, 110),
  L('T3', 'purch', 100, 0), L('T3', 'gst', 10, 0), L('T3', 'bank', 0, 110),
  L('T4', 'gst', 7, 0), L('T4', 'card', 0, 7)
];
const K = [L('K1', 'ato', 20, 0), L('K1', 'gst', 2, 0), L('K1', 'bank', 0, 22)];
const handle = { query: async () => ({ rows: [{ tax_registration: { asked: {} } }] }) };
const run = async (lines) => {
  const real = Store.movedInLines; Store.movedInLines = async () => lines; Store.postedPurchaseLines = async () => [];
  const rows = [];
  try { const out = await MovedIn.relabel(handle, 'shop', { pack: AU, chart: [] }, '2025-10-01', '2025-12-31', rows); return { moved: out.moved_in, rows }; } finally { Store.movedInLines = real; }
};
const sentences = (moved) => moved.words.filter((text) => /liability or equity ledger with no class/.test(text));
const inputRow = (got) => got.rows.filter((row) => row.role === 'gst_paid').reduce((sum, row) => sum + row.dr_minor - row.cr_minor, 0);
(async () => {
  const kit = MovedIn.kitOf(AU), all = S.concat(T, K);
  eq(['S1', 'S2', 'T1', 'T2', 'T3', 'T4', 'K1'].map((id) => { const got = MovedIn.classify(all.filter((line) => line.entry_id === id), kit, false); return got.kind + (got.against ? '+against' : ''); }),
    ['settlement+against', 'settlement+against', 'settlement', 'settlement', 'input', 'settlement', 'settlement+against'], 'one definition: classify says settlement, and which of them moved money against a role-less ledger');
  const mixed = await run(S.concat(T));
  eq([mixed.moved.settlement_gst.count, mixed.moved.settlement_gst.tax_minor, mixed.moved.settled_n], [2, 1500, 5], 'two named (10.00 and 5.00, either direction), five settlements in all');
  eq(sentences(mixed.moved).length, 1, 'ONE sentence');
  assert.ok(/^2 moved-in entries pay or receive money against a liability or equity ledger with no class and carry GST \(A\$15\.00 in all\)\. That GST is left out of the boxes as a settlement; /.test(sentences(mixed.moved)[0]), sentences(mixed.moved)[0]); n++;
  eq(mixed.moved.needs_answer, false, 'it states and asks nothing: no answer door exists');
  const withK = await run(S.concat(T, K));
  eq([withK.moved.settlement_gst.count, withK.moved.settlement_gst.tax_minor], [3, 1700], 'the known false positive is named too (locked, said in the PR)');
  const one = await run(S.slice(0, 3));
  eq([one.moved.settlement_gst.count, /^1 moved-in entry pays or receives .* and carries GST \(A\$10\.00 in all\)/.test(sentences(one.moved)[0])], [1, true], 'one entry: singular words, GST 10.00');
  const none = await run(T);
  eq([none.moved.settlement_gst.count, none.moved.settlement_gst.tax_minor, none.moved.settled_n, sentences(none.moved).length], [0, 0, 3, 0], 'a PAYG payment, a bank-less journal, a card payment and a purchase: not named, no sentence');
  eq([inputRow(mixed), inputRow(withK), inputRow(none)], [1000, 1000, 1000], '1B reads the purchase only (10.00) whether the named entries are there or not: no figure moves');
  console.log('settlement-gst-words-1219: ' + n + ' checks passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
