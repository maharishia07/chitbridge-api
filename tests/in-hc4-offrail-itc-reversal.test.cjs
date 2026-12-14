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
 *   H6 a shop that is not a regular taxpayer claims nothing and takes nothing back (GREEN today and after)
 *   H7 one aggregate row (two reversals in a month are ONE query row): ONE credit-note row in the ledger and ONE line in the month's `reversed` words
 *   H8 opening 180.00 (the October credit unused): bought 50.00, taken back 180.00 -> 6.1 credit available igst 50.00 (= 180 + 50 - 180, as the books)
 *   H9 opening 0.00 (the October credit already set off): the same month -> 6.1 credit available igst 0.00 (floored AFTER the typed purchase is added; today 50.00); the set-off preview carries 0
 *   H10 the expense chits a reversal of the month took away reach the ONE query (params[4]) and give the same take-back row (chit expense and typed purchase share the reader)
 *   H11 the portal compare reads 4(C) net igst -180.00 as -18000 minor
 * RED today: H1, H3, H4, H7-H11 (the code ignores `back`, drops a head whose sum is not above 0 and floors the credit before the typed purchases). H2, H5, H6 must stay green.
 * Run (SIT or CI only): node tests/in-hc4-offrail-itc-reversal.test.cjs
 * CARD      14-accounting/gst-returns
 * UNIT      lib/offrail-itc.js · lib/tax-copy.js · lib/tax-lines.js
 */
'use strict';
// @guard
const path = require('path');
const API = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const IDENTITY = { identity_id: SHOP, gstn: '29AABCV7001A1ZT', display_name: 'Shop', country: 'IN', timezone: 'Asia/Kolkata', policy_flags: { price_includes_tax: 'no' } };
const month = '2026-11';
const asked = []; /* the params of every off-rail query, to see the chit ids reach it */
function loadWith(eventRows, identity) {
  const dbPath = require.resolve(path.join(API, 'db')), tcPath = require.resolve(path.join(API, 'lib', 'tax-copy'));
  const handle = { query: async (sql, params) => { if (/source_ref LIKE 'ev:/.test(sql)) asked.push(params); return { rows: /source_ref LIKE 'ev:/.test(sql) ? eventRows : [] }; } };
  require.cache[dbPath] = { exports: { query: async (sql) => ({ rows: /identities/.test(sql) ? [identity || IDENTITY] : [] }), withEntity: async (e, fn) => fn(handle) } };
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

  const un = await loadWith([{ role: 'input_igst', minor: '0', back: '18000' }], Object.assign({}, IDENTITY, { policy_flags: { gst_registration: 'composition' } })).ledgerFor(SHOP, month);
  ok('H6 a shop that is not a regular taxpayer claims and takes back nothing', un.ledger.itc.tax === 0 && un.ledger.rows.filter((row) => row.side === 'itc_cn').length === 0, JSON.stringify(un.ledger.itc));
  ok('H7 ONE credit-note row and ONE line of words for the take-back', h1.ledger.rows.filter((row) => row.expense_itc && row.side === 'itc_cn').length === 1 && h1.reversed.length === 1 && /4\(B\)\(2\)/.test(h1.reversed[0].words) && /IGST/.test(h1.reversed[0].words), JSON.stringify([h1.ledger.rows.length, h1.reversed]));
  const open = async (opening, rows) => { const led = await loadWith(rows).ledgerFor(SHOP, month); led.ledger.opening_itc = opening; return three(led); };
  const h8 = await open({ igst: 180, cgst: 0, sgst: 0, cess: 0 }, [{ role: 'input_igst', minor: '5000', back: '18000' }]);
  ok('H8 opening 180.00: 6.1 credit available igst 50.00', h8._cb.payment.itc_available.igst === 50, JSON.stringify(h8._cb.payment.itc_available));
  const h9 = await open({ igst: 0, cgst: 0, sgst: 0, cess: 0 }, [{ role: 'input_igst', minor: '5000', back: '18000' }]);
  ok('H9 opening 0.00: 6.1 credit available igst 0.00 and the set-off carries 0', h9._cb.payment.itc_available.igst === 0 && h9._cb.setoff && h9._cb.setoff.carried.igst === 0, JSON.stringify([h9._cb.payment.itc_available, h9._cb.setoff]));
  loadWith([{ role: 'input_igst', minor: '0', back: '18000' }]); /* its own rows: a take-back only (H9's rows also hold a purchase of 50.00) */
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', before = asked.length;
  const offrail = require(path.join(API, 'lib', 'offrail-itc')), pack = require(path.join(API, 'lib', 'regulation')).lookup('IN');
  const named = await offrail.entriesOf(pack, SHOP, month, { from: '2026-11-01', to: '2026-12-01' }, { Country: 'IN' }, [id]);
  ok('H10 the chit ids reach the one query and give the take-back row', asked.length > before && JSON.stringify(asked[asked.length - 1][4]) === JSON.stringify([id]) && named.length === 1 && named[0].purpose === 'credit_note' && named[0].invoice.ValDtls.IgstVal === 180, JSON.stringify([asked[asked.length - 1], named]));
  let boxes = null;
  try { boxes = require(path.join(API, 'lib', 'parallel-run')).gstr3bBoxes(r1).boxes.find((box) => box.code === '4(C) IGST'); } catch (e) { boxes = { fault: String(e && e.message) }; }
  ok('H11 the portal compare reads 4(C) igst -180.00 as -18000 minor', boxes && boxes.amount_minor === -18000, JSON.stringify(boxes));

  console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
})();
