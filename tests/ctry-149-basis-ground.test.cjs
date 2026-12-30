// @guard
'use strict';
/**
 * tests/ctry-149-basis-ground.test.cjs — CTRY-149 (AU GST cash basis eligibility): WARN ONLY, never refuse (the owner, 10 Dec 2026, ATHI-DECISIONS 8f08c6a29).
 * The turnover limits are UNCONFIRMED (the law text is unread). The api shows the pack's own words as they are and states no limit itself.
 * Written BEFORE the code (hostile fixtures first). The AU pack 1.0.9 member is carried by a FAKE pack until the engines release is adopted:
 *   pack.tax.timing.eligibility = { status, cite, grounds: [{ id, words, cite, limit_minor|null, status }] }
 *   pack.returns.basis.eligibility({ ground, turnover: { previous_year_minor, likely_year_minor } }) -> { ok:true, warn:false } | { ok:true, warn:true, code, words }
 * OWNS      basis_ground in asksOf / mergeAsked (shown only on cash, options from the pack, cash with no ground ALLOWED) · books-cash-ground (turnover from rows on the ACCRUAL reading,
 *           warnings, the To do row) · optionsFor's explicit accrual option · the saved profile's ground question `warnings` (no route change)
 * Offline: stand-in handles; the SQL of the window read is proved on sit-grund after the owner's yes and the engines release (not run here).
 */
const assert = require('assert');
const asks = require('../lib/country-asks');
const TB = require('../lib/books-return-tax-basis');
const CG = require('../lib/books-cash-ground');
const regulation = require('../lib/regulation');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); console.log('  ok  ' + name); pass++; } catch (e) { console.log('  FAIL ' + name + '\n      ' + e.message); fail++; } };

const GROUNDS = [
  { id: 'small_business_entity', words: 'A small business entity (unconfirmed limit)', cite: 'unconfirmed', limit_minor: 1000000000, status: 'unconfirmed' },
  { id: 'no_business_under_2m', words: 'Not carrying on a business, under the lower limit (unconfirmed)', cite: 'unconfirmed', limit_minor: 200000000, status: 'unconfirmed' },
  { id: 'receipts_method', words: 'A receipts-method entity', cite: 'unconfirmed', limit_minor: null, status: 'unconfirmed' },
  { id: 'commissioner_kind', words: 'A kind the Commissioner allows', cite: 'unconfirmed', limit_minor: null, status: 'unconfirmed' }
];
/** the fake 1.0.9 pack: the REAL adopted AU pack plus the contract's two members (the pack's own warn rule is faked here: both limits over warn; one under does not; null is unknown) */
function fakePack() {
  const real = regulation.packFor('AU');
  const eligibility = ({ ground, turnover }) => {
    if (!ground) return { ok: true, warn: true, code: 'cash_basis_ground_missing', words: 'Unconfirmed: say why the cash basis may be used.' };
    const found = GROUNDS.find((g) => g.id === ground);
    if (!found) return { ok: true, warn: true, code: 'cash_basis_ground_missing', words: 'Unconfirmed: that ground is not one the rules list.' };
    const tn = turnover || {};
    if (found.limit_minor != null && tn.previous_year_minor != null && tn.likely_year_minor != null && tn.previous_year_minor > found.limit_minor && tn.likely_year_minor > found.limit_minor)
      return { ok: true, warn: true, code: 'cash_basis_limit', words: 'Unconfirmed: your sales look over the limit for this ground. Ask your accountant.' };
    return { ok: true, warn: false };
  };
  const pack = Object.assign({}, real);
  pack.tax = Object.assign({}, real.tax, { timing: Object.assign({}, real.tax.timing, { eligibility: { status: 'unconfirmed', cite: 'unconfirmed', grounds: GROUNDS } }) });
  pack.returns = Object.assign({}, real.returns, { basis: Object.assign({}, real.returns.basis, { eligibility }) });
  return pack;
}
const adopted = regulation.packFor('AU');
/** the AU pack as it was before 1.0.9: the adopted pack without the eligibility member (every pack before 1.0.9 has none) */
const real = Object.assign({}, adopted, { tax: Object.assign({}, adopted.tax, { timing: Object.assign({}, adopted.tax.timing, { eligibility: undefined }) }), returns: Object.assign({}, adopted.returns, { basis: Object.assign({}, adopted.returns.basis, { eligibility: undefined }) }) });
const fake = fakePack();
const handleOf = (asked) => ({ query: async () => ({ rows: [{ tax_registration: asked === undefined ? null : { asked } }] }) });
const keysOf = (pack, basis) => asks.asksOf(pack, basis).map((q) => q.key);

