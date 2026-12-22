// @guard
'use strict';
/**
 * tests/tax-slab-ui-engine-load-1222.test.cjs — T1: two browser-side files that a passing run only read as text, now RUN in a stood-in page and CALLED (22 Dec 2026, cov-api-circle-1222)
 * OWNS      tools/tally-connector/tax-slab-ui.js (the rate chip, who may set a rate, the rate button, the tax-charge test) loaded as a classic script into a page with a stub engine and esc,
 *           and lib/tax-engine.browser.js (the adopted country-engine bundle: pack-kit helpers, and the names every pack puts on the page) loaded with a bare window.
 * CALLED BY scripts/guards.cjs (the // @guard marker above) · the api CI run; the coverage recorder credits the tested column for a module a passing run executed.
 * RULE      no database, no network, no clock: every expected value is a literal worked by hand (a rate on a chip, an owner on a rate, a gross with its tax inside), never what the file printed. The engine bundle is adopted: this file only reads it.
 * MUTANT    (proved on a booked box) composition shops allowed to charge · the server verdict ignored in cbRateMay · "from shop default" renamed · half-away rounding changed to floor: each turns one case red.
 * CARD      15-tax-and-country-packs/tax-compute-rate-invoice-tax
 */
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const ROOT = path.join(__dirname, '..');
let pass = 0;
const ok = async (name, fn) => { await fn(); pass++; console.log('   ok   ' + name); };

