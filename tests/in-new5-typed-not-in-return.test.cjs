/**
 * in-new5-typed-not-in-return.test.cjs - IN-NEW-5 INTERIM (red first): a sale typed into the books has no chit, so GSTR-1, GSTR-3B 3.1(a) and /api/tax/ledger do not count it (tax-copy ledgerFor reads chits).
 * Until the full fix, the return NAMES what it leaves out: one key `typed_not_in_return` { checked, entries, credit_notes, tax_minor, taxable_minor, currency, words }. NO figure of the return changes.
 * HAND FIGURES (October 2026, GST 18% included, shop and buyers in one state: CGST + SGST)
 *   B  typed invoice gross 2,360.00:  taxable 2,000.00, CGST 180.00, SGST 180.00      D  bank income, tax 270.00 = CGST 135.00 + SGST 135.00 (no rate, so no taxable)
 *   B + D named: 2 entries, CGST 315.00, SGST 315.00, taxable null (D holds none)   -> "2 entries in your books for October 2026, CGST ₹315.00 and SGST ₹315.00, are not in this return. Add them before you file."
 *   A sale 900 + 900 and its reversal in the SAME month: BOTH named (the return holds neither): 2 entries, tax net 0.00 ("with a tax net of ₹0.00"); never silent because the net is zero
 *   A credit note alone (reversal of an earlier month's sale), CGST -90.00 SGST -90.00: 1 entry, a credit note, the sentence shows minus and says the tax is the net
 *   A shop with chits only / nothing typed / another country: the key is ABSENT. A read that fails: { checked: false, entries: null ... } and "could not be checked" (never "nothing is missing").
 * Run: node tests/in-new5-typed-not-in-return.test.cjs
 * CARD      14-accounting/gst-returns
 * UNIT      lib/offrail-itc.js (noticeFor, leftOutFrom) · lib/tax-copy-words.js (typedNotice) · lib/tax-copy.js · lib/tax-lines.js
 */
