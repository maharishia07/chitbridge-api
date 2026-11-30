/**
 * walkac-claim-cap.test.cjs - BAS finding 3 (AU R5, 28 Nov 2026), replacing the AC-F-04 clamp: the credit with no tax invoice that a return carries is NEVER cut to the box.
 * The box is net of ALL purchase returns; the at-risk figure is unsupportedIn's own (gross less returns linked to those purchases). unsupportedInput must carry it unchanged.
 * Hand (AU Q1): flagged 60.00 + 15.00 = 75.00 at risk; a 30.00 return on another purchase makes 1B 45.00 · filed net 246.50 -> to pay if unclaimed 246.50 + 75.00 = 321.50 (not 291.50).
 * Hand (AE VAT201): 35.00 at risk, Box 13 = 30.00 after a 5.00 note on another purchase -> 35.00 carried, to pay if unclaimed filed + 35.00.
 * Undo = the clamp back in books-period-taxed -> the first two lines fail. Real netting is tested in drift7-bas-claim-tie.test.cjs.
 * Run: node tests/walkac-claim-cap.test.cjs
 * CARD      14-accounting/ledger-accounts-day-book-entries-reverse
 */
'use strict';
const Ev = require('../lib/books-evidence');
const T = require('../lib/books-period-taxed');
let pass = 0, fail = 0;
const eq = (name, got, want) => { if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + ' got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want)); } };
(async () => {
  const inputRoles = Ev.inputRoles;
  Ev.inputRoles = () => new Set(['input_vat']);
  const stub = (cur, tax, gross, returned) => { Ev.unsupportedIn = async () => ({ count: 2, tax_minor: tax, gross_minor: gross, returned_minor: returned, from: '2026-07-01', to: '2026-09-30', currency: cur }); };
  const ask = (cur, box) => ({ pack: {}, cur, period: { start: '2026-07-01', end: '2026-09-30' }, boxes: [{ code: '1B', roles: ['input_vat'], amount_minor: box }] });
  stub('AUD', 7500, 7500, 0);
  const a = await T.unsupportedInputWithNet(null, 'e', ask('AUD', 4500), 24650);
  eq('AU Q1: 75.00 at risk is carried whole beside a 45.00 box', [a.tax_minor, a.box], [7500, '1B']);
  eq('AU Q1: to pay if unclaimed = 246.50 + 75.00 = 321.50', a.net_if_unclaimed_minor, 32150);
  stub('AED', 3500, 3500, 0);
  const b = await T.unsupportedInputWithNet(null, 'e', ask('AED', 3000), 10000);
  eq('AE: 35.00 at risk beside a 30.00 box 13 is carried whole, to pay if unclaimed 100.00 + 35.00', [b.tax_minor, b.net_if_unclaimed_minor], [3500, 13500]);
  stub('AUD', 4500, 7500, 3000);
  const c = await T.unsupportedInput(null, 'e', ask('AUD', 4500));
  eq('a linked return already inside the figure: carried as given', [c.tax_minor, c.gross_minor, c.returned_minor], [4500, 7500, 3000]);
  Ev.inputRoles = inputRoles;
  console.log('\n' + (fail ? '  x ' + fail + ' failed' : '  ok ' + pass + ' passed') + '\n');
  process.exit(fail ? 1 : 0);
})();
