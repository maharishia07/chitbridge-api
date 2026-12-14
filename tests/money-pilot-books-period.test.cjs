// @guard
'use strict';
/**
 * tests/money-pilot-books-period.test.cjs — lib/books-period.js: the places moved onto the engine's strict minor helpers (MONEY-STD pilot, 14 Dec 2026).
 *
 * OWNS      hand-counted cases for classDue, paidFigures and listAssets: the figure worked by hand HERE as a constant, whole numbers equal to what the old arithmetic gave,
 *           and a REFUSAL (MONEY_AMOUNT_INVALID) for a blank, null, undefined, a fraction or text that is not a number where the place has no "no line" meaning.
 *           Named zero places: paidFigures reads a head with no entry in payable_minor / the named payments as 0 (the old explicit `|| 0`: no line, nothing owed or paid).
 * CALLED BY .github/workflows/ci.yml (the offline @guard set, scripts/guards-discover.cjs)
 * FLOW      function text cut out of lib/books-period.js by name ──▶ run in a vm with the real lib/money.js and lib/books-money-ops.js and small stubs ──▶ hand figures
 * CARD      14-accounting/README
 */
const realAssert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
let checks = 0; /* every assertion and refusal counts as it runs: the runner reads this count, no fixed number */
const assert = Object.assign((...args) => { checks++; return realAssert(...args); }, realAssert);
['ok', 'strictEqual', 'deepStrictEqual', 'throws', 'rejects'].forEach((name) => { assert[name] = (...args) => { checks++; return realAssert[name](...args); }; });
const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'books-period.js'), 'utf8');
const part = (name) => { const at = new RegExp('^(?:async )?function ' + name + '\\(', 'm').exec(src); assert.ok(at, 'found ' + name); return src.slice(at.index, src.indexOf('\n}\n', at.index) + 3); };
const Money = require('../lib/money'), moneyOps = require('../lib/books-money-ops');
const world = (extra) => { const ctx = Object.assign({ Money, moneyOps, Math, Array, Map, Object, Number }, extra || {}); ctx.headsOf = () => [{ head: 'cgst' }, { head: 'sgst' }, { head: 'igst' }]; ctx.rcmHeadsOf = () => ['cgst', 'igst']; return vm.createContext(ctx); };
const refuses = (fn, what) => assert.throws(fn, (error) => error.code === 'MONEY_AMOUNT_INVALID', what + ' must refuse');

/* classDue: 100 + 50 for class a, 200 for class b */
const dueCtx = world(); vm.runInContext(part('classDue') + ';this.classDue=classDue;', dueCtx);
const rows = (a, b, c) => [{ asset_class: 'a', rate_pct: 5, due_minor: a }, { asset_class: 'b', rate_pct: 7, due_minor: b }, { asset_class: 'a', rate_pct: 5, due_minor: c }];
assert.deepStrictEqual(JSON.parse(JSON.stringify(dueCtx.classDue(rows(100, 200, 50), 'INR'))), [{ class: 'a', rate_pct: 5, due_minor: 150 }, { class: 'b', rate_pct: 7, due_minor: 200 }], 'class due, whole rupees');
assert.deepStrictEqual(JSON.parse(JSON.stringify(dueCtx.classDue(rows(-500, 0, 1), 'JPY'))), [{ class: 'a', rate_pct: 5, due_minor: -499 }, { class: 'b', rate_pct: 7, due_minor: 0 }], 'a negative and a zero, a 0-decimal currency');
for (const blank of [null, undefined, '']) refuses(() => dueCtx.classDue(rows(100, blank, 50), 'INR'), 'a blank due (' + String(blank) + ')');
refuses(() => dueCtx.classDue(rows(100, 0.5, 50), 'INR'), 'a fraction of a minor unit');
refuses(() => dueCtx.classDue(rows(100, 'abc', 50), 'INR'), 'text that is not a number');
assert.strictEqual(dueCtx.classDue(rows('250', 0, 0), 'INR')[0].due_minor, 250, 'a bigint that arrives as text adds as 250, never glued to "0250"');