// @guard
'use strict';
const path = require('path');
const API = path.join(__dirname, '..');
const SHOP = '11111111-1111-4111-8111-111111111111';
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };
const IDENTITY = { identity_id: SHOP, gstn: '29AABCV7001A1ZT', display_name: 'Shop', country: 'IN', timezone: 'Asia/Kolkata', policy_flags: { price_includes_tax: 'no' } };
const MONTH = '2026-10';
const row = (entry, role, minor, tax) => ({ entry_id: entry, role, is_tax: tax, minor: String(minor) });
/** the typed query's rows for a month; `fails` makes that one query throw (a read that cannot be made) */
function loadWith(typedRows, identity, fails, seen) {
  const dbPath = require.resolve(path.join(API, 'db')), tcPath = require.resolve(path.join(API, 'lib', 'tax-copy'));
  const handle = { query: async (sql) => { if (seen && /source_ref (~|LIKE 'ev:)/.test(sql)) seen.push(/UNION ALL/.test(sql) ? 'one' : 'alone'); if (/source_ref ~/.test(sql)) { if (fails) throw new Error('db down'); return { rows: typedRows }; } return { rows: [] }; } };
  require.cache[dbPath] = { exports: { query: async (sql) => ({ rows: /identities/.test(sql) ? [identity || IDENTITY] : [] }), withEntity: async (e, fn) => fn(handle) } };
  ['tax-copy', 'offrail-itc', 'tax-copy-words'].forEach((name) => { delete require.cache[require.resolve(path.join(API, 'lib', name))]; });
  return require(tcPath);
}
const B = [row('b', 'output_cgst', 18000, true), row('b', 'output_sgst', 18000, true), row('b', 'sales', 200000, false)];
const D = [row('d', 'output_cgst', 13500, true), row('d', 'output_sgst', 13500, true)];
(async () => {
  console.log('\n== IN-NEW-5 interim: the return names the typed sales it leaves out ==\n');
  const T = require(path.join(API, 'lib', 'tax-lines'));

  const both = (await loadWith(B.concat(D)).ledgerFor(SHOP, MONTH)).ledger.typed_not_in_return;
  ok('B + D: 2 entries, CGST 31500 and SGST 31500 minor, taxable null (D holds none)', both && both.checked === true && both.entries === 2 && both.tax_minor.cgst === 31500 && both.tax_minor.sgst === 31500 && both.tax_minor.igst === 0 && both.taxable_minor === null, JSON.stringify(both));
  ok('  the sentence names the month and the heads, in rupees', both && both.words === '2 entries in your books for October 2026, CGST ₹315.00 and SGST ₹315.00, are not in this return. Sales and income typed into your books count from December 2026. This month is not changed. What was left out goes into your NEXT return, and interest may be due on it. Ask your adviser.', both && both.words);
  const one = (await loadWith(B).ledgerFor(SHOP, MONTH)).ledger.typed_not_in_return;
  ok('B alone: 1 entry, taxable 200000 minor (the entry holds it), "is" and "it"', one && one.entries === 1 && one.taxable_minor === 200000 && /^1 entry in your books for October 2026, CGST .180\.00 and SGST .180\.00, is not in this return\. Sales and income typed into your books count from December 2026\. This month is not changed\. What was left out goes into your NEXT return, and interest may be due on it\. Ask your adviser\.$/.test(one.words), JSON.stringify(one));

  const pair = (await loadWith([row('a', 'output_cgst', 90000, true), row('a', 'output_sgst', 90000, true), row('a', 'sales', 1000000, false), row('r', 'output_cgst', -90000, true), row('r', 'output_sgst', -90000, true), row('r', 'sales', -1000000, false)]).ledgerFor(SHOP, MONTH)).ledger.typed_not_in_return;
  ok('a sale and its same-month reversal: BOTH named, 2 entries, tax net 0, 1 credit note, taxable net 0', pair && pair.entries === 2 && pair.credit_notes === 1 && pair.tax_minor.cgst === 0 && pair.tax_minor.sgst === 0 && pair.taxable_minor === 0, JSON.stringify(pair));
  ok('  and the sentence stays true at a net of nothing', pair && /2 entries in your books for October 2026, with a tax net of .0\.00, are not in this return\. 1 is a credit note or reversal, so the tax shown is the net\./.test(pair.words), pair && pair.words);

  const note = (await loadWith([row('n', 'output_cgst', -9000, true), row('n', 'output_sgst', -9000, true), row('n', 'sales', -100000, false)]).ledgerFor(SHOP, MONTH)).ledger.typed_not_in_return;
  ok('a credit note alone (negative net): 1 entry, CGST -9000 SGST -9000, the words show minus', note && note.entries === 1 && note.credit_notes === 1 && note.tax_minor.cgst === -9000 && /CGST [-−]₹90\.00 and SGST [-−]₹90\.00, is not in this return/.test(note.words), JSON.stringify(note));

  const none = await loadWith([]).ledgerFor(SHOP, MONTH);
  ok('nothing typed (a shop with only chits and counter days): the key is ABSENT', !('typed_not_in_return' in none.ledger), JSON.stringify(Object.keys(none.ledger)));
  const plain = (await loadWith([]).ledgerFor(SHOP, MONTH)).ledger, withTyped = (await loadWith(B.concat(D)).ledgerFor(SHOP, MONTH)).ledger;
  ok('NO figure of the ledger changes (output, itc, net, count, rows)', JSON.stringify([plain.output, plain.itc, plain.net, plain.count, plain.rows]) === JSON.stringify([withTyped.output, withTyped.itc, withTyped.net, withTyped.count, withTyped.rows]), JSON.stringify([plain.output, withTyped.output]));

  const au = await loadWith(B, Object.assign({}, IDENTITY, { country: 'AU', gstn: null })).ledgerFor(SHOP, MONTH);
  ok('another country (AU) is unchanged: no key', !('typed_not_in_return' in au.ledger));

  const broken = (await loadWith(B, null, true).ledgerFor(SHOP, MONTH)).ledger.typed_not_in_return;
  ok('a read that fails says it could not be checked: checked false, figures null (never 0, never "nothing missing")', broken && broken.checked === false && broken.entries === null && broken.tax_minor === null && broken.taxable_minor === null && /could not be checked/.test(broken.words) && /October 2026/.test(broken.words), JSON.stringify(broken));

  /* SPD-48: the purchases and the typed sales are read in ONE statement; if it fails the purchases are read again alone and the notice says checked:false */
  const seen = [], seenFail = [];
  await loadWith(B.concat(D), null, false, seen).ledgerFor(SHOP, MONTH);
  ok('the typed and the purchases reads go in ONE statement', seen.length === 1 && seen[0] === 'one', JSON.stringify(seen));
  const failed = (await loadWith(B, null, true, seenFail).ledgerFor(SHOP, MONTH)).ledger;
  ok('the one statement fails: the purchases are read again alone, the notice says checked:false', seenFail.join() === 'one,alone' && failed.typed_not_in_return && failed.typed_not_in_return.checked === false, JSON.stringify(seenFail));
  const nothing = (await loadWith(B, Object.assign({}, IDENTITY, { country: 'AU', gstn: null }), false, []).ledgerFor(SHOP, MONTH)).ledger;
  ok('a shop with no such return reads nothing: no key', !('typed_not_in_return' in nothing));

  const led = await loadWith(B.concat(D)).ledgerFor(SHOP, MONTH);
  const g1 = T.gstr1(led.ledger, led.me, led.bounds.period), g3 = T.gstr3b(led.ledger, led.me, led.bounds.period);
  ok('GSTR-1 _cb carries the same notice', g1._cb && g1._cb.typed_not_in_return && g1._cb.typed_not_in_return.entries === 2, JSON.stringify(g1._cb && g1._cb.typed_not_in_return));
  ok('GSTR-3B _cb carries the same notice, and 3.1(a) is still 0 (no figure moved)', g3._cb && g3._cb.typed_not_in_return && g3._cb.typed_not_in_return.entries === 2 && g3.sup_details.osup_det.txval === 0, JSON.stringify([g3._cb && g3._cb.typed_not_in_return, g3.sup_details && g3.sup_details.osup_det]));
  ok('the return has no ready / status word that could say "ready" beside a left-out sale', !JSON.stringify(g3._cb).match(/"(ready|ready_to_file|can_file)"/), 'a status word appeared in _cb: it must not say ready while something is left out');

  /* the whitelist: only the typed output doors; a chit-born entry, a reversal's own ref, a journal and a purchase are not read */
  const re = new RegExp(require('fs').readFileSync(path.join(API, 'lib', 'offrail-itc.js'), 'utf8').match(/TYPED_OUTPUT = '([^']+)'/)[1]);
  ok('whitelist reads ev:sale_invoice / other_income / bank_sale / bank_sales_return only', ['ev:sale_invoice:x', 'ev:other_income:x', 'ev:bank_sale:x', 'ev:bank_sales_return:x'].every((ref) => re.test(ref)) && ['chit:1', 'walkin:C1:2026-10-20', 'walkin-late:1', 'bill:1', 'reverse:1', 'ev:journal:x', 'ev:expense:x', 'gstclose:x'].every((ref) => !re.test(ref)));
  console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks');
  process.exitCode = fail ? 1 : 0;
})();
