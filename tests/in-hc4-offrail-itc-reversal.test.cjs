/**
 * in-hc4-offrail-itc-reversal.test.cjs — L1-HC4 (RED PROOF, offline): a purchase typed into the books (POST /api/books/events expense, no chit) posted in October and REVERSED in a LATER month
 * must be taken back in the later month's return. Today lib/offrail-itc.js reads only entries POSTED in the month and drops the reversal entry, so November shows nothing.
 * CONTRACT this guard pins (docs/critique/L1-HC4.md): the ONE month query answers rows { role, minor, back } per input role - `minor` the input tax of the month's own unreversed purchases
 * (as today), `back` the input tax of entries posted BEFORE the month that a reversal posted INSIDE the month took away (both minor-unit integers, both >= 0). The month's ledger carries `back`
 * as ONE credit-note row (expense_itc) so GSTR-3B 4(B)(2) and /api/tax/ledger read it; 4(A)(5) never shrinks.
 * HAND (IN, regular, 1,180.00 bought 12 Oct = 1,000.00 + IGST 180.00; reversed 15 Nov):
 *   H1 Nov  rows {igst minor 0, back 18000}   -> 4(B)(2) OTH iamt 180.00 · 4(A)(5) iamt 0 · 4 net iamt -180.00 · ledger itc.igst -180
 *   H2 Oct  rows {igst minor 18000, back 0}    -> 4(A)(5) 180.00 · no 4(B) row (October as filed) - GREEN today and after
 *   H3 two heads: CGST 90.00 + SGST 90.00 taken back -> 4(B)(2) camt 90 samt 90, net camt -90 samt -90
 *   H4 net negative month: Nov bought 50.00 IGST and the reversal takes back 180.00 -> 4(A)(5) 50.00 · 4(B)(2) 180.00 · net -130.00
 *   H5 same-month reversal: the query answers nothing for the pair -> nothing (GREEN today and after)
 * RED today: H1, H3, H4 (the code ignores `back` and drops a head whose sum is not above 0). H2 and H5 must stay green.
 * Run (SIT or CI only): node tests/in-hc4-offrail-itc-reversal.test.cjs
 * CARD      14-accounting/gst-returns
 * UNIT      lib/offrail-itc.js · lib/tax-copy.js · lib/tax-lines.js
 */
'use strict';
const path = require('path');
const API = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const IDENTITY = { identity_id: SHOP, gstn: '29AABCV7001A1ZT', display_name: 'Shop', country: 'IN', timezone: 'Asia/Kolkata', policy_flags: { price_includes_tax: 'no' } };
const month = '2026-11';
function loadWith(eventRows) {
  const dbPath = require.resolve(path.join(API, 'db')), tcPath = require.resolve(path.join(API, 'lib', 'tax-copy'));
  const handle = { query: async (sql) => ({ rows: /source_ref LIKE 'ev:/.test(sql) ? eventRows : [] }) };
  require.cache[dbPath] = { exports: { query: async (sql) => ({ rows: /identities/.test(sql) ? [IDENTITY] : [] }), withEntity: async (e, fn) => fn(handle) } };
  delete require.cache[tcPath]; delete require.cache[require.resolve(path.join(API, 'lib', 'offrail-itc'))];
  return require(tcPath);
}
const rev = (r) => (r.itc_elg.itc_rev || []).find((x) => x.ty === 'OTH') || { iamt: 0, camt: 0, samt: 0 };
(async () => {
  console.log('\n== L1-HC4: an off-rail purchase reversed in a later month is taken back in that month ==\n');
  const T = require(path.join(API, 'lib', 'tax-lines'));
  const three = (led) => T.gstr3b(led.ledger, led.me, led.bounds.period);

  const h1 = await loadWith([{ role: 'input_igst', minor: '0', back: '18000' }]).ledgerFor(SHOP, month);
  const r1 = three(h1);
  ok('H1 Nov: 4(B)(2) Others iamt 180.00', rev(r1).iamt === 180, JSON.stringify(r1.itc_elg));
  ok('H1 Nov: 4(A)(5) stays 0 (the take-back never shrinks it)', r1.itc_elg.itc_avl[0].iamt === 0, JSON.stringify(r1.itc_elg.itc_avl));
  ok('H1 Nov: 4 net iamt -180.00', r1.itc_elg.itc_net.iamt === -180, JSON.stringify(r1.itc_elg.itc_net));
  ok('H1 Nov: /api/tax/ledger itc.igst -180 (one credit-note row)', h1.ledger.itc.igst === -180, JSON.stringify(h1.ledger.itc));

  const h2 = await loadWith([{ role: 'input_igst', minor: '18000', back: '0' }]).ledgerFor('11111111-1111-4111-8111-111111111111', '2026-10');
  const r2 = three(h2);
  ok('H2 Oct as filed: 4(A)(5) iamt 180.00 and no 4(B) row', r2.itc_elg.itc_avl[0].iamt === 180 && (r2.itc_elg.itc_rev || []).length === 0, JSON.stringify(r2.itc_elg));

  const h3 = await loadWith([{ role: 'input_cgst', minor: '0', back: '9000' }, { role: 'input_sgst', minor: '0', back: '9000' }]).ledgerFor(SHOP, month);
  const r3 = three(h3);
  ok('H3 two heads: 4(B)(2) camt 90 samt 90, net camt -90 samt -90', rev(r3).camt === 90 && rev(r3).samt === 90 && r3.itc_elg.itc_net.camt === -90 && r3.itc_elg.itc_net.samt === -90, JSON.stringify(r3.itc_elg));

  const h4 = await loadWith([{ role: 'input_igst', minor: '5000', back: '18000' }]).ledgerFor(SHOP, month);
  const r4 = three(h4);
  ok('H4 net negative month: 4(A)(5) 50.00 and 4(B)(2) 180.00, net -130.00', r4.itc_elg.itc_avl[0].iamt === 50 && rev(r4).iamt === 180 && r4.itc_elg.itc_net.iamt === -130, JSON.stringify(r4.itc_elg));

  const h5 = await loadWith([]).ledgerFor(SHOP, month);
  ok('H5 same-month reversal (query answers nothing): the return stays 0', three(h5).itc_elg.itc_net.iamt === 0 && h5.ledger.itc.tax === 0);

  console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exit(fail ? 1 : 0);
})();
