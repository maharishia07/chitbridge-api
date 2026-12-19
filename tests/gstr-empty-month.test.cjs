// @guard
/**
 * gstr-empty-month.test.cjs - DW-01b (the owner's walk, 4 Dec 2026): Finance > Returns said "Could not read this month." on an empty month. What the api does is decided here, both directions.
 * RULE (the GST offline tool accepts a NIL return; a return is refused only for a SHOP FACT, never because the month is empty):
 *   a registered India shop (15-character GSTIN, regular) with NO bills in the month -> GSTR-3B and GSTR-1 are built, every figure 0 (nothing to pay, nothing to file but the nil return);
 *   a shop with no usable GSTIN, a shop outside India, a composition shop -> { ok: false, why } in words (GET /api/tax/gstr answers 422 GSTR_REFUSED with that sentence, its register hint and the code), empty month or not.
 * The screen paints the refusal through the one error card (web e2e/in-f08-gst-on-screen.test.cjs).
 * No database: tax-lines.gstr3b / gstr1 on a hand-built empty month. Run: node tests/gstr-empty-month.test.cjs
 * CARD      15-tax-and-country-packs/gst-returns-bas-vat
 */
'use strict';
const path = require('path');
const T = require(path.join(__dirname, '..', 'lib', 'tax-lines'));
let pass = 0, fail = 0;
const ok = (name, cond, why) => { if (cond) { pass++; console.log('   ok   ' + name); } else { fail++; console.log('   FAIL ' + name + (why ? '\n          ' + why : '')); } };

const EMPTY = { rows: [] };
const ME = { Gstin: '33AAAAA0000A1Z5', State: '33', RegType: 'regular', Country: 'IN' };
const PERIOD = '122026'; /* December 2026: no bills */

const g3 = T.gstr3b(EMPTY, ME, PERIOD), g1 = T.gstr1(EMPTY, ME, PERIOD);
ok('registered India shop, empty month: GSTR-3B is built (not a refusal)', g3.ok !== false && g3.ret_period === PERIOD && g3.gstin === ME.Gstin, JSON.stringify(g3).slice(0, 200));
ok('...and says nothing is owed: outward taxable 0, tax 0', g3.sup_details.osup_det.txval === 0 && g3.sup_details.osup_det.iamt === 0 && g3.sup_details.osup_det.camt === 0 && g3.sup_details.osup_det.samt === 0, JSON.stringify(g3.sup_details.osup_det));
ok('registered India shop, empty month: GSTR-1 is built (not a refusal), no invoice rows', g1.ok !== false && g1.fp === PERIOD && (g1.b2b || []).length === 0 && (g1.b2cs || []).length === 0, JSON.stringify(g1).slice(0, 200));

const refused = (me) => { const out = T.gstr3b(EMPTY, me, PERIOD); return out.ok === false && typeof out.why === 'string' ? out.why : null; };
ok('no GSTIN on the shop: refused in words, on an EMPTY month too', refused({ Country: 'IN', RegType: 'regular' }) === 'A return needs the shop GSTIN (15 characters).', String(refused({ Country: 'IN' })));
ok('a short GSTIN: refused in the same words', /GSTIN/.test(refused({ Country: 'IN', Gstin: '33S' }) || ''));
ok('a shop outside India: refused naming its country', /in Australia/.test(refused({ Country: 'AU', Gstin: '12345678901' }) || ''));
ok('a composition shop: refused, names CMP-08 and GSTR-4', /CMP-08/.test(refused({ Country: 'IN', Gstin: ME.Gstin, RegType: 'composition' }) || ''));
ok('GSTR-1 on the same empty month, no GSTIN: refused in words too', T.gstr1(EMPTY, { Country: 'IN' }, PERIOD).ok === false);

console.log('\n  ' + (fail ? '✗ ' + fail + ' failed · ' : '✓ ') + pass + ' passed · ' + (pass + fail) + ' checks\n');
process.exitCode = fail ? 1 : 0;