/* paidFigures: owed cgst 1000 sgst 500 igst 0; paid cgst 400 sgst 700; reverse charge owed cgst 300, paid 100 */
const Carried = require('../lib/books-period-carried');
const paidCtx = world(); vm.runInContext(part('lineAmount') + part('paidFigures') + ';this.paidFigures=paidFigures;this.lineAmount=lineAmount;', paidCtx);
paidCtx.rcmStillOf = Carried({ headsOf: paidCtx.headsOf, rcmHeadsOf: paidCtx.rcmHeadsOf, lineAmount: paidCtx.lineAmount }).rcmStillOf; /* the real reverse-charge step (MSC-003) */
const out = (extra) => Object.assign({ payable_minor: { cgst_minor: 1000, sgst_minor: 500, igst_minor: 0 }, rcm_minor: { cgst: 300, igst: 0 } }, extra || {});
const named = (extra) => Object.assign({ output: { cgst: 400, sgst: 700, igst: 0 }, rcm: { cgst: 100, igst: 0 } }, extra || {});
const got = JSON.parse(JSON.stringify(paidCtx.paidFigures({}, out(), named(), 'INR')));
assert.deepStrictEqual(got, { paid_before_close_minor: { cgst_minor: 400, sgst_minor: 700 }, still_to_pay_minor: { cgst_minor: 600, sgst_minor: 0, igst_minor: 0 }, still_to_pay_rcm_minor: { cgst: 200, igst: 0 }, still_to_pay_total_minor: 800, excess_paid_minor: { cgst_minor: 0, sgst_minor: 200, igst_minor: 0 } }, 'still to pay 600 + 200 reverse charge');
const noLine = JSON.parse(JSON.stringify(paidCtx.paidFigures({}, { payable_minor: { cgst_minor: 1000 }, rcm_minor: null }, { output: {}, rcm: {} }, 'INR')));
assert.strictEqual(noLine.still_to_pay_total_minor, 1000, 'a head with no line is named zero (the old explicit || 0): only the 1000 is owed');
/* a line that is NOT there is nothing; a line that IS there with no amount is missing and refuses (never 0) */
for (const blank of [null, undefined, '']) {
  refuses(() => paidCtx.paidFigures({}, out({ payable_minor: { cgst_minor: blank, sgst_minor: 500, igst_minor: 0 } }), named(), 'INR'), 'a payable line with no amount (' + String(blank) + ')');
  refuses(() => paidCtx.paidFigures({}, out(), named({ output: { cgst: blank, sgst: 700, igst: 0 } }), 'INR'), 'a named payment line with no amount (' + String(blank) + ')');
  refuses(() => paidCtx.paidFigures({}, out({ rcm_minor: { cgst: blank, igst: 0 } }), named(), 'INR'), 'a reverse-charge line with no amount (' + String(blank) + ')');
  refuses(() => paidCtx.paidFigures({}, out(), named({ rcm: { cgst: blank, igst: 0 } }), 'INR'), 'a reverse-charge payment with no amount (' + String(blank) + ')');
}
assert.strictEqual(JSON.parse(JSON.stringify(paidCtx.paidFigures({}, out({ rcm_minor: { igst: 0 } }), named({ rcm: { igst: 0 } }), 'INR'))).still_to_pay_total_minor, 600, 'a reverse-charge head with no line at all is nothing: only the 600 is owed');
refuses(() => paidCtx.paidFigures({}, out({ payable_minor: { cgst_minor: 'abc', sgst_minor: 500, igst_minor: 0 } }), named(), 'INR'), 'text that is not a number');
refuses(() => paidCtx.paidFigures({}, out({ payable_minor: { cgst_minor: 0.5, sgst_minor: 500, igst_minor: 0 } }), named(), 'INR'), 'a fraction of a minor unit');
assert.throws(() => paidCtx.paidFigures({}, out(), named(), undefined), 'no currency refuses');

/* listAssets: cost 100000 less 40000 and cost 50000 less 10000 in class a (one class, two assets); the books hold 150000 and 50000 */
const listWith = async (assets, balances, currency) => {
  const ctx = world({ withEntity: (entity, fn) => fn({}), Assets: { need: async () => {}, list: async () => assets }, books: { curOf: () => currency }, registerTerms: async () => () => ({}), balancesAt: async () => balances, classOf: () => ({ cost_role: 'cost', acc_role: 'acc' }), netOf: (b, role) => (b.byRole[role] ? Number(b.byRole[role].net_minor) : 0) });
  vm.runInContext(part('listAssets') + ';this.f=listAssets;', ctx);
  return JSON.parse(JSON.stringify(await ctx.f('e', {}, '2026-12-14')));
};
const asset = (id, cost, acc, extra) => Object.assign({ asset_id: id, asset_class: 'a', cost_minor: cost, accumulated_minor: acc, disposed_on: null }, extra || {});
(async () => {
  const answer = await listWith([asset(1, 100000, 40000), asset(2, 50000, 10000), asset(3, 70000, 70000, { disposed_on: '2026-01-01' })], { byRole: { cost: { net_minor: 150000 }, acc: { net_minor: -50000 } } }, 'INR');
  assert.deepStrictEqual(answer.assets.map((a) => a.wdv_minor), [60000, 40000, 0], 'wdv per asset, a sold one is 0');
  assert.deepStrictEqual(answer.net_block, [{ asset_class: 'a', count: 2, cost_minor: 150000, accumulated_minor: 50000, wdv_minor: 100000, ledger_cost_minor: 150000, ledger_accumulated_minor: 50000, ledger_wdv_minor: 100000, agrees: true }], 'the class line and the books beside it');
  assert.strictEqual(answer.total_wdv_minor, 100000, 'total written-down value');
  const apart = await listWith([asset(1, 100000, 40000)], { byRole: { cost: { net_minor: 99999 }, acc: { net_minor: -40000 } } }, 'JPY');
  assert.strictEqual(apart.net_block[0].agrees, false, 'one yen apart does not agree');
  for (const blank of [null, undefined, '']) {
    await assert.rejects(() => listWith([asset(1, blank, 40000)], { byRole: { cost: { net_minor: 0 }, acc: { net_minor: 0 } } }, 'INR'), (error) => error.code === 'MONEY_AMOUNT_INVALID', 'a blank cost (' + String(blank) + ') refuses');
  }
  console.log('\n  ✓ ' + checks + ' passed · ' + checks + ' checks');
})().catch((error) => { console.error(error); process.exitCode = 1; });