(async () => {
  await t('asksOf: basis_ground is asked ONLY when the basis is cash and the pack carries the member; its options are the pack grounds, never typed here', () => {
    assert.ok(asks.KEYS.includes('basis_ground'));
    assert.ok(!keysOf(fake, 'accrual').includes('basis_ground'));
    assert.ok(!keysOf(fake, undefined).includes('basis_ground'));
    const ask = asks.asksOf(fake, 'cash').find((q) => q.key === 'basis_ground');
    assert.ok(ask && ask.kind === 'choice');
    assert.deepStrictEqual(ask.options.map((o) => o.value), GROUNDS.map((g) => g.id));
    assert.deepStrictEqual(ask.options.map((o) => o.label), GROUNDS.map((g) => g.words));
    assert.ok(ask.required !== true, 'cash with no ground is allowed: the ask is never required');
  });
  await t('asksForShop: what the web draws (the profile) has the ground row after cash is held, and not before, with no web change (the web draws every ask the server sends)', () => {
    assert.ok(asks.asksForShop(fake, true, 'cash').some((q) => q.key === 'basis_ground'));
    assert.ok(!asks.asksForShop(fake, true, 'accrual').some((q) => q.key === 'basis_ground'));
    for (const q of asks.asksForShop(fake, true, 'cash')) assert.ok(q.key && q.label && q.kind === 'choice' && Array.isArray(q.options) && q.options.every((o) => o.value && o.label), 'the shape the setup screen (cap-country csuAskRows) reads: ' + q.key);
  });
  await t('an OLD pack (no member) and every other country: no ask, no warning, exactly as today', () => {
    for (const pack of regulation.list().filter((p) => p.id !== 'AU').concat([real])) {
      assert.ok(!keysOf(pack, 'cash').includes('basis_ground'), pack.id);
      assert.deepStrictEqual(asks.asksOf(pack, 'cash'), asks.asksOf(pack), pack.id + ': the basis argument changes nothing for a pack without the member');
    }
    assert.deepStrictEqual(CG.warningsOf(real, { basis: 'cash' }, { previous_year_minor: 9e15, likely_year_minor: 9e15 }), []);
    assert.throws(() => asks.mergeAsked({}, { basis: 'cash', basis_ground: 'small_business_entity' }, real), (e) => e.code === 'COUNTRY_SETUP_BAD');
  });
  await t('the REAL adopted AU pack (engines v1.143.0, 1.0.9) carries the member: the ask, the limit boundary and the missing-ground warning come from the pack itself', () => {
    assert.ok(['1.0.9', '1.0.10', '1.0.11', '1.0.12', '1.0.13', '1.0.14', '1.0.15', '1.0.16', '1.0.17', '1.0.18', '1.0.19', '1.0.20', '1.0.21', '1.0.22', '1.0.23'].includes(adopted.version), 'the adopted AU pack carries the 1.0.9 member from 1.0.9 on (1.0.10 to 1.0.13 keep it)');
    assert.deepStrictEqual(asks.asksOf(adopted, 'cash').find((q) => q.key === 'basis_ground').options.map((o) => o.value), ['small_business_entity', 'no_business_under_2m', 'receipts_method', 'commissioner_kind']);
    assert.ok(!keysOf(adopted, 'accrual').includes('basis_ground'));
    const limit = 1000000000;
    const at = (previous, likely) => CG.warningsOf(adopted, { basis: 'cash', basis_ground: 'small_business_entity' }, { previous_year_minor: previous, likely_year_minor: likely });
    assert.strictEqual(at(limit, limit).length, 1, 'at the limit warns (the Act says less than A$10m)');
    assert.strictEqual(at(limit - 1, limit).length, 0, 'one under in one year does not');
    assert.strictEqual(CG.warningsOf(adopted, { basis: 'cash' }, null)[0].code, 'cash_basis_ground_missing');
    assert.strictEqual(CG.warningsOf(adopted, { basis: 'cash', basis_ground: 'no_business_under_2m' }, { previous_year_minor: 200000000, likely_year_minor: 200000000 }).length, 0, 'at A$2m does not warn (the Act says does not exceed)');
  });
  await t('cash with NO ground is ALLOWED (warn only) and the answer carries the pack warning', () => {
    const kept = asks.mergeAsked({}, { basis: 'cash' }, fake);
    assert.deepStrictEqual(kept.asked, { basis: 'cash' });
    const warnings = CG.warningsOf(fake, kept.asked, null);
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(warnings[0].code, 'cash_basis_ground_missing');
    assert.ok(warnings[0].words.length > 0);
  });
  await t('a ground is stored beside the basis; an unknown ground id is refused through the ONE refuse (COUNTRY_SETUP_BAD), no new code; a ground on accrual is not asked', () => {
    assert.deepStrictEqual(asks.mergeAsked({}, { basis: 'cash', basis_ground: 'receipts_method' }, fake).asked, { basis: 'cash', basis_ground: 'receipts_method' });
    assert.throws(() => asks.mergeAsked({}, { basis: 'cash', basis_ground: 'my_own_ground' }, fake), (e) => e.code === 'COUNTRY_SETUP_BAD' && e.status === 400 && e.field === 'particulars.basis_ground');
    assert.throws(() => asks.mergeAsked({}, { basis: 'accrual', basis_ground: 'receipts_method' }, fake), (e) => e.code === 'COUNTRY_SETUP_BAD');
    assert.deepStrictEqual(asks.mergeAsked({ basis: 'cash', basis_ground: 'receipts_method' }, { basis_ground: '' }, fake).asked, { basis: 'cash' }, 'a null or blank clears it');
    assert.deepStrictEqual(asks.mergeAsked({ basis: 'cash', basis_ground: 'receipts_method' }, { basis: 'accrual' }, fake).asked, { basis: 'accrual' }, 'back on accrual: the ground is not kept');
    assert.deepStrictEqual(asks.askedOf({ basis: 'cash', basis_ground: 'not_a_ground' }, fake), { basis: 'cash' });
  });
  await t('both limits over warns; one under does not; unknown (null) turnover never warns on a limit; receipts_method never warns on a limit', () => {
    const over = { previous_year_minor: 1000000001, likely_year_minor: 1000000001 };
    const w = CG.warningsOf(fake, { basis: 'cash', basis_ground: 'small_business_entity' }, over);
    assert.strictEqual(w.length, 1);
    assert.strictEqual(w[0].code, 'cash_basis_limit');
    assert.ok(w[0].words.length > 0);
    assert.deepStrictEqual(CG.warningsOf(fake, { basis: 'cash', basis_ground: 'small_business_entity' }, { previous_year_minor: 1000000001, likely_year_minor: 5 }), []);
    assert.deepStrictEqual(CG.warningsOf(fake, { basis: 'cash', basis_ground: 'small_business_entity' }, { previous_year_minor: 5, likely_year_minor: 1000000001 }), []);
    assert.deepStrictEqual(CG.warningsOf(fake, { basis: 'cash', basis_ground: 'small_business_entity' }, { previous_year_minor: null, likely_year_minor: null }), []);
    assert.deepStrictEqual(CG.warningsOf(fake, { basis: 'cash', basis_ground: 'receipts_method' }, over), []);
    assert.deepStrictEqual(CG.warningsOf(fake, { basis: 'accrual' }, over), [], 'an accrual shop is never warned');
  });
  await t('the pack own words are shown exactly as the pack gives them (nothing is added)', () => {
    const lax = Object.assign({}, fake, { returns: Object.assign({}, fake.returns, { basis: Object.assign({}, fake.returns.basis, { eligibility: () => ({ ok: true, warn: true, code: 'cash_basis_limit', words: 'Your sales are over the limit.' }) }) }) });
    const w = CG.warningsOf(lax, { basis: 'cash', basis_ground: 'small_business_entity' }, { previous_year_minor: 1, likely_year_minor: 1 });
    assert.strictEqual(w[0].words, 'Your sales are over the limit.');
  });

  await t('the saved profile carries the warnings ON the basis_ground question (no new answer key, no route change), words in its why; an accrual profile is untouched', () => {
    const warnings = CG.warningsOf(fake, { basis: 'cash' }, null);
    const painted = CG.paintWarnings({ asks: asks.asksForShop(fake, true, 'cash'), asked: { basis: 'cash' } }, warnings);
    const ask = painted.asks.find((q) => q.key === 'basis_ground');
    assert.deepStrictEqual(ask.warnings, warnings);
    assert.ok(ask.why.includes(warnings[0].words));
    const accrual = { asks: asks.asksForShop(fake, true, 'accrual') };
    assert.deepStrictEqual(CG.paintWarnings(accrual, []).asks, asks.asksForShop(fake, true, 'accrual'));
  });

  /* ── the own-turnover reader: ONE reader (the BAS return door on the ACCRUAL reading), a lower bound of aggregated turnover, ex-GST ── */
  const row = (role, cr, dr) => ({ role, cr_minor: cr || 0, dr_minor: dr || 0 });
  const turnover = (rows, shopCurrency) => CG.turnoverOf(real, rows, shopCurrency || 'AUD');
  await t('turnover reader: a taxed sale counts its ex-GST amount (G1 less 1A); the GST itself is not turnover', () => {
    assert.strictEqual(turnover([row('sales', 100000), row('gst_collected', 10000)]), 100000);
  });
  await t('turnover reader: a credit-noted sale nets off; a reversed sale (debit and credit) nets to nothing', () => {
    assert.strictEqual(turnover([row('sales', 100000), row('gst_collected', 10000), row('sales_returns', 0, 40000), row('gst_collected', 0, 4000)]), 60000);
    assert.strictEqual(turnover([row('sales', 100000), row('sales', 0, 100000), row('gst_collected', 10000), row('gst_collected', 0, 10000)]), 0);
  });
  await t('turnover reader: a GST-free sale and an input-taxed sale count (they are in the GST turnover); GST on them is nil', () => {
    assert.strictEqual(turnover([row('sales_gst_free', 50000)]), 50000);
    assert.strictEqual(turnover([row('sales_input_taxed', 70000)]), 70000);
  });
  await t('turnover reader: move-in history is opening balances, not sales — excluded as the BAS excludes them', () => {
    assert.strictEqual(turnover([row('opening_balance', 9999999), row('equity', 8888888), row('sales', 1000), row('gst_collected', 100)]), 1000);
  });
  await t('turnover reader: a shop whose books are not in the pack currency answers NULL (unknown), never minor units of another currency against a dollar limit', () => {
    assert.strictEqual(turnover([row('sales', 100000), row('gst_collected', 10000)], 'USD'), null);
  });
  await t('turnover reader: a shop with under a year of books is a LOWER BOUND (what its books hold), and no books at all is 0, never refused', () => {
    assert.strictEqual(turnover([row('sales', 2500), row('gst_collected', 250)]), 2500);
    assert.strictEqual(turnover([]), 0);
  });
  await t('turnover reader: a cash shop reads the ACCRUAL figure: the pack cash reader is never called, an unpaid invoice is turnover', () => {
    const rows = [row('sales', 100000), row('gst_collected', 10000)];
    const spied = Object.assign({}, real, { returns: Object.assign({}, real.returns, { basis: Object.assign({}, real.returns.basis, { read: () => { throw new Error('the cash reader was called'); } }) }) });
    assert.strictEqual(CG.turnoverOf(spied, rows, 'AUD'), 100000);
  });
  await t('optionsFor: the explicit accrual option reads accrual even for a shop held on cash; without it the same shop on a pack that cannot read cash is refused (so the flag is what decides)', async () => {
    const held = handleOf({ basis: 'cash' });
    assert.deepStrictEqual(await TB.optionsFor(held, 'e', {}, { returns: {} }, { start: '2026-10-01', end: '2026-12-31', accrual: true }), {});
    const refused = await TB.optionsFor(held, 'e', {}, { returns: {} }, { start: '2026-10-01', end: '2026-12-31' });
    assert.ok(refused.refusal);
  });
  await t('the income-year windows come from the pack own year start: previous year and year to date (AU July start)', () => {
    const w = CG.windowsOf(real, '2026-12-10');
    assert.deepStrictEqual(w, { previous: { start: '2025-07-01', end: '2026-06-30' }, current: { start: '2026-07-01', end: '2026-12-10' } });
  });

  /* ── the To do line ── */
  await t('To do: a cash shop with no stored ground gets the cash_basis_ground line; it closes once a ground is stored; accrual shops and old packs get none; no figure and no refusal', async () => {
    const lines = async (asked, pack) => CG.todoLines(handleOf(asked), 'e', pack || fake);
    const open = await lines({ basis: 'cash' });
    assert.strictEqual(open.length, 1);
    assert.strictEqual(open[0].kind, 'cash_basis_ground');
    assert.ok(open[0].words && open[0].action && open[0].action.screen);
    assert.strictEqual((await lines({ basis: 'cash', basis_ground: 'receipts_method' })).length, 0);
    assert.strictEqual((await lines({ basis: 'accrual' })).length, 0);
    assert.strictEqual((await lines(undefined)).length, 0);
    assert.strictEqual((await lines({ basis: 'cash' }, real)).length, 0, 'a pack before 1.0.9: behaves as today');
    assert.ok(require('../lib/books-todo').KINDS.includes('cash_basis_ground'));
  });
  await t('storage: the ground is kept with a dated, append-only history beside basis_history (no row is rewritten)', () => {
    const first = CG.historyWith({}, 'receipts_method', '2026-12-10');
    assert.deepStrictEqual(first, [{ from: '2026-12-10', ground: 'receipts_method' }]);
    const second = CG.historyWith({ basis_ground_history: first }, 'small_business_entity', '2027-01-05');
    assert.deepStrictEqual(second, [{ from: '2026-12-10', ground: 'receipts_method' }, { from: '2027-01-05', ground: 'small_business_entity' }]);
    assert.deepStrictEqual(CG.historyWith({ basis_ground_history: second }, 'small_business_entity', '2027-02-01'), second, 'the same ground again adds no row');
  });
  await t('P1-CLOSE-1217 realbooks row 4: a shop whose books are NOT on yet saves its cash ground (no turnover is read, the pack is the setup country\'s); with no ground it warns as before', async () => {
    const off = { query: async () => ({ rows: [] }) }; /* no books_setting row: settingOf answers { enabled:false } with no country (the shop whose books are off) */
    const asked = { basis: 'cash', basis_ground: 'small_business_entity' };
    assert.deepStrictEqual(await CG.setupWarnings(off, 'e1', fake, asked), [], 'books off + a ground: no NO_COUNTRY, no limit warning (no sales to read)');
    const missing = await CG.setupWarnings(off, 'e1', fake, { basis: 'cash' });
    assert.strictEqual(missing.length, 1); assert.strictEqual(missing[0].code, 'cash_basis_ground_missing');
  });
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exitCode = fail ? 1 : 0;
})();