/** a page: window is the global, esc escapes the three characters that matter, and the engine is whatever the case gives */
function pageWith(engine) {
  const page = { esc: (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') };
  page.window = page;
  if (engine) page.CBTaxSlab = engine;
  vm.createContext(page);
  const file = path.join(ROOT, 'tools', 'tally-connector', 'tax-slab-ui.js');
  vm.runInContext(fs.readFileSync(file, 'utf8'), page, { filename: file });
  return page;
}

(async () => {
  await ok('tax-slab-ui: the rate columns are the engine\'s three keys plus the cess key; no engine, only the cess key', async () => {
    const withEngine = pageWith({ SLAB_KEY: 'tax_slab', SLAB_NAME_KEY: 'tax_slab_name', RATE_KEY: 'gst_rate' });
    assert.strictEqual(JSON.stringify(withEngine.cbRateColumnKeys()), '["tax_slab","tax_slab_name","gst_rate","cess_rate"]');
    assert.strictEqual(JSON.stringify(pageWith(null).cbRateColumnKeys()), '["cess_rate"]');
  });

  await ok('tax-slab-ui: a shop charges its tax only when REGULAR and it holds a tax id (or the pack collects without one)', async () => {
    const page = pageWith(null);
    assert.strictEqual(page.cbTaxCharges({ gstin: '33AAAAA0000A1Z5' }, null), true, 'blank registration means regular');
    assert.strictEqual(page.cbTaxCharges({ reg_type: 'composition', gstin: '33AAAAA0000A1Z5' }, null), false, 'a composition dealer holds a number and charges nothing');
    assert.strictEqual(page.cbTaxCharges({ reg_type: 'regular', gstn: '   ' }, null), false, 'a blank id is no id');
    assert.strictEqual(page.cbTaxCharges({}, { collect_without_tax_id: true }), true, 'sales tax with no id');
    assert.strictEqual(page.cbTaxCharges(null, null), false);
  });

  await ok('tax-slab-ui: who may set a rate: the server verdict decides when it is there, else an owner or a manager only', async () => {
    const page = pageWith(null);
    const SAY = 'Ask the owner or a manager to set the tax rate.';
    assert.deepStrictEqual(JSON.parse(JSON.stringify(page.cbRateMay({ may_set_rate: true }))), { ok: true, why: '' });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(page.cbRateMay({ may_set_rate: false, owner: true }))), { ok: false, why: SAY });
    assert.strictEqual(page.cbRateMay({ owner: true }).ok, true);
    assert.strictEqual(page.cbRateMay({ is_owner: true }).ok, true);
    assert.strictEqual(page.cbRateMay({ hat: 'Manager' }).ok, true);
    assert.strictEqual(page.cbRateMay({ hat: 'act' }).ok, false);
    assert.strictEqual(page.cbRateMay(null).ok, false);
    assert.strictEqual(page.cbRateMay(undefined).why, SAY);
  });

  await ok('tax-slab-ui: four words of where a rate came from, nothing when nobody answered', async () => {
    const page = pageWith(null);
    assert.strictEqual(page.cbSlabSourceWords({ source: 'product', rate: 5 }), 'on this item');
    assert.strictEqual(page.cbSlabSourceWords({ source: 'category', rate: 5, via_category_name: 'Snacks' }), 'from category Snacks');
    assert.strictEqual(page.cbSlabSourceWords({ source: 'category', rate: 5 }), 'from category', 'no name: the slot is empty and the sentence is trimmed');
    assert.strictEqual(page.cbSlabSourceWords({ source: 'catalogue', rate: 0 }), 'from shop default', 'a 0 percent rate is a real answer');
    assert.strictEqual(page.cbSlabSourceWords({ source: 'none', rate: null }), '');
    assert.strictEqual(page.cbSlabSourceWords({ source: 'product', rate: null }), '');
    assert.strictEqual(page.cbSlabSourceWords(null), '');
  });

  await ok('tax-slab-ui: the rate button is enabled for an owner; for anyone else it is greyed with the reason in its title and beside it', async () => {
    const page = pageWith(null);
    const on = page.cbRateButtonHTML({ ok: true }, { word: 'Set rate', onclick: 'go("a")', tid: 'r1' });
    assert.strictEqual(on, ' <button type="button" class="act quiet" data-testid="r1" onclick="go(&quot;a&quot;)" data-cbsid="SCR046-B01">Set rate</button>');
    const off = page.cbRateButtonHTML({ ok: false, why: 'Ask the owner.' }, { word: 'Change', onclick: 'x()', tid: 'r1', cls: 'act' });
    assert.strictEqual(off, ' <button type="button" class="act" data-testid="r1" disabled title="Ask the owner." onclick="x()" data-cbsid="SCR046-B01">Change</button> <span class="sub" data-testid="r1-why">Ask the owner.</span>');
    assert.ok(page.cbRateButtonHTML({ ok: true }, {}).includes('>Set rate</button>'), 'the word defaults to Set rate');
  });

  await ok('tax-slab-ui: the item chip is green with the engine\'s words and the source when a rate answered, amber when none did, and the host action follows both', async () => {
    const engine = { describe: (resolved, o) => (resolved.rate == null ? 'No GST rate yet' : 'GST ' + resolved.rate + '%') + (o.short ? '' : ' long') };
    const page = pageWith(engine);
    assert.strictEqual(page.cbSlabChipHTML({ source: 'product', rate: 5 }, { action: '[act]', tid: 'c1' }), '<span class="tag green" data-tone="rate" data-testid="c1">GST 5%</span> <span class="sub">on this item</span>[act]');
    assert.strictEqual(page.cbSlabChipHTML({ source: 'none', rate: null }, { action: '[act]' }), '<span class="tag amber" data-tone="none">No GST rate yet</span>[act]');
    assert.strictEqual(page.cbSlabChipHTML(null, {}), '<span class="tag amber" data-tone="none">No GST rate yet</span>');
  });

  /* the adopted engine bundle: every pack puts its name on the page's window, and pack-kit helpers answer */
  const bundleFile = path.join(ROOT, 'lib', 'tax-engine.browser.js');
  const page = {};
  page.window = page; /* a page: window is the global, as the bundle's own packs read root.CBPackKit */
  vm.createContext(page);
  vm.runInContext(fs.readFileSync(bundleFile, 'utf8'), page, { filename: bundleFile });
  const kit = page.window.CBPackKit;

  await ok('engine bundle: it puts each country pack on the page window', async () => {
    ['CBPackKit', 'CBRegIN', 'CBRegAU', 'CBRegAE'].forEach((name) => assert.strictEqual(typeof page.window[name], 'object', name + ' is on the window'));
  });

  await ok('engine bundle: pack-kit calendar helpers (a leap February has 29 days; a date is padded)', async () => {
    assert.strictEqual(kit.lastDay(2028, 2), 29);
    assert.strictEqual(kit.lastDay(2027, 2), 28);
    assert.strictEqual(kit.lastDay(2026, 4), 30);
    assert.strictEqual(kit.pad2(7), '07');
    assert.strictEqual(kit.ymd(2026, 3, 7), '2026-03-07');
  });

  await ok('engine bundle: pack-kit int accepts whole amounts, reads an absent side as 0, and refuses a blank or a fraction', async () => {
    assert.strictEqual(kit.int('1200', 'x', 'cents'), 1200);
    assert.strictEqual(kit.int(null, 'x', 'cents'), 0);
    assert.throws(() => kit.int('  ', 'dr', 'cents'), (e) => e.refused === true && /dr is blank/.test(e.message));
    assert.throws(() => kit.int(1.5, 'cr', 'cents'), (e) => e.refused === true && /cr is not/.test(e.message));
  });

  await ok('engine bundle: pack-kit netOf is credit less debit on side cr, debit less credit on dr, for the rows of that role only', async () => {
    const rows = [{ role: 'a', dr_minor: 100, cr_minor: 30 }, { role: 'a', dr_minor: 0, cr_minor: 50 }, { role: 'b', dr_minor: 999 }];
    assert.strictEqual(kit.netOf(rows, 'a', 'cr', 'cents'), -20, '(30-100) + (50-0)');
    assert.strictEqual(kit.netOf(rows, 'a', 'dr', 'cents'), 20);
    assert.strictEqual(kit.netOf(null, 'a', 'cr', 'cents'), 0);
  });

  await ok('engine bundle: the tax inside a tax-inclusive gross is rounded once, half away from zero', async () => {
    assert.strictEqual(kit.inclusiveTaxMinor(11000, 10), 1000, '110.00 at 10 percent holds 10.00');
    assert.strictEqual(kit.inclusiveTaxMinor(105, 5), 5, '1.05 at 5 percent holds 0.05');
    assert.strictEqual(kit.inclusiveTaxMinor(11, 5), 1, '11 minor units at 5 percent hold 0.52 of a unit, rounds to 1');
    assert.strictEqual(kit.inclusiveTaxMinor(10, 5), 0, '10 minor units at 5 percent hold 0.48 of a unit, rounds to 0');
    assert.strictEqual(kit.inclusiveTaxMinor(-11000, 10), -1000);
    assert.throws(() => kit.inclusiveTaxMinor(10.5, 5), (e) => e.refused === true);
    assert.throws(() => kit.inclusiveTaxMinor(1000, -1), (e) => e.refused === true);
  });

  await ok('engine bundle: an amount in a pack sentence is grouped with its unit, a negative has the sign first', async () => {
    assert.strictEqual(kit.moneyUnit(13043546052, 'NZ$'), 'NZ$130,435,460.52');
    assert.strictEqual(kit.moneyUnit(-123450, 'NZ$'), '-NZ$1,234.50');
    assert.strictEqual(kit.moneyUnit(1500, 'JP¥', 0), 'JP¥1,500');
  });

  console.log('tax-slab-ui-engine-load-1222: ' + pass + ' cases passed');
})().catch((e) => { console.error(e); process.exitCode = 1; });
