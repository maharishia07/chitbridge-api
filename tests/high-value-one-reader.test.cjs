// @guard
/**
 * tests/high-value-one-reader.test.cjs - MKT-1/MKT-2: "high value" has ONE reader of its rule numbers, lib/customer-groups.highValueRule.
 * The SQL (segmentSql) and the words (crm-groups.ruleWords) both read it; lib/crm.shopRule is the one reader of the shop's stored setting.
 * Fails on a second copy of the defaults/clamp (Number(x.minBills)) or a second read of high_value_pct / high_value_min_bills in lib/ and routes/.
 * Run: node tests/high-value-one-reader.test.cjs
 * CARD      11-crm-and-marketing/crm-groups
 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const API = path.join(__dirname, '..');
process.env.DATABASE_URL = ''; process.env.NODE_ENV = 'test';
const files = ['lib', 'routes'].flatMap((d) => fs.readdirSync(path.join(API, d)).filter((f) => /\.(js|cjs)$/.test(f)).map((f) => d + '/' + f));
const src = (f) => fs.readFileSync(path.join(API, f), 'utf8');
const hits = (re) => files.filter((f) => re.test(src(f)));
const G = require(path.join(API, 'lib', 'customer-groups')), W = require(path.join(API, 'lib', 'crm-groups'));
const checks = [], it = (w, f) => checks.push([w, f]);

it('the default/clamp of minBills (and pct beside it) is written in ONE file (lib/customer-groups.js)', () => {
  assert.deepStrictEqual(hits(/Number\(\s*\w+\.minBills\s*\)/), ['lib/customer-groups.js']);
});
it("the shop's stored setting is read in ONE file (lib/crm-rows.js, the CRM's party read)", () => { assert.deepStrictEqual(hits(/high_value_pct|high_value_min_bills/), ['lib/crm-rows.js']); });
it('the SQL and the words agree for any rule, because both read highValueRule', () => {
  [undefined, {}, { pct: 25, minBills: 5 }, { pct: 'x', minBills: -4 }, { pct: 900 }].forEach((rule) => {
    const r = G.highValueRule(rule), sql = G.segmentSql(rule).replace(/\s+/g, ' ');
    assert.ok(sql.includes('* ' + r.pct + ' / 100.0') && sql.includes('r.bills >= ' + r.min));
    assert.strictEqual(W.ruleWords(rule).high_value, 'top ' + r.pct + '% by sales in 12 months (paid at once or on account, credit notes taken off), at least ' + r.min + ' sales');
  });
});
(async () => {
  for (const [what, run] of checks) {
    try { await run(); } catch (e) { console.log('FAIL ' + what + ': ' + e.message); process.exitCode = 1; return; }
  }
  console.log('high-value-one-reader: ok, ' + checks.length + ' checks');
})();
