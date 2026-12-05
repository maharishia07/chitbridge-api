// @guard
/**
 * tests/w28-switch-on-answers.test.cjs — W-28 / W-06 (Walk 2 Dec 2026): the books switch on only when every answer the country's PACK requires is given.
 * Hand: AU (eleven zones, BAS monthly|quarterly, GST basis accrual|cash) with nothing answered → missing = timezone, tax_registration, period, basis (in that order);
 * IN (one zone, one basis, no period choice) with no tax answer → missing = tax_registration only; AE (VAT stagger) with no tax answer and no period → tax_registration, period;
 * all answered → no refusal. Cash basis is `coming`: offered, refused with words (400), never the default. A held BAS frequency reaches the return as { frequency }.
 * Runs on CI (no DB, no network).
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const CS = require('../lib/country-setup');
const M = require('../lib/country-setup-missing');
const A = require('../lib/country-asks');
const regulation = require('../lib/regulation');
const schema = require('../lib/schema');

let ID, GOV;
const h = {
  query: async (sql) => {
    const t = String(sql).trim();
    if (/^SELECT \/\* country-setup \*\/ country, currency_code/.test(t)) return { rows: [ID], rowCount: 1 };
    if (/^SELECT \/\* country-setup \*\/ fy_start_month/.test(t)) return { rows: [GOV], rowCount: 1 };
    throw new Error('w28 test ran unexpected SQL: ' + t.slice(0, 90));
  }
};
const hadColumn = schema.hasColumn;
test.beforeEach(() => { schema.hasColumn = async () => true; CS._reset(); });
test.afterEach(() => { schema.hasColumn = hadColumn; CS._reset(); });
const shop = (country, currency, tz, gov) => {
  ID = { country, currency_code: currency, gstn: null, timezone: tz, policy_flags: {} };
  GOV = Object.assign({ fy_start_month: country === 'AU' ? 7 : 4, tax_registration: null, setup_source: {}, country_setup_at: new Date() }, gov);
};
const fields = async () => {
  try { await M.requireAnswers(h, 'E1'); return []; } catch (e) {
    assert.equal(e.code, 'COUNTRY_SETUP_PENDING'); assert.equal(e.status, 422);
    return e.missing.map((m) => m.field);
  }
};

test('AU, nothing answered: zone, tax registration, BAS period and GST basis are all asked', async () => {
  shop('AU', 'AUD', null);
  assert.deepEqual(await fields(), ['timezone', 'tax_registration', 'period', 'basis']);
});
test('IN, setup saved but no tax answer: ONLY the registration is missing (one zone, one basis, no period choice)', async () => {
  shop('IN', 'INR', 'Asia/Kolkata');
  assert.deepEqual(await fields(), ['tax_registration']);
});
test('AE, no tax answer and no VAT period: both are asked', async () => {
  shop('AE', 'AED', 'Asia/Dubai');
  assert.deepEqual(await fields(), ['tax_registration', 'period']);
});
test('every answer given: the switch is not refused (the same rule for all three)', async () => {
  shop('AU', 'AUD', 'Australia/Sydney', { tax_registration: { registered: false, asked: { period: 'quarterly', basis: 'accrual' } } });
  assert.deepEqual(await fields(), []);
  CS._reset();
  shop('IN', 'INR', 'Asia/Kolkata', { tax_registration: { registered: false } });
  assert.deepEqual(await fields(), []);
  CS._reset();
  shop('AE', 'AED', 'Asia/Dubai', { tax_registration: { registered: false, asked: { period: '4' } } });
  assert.deepEqual(await fields(), []);
});
test('a missing answer is named in the sentence and rides on the error body (the stable ids the web card reads)', async () => {
  shop('AU', 'AUD', 'Australia/Sydney');
  await assert.rejects(() => M.requireAnswers(h, 'E1'), (e) => /tax registration/.test(e.message) && e.missing[0].field === 'tax_registration' && e.missing[0].label === 'Tax registration');
  const spec = require('../lib/books-contract').refusalOf(M.switchOnRefusal({ zones: ['A', 'B'], timezone: null, tax: { registered: null }, asks: [], asked: {} }));
  assert.equal(spec.status, 422);
  assert.equal(spec.code, 'COUNTRY_SETUP_PENDING');
  assert.deepEqual(spec.legacy.missing.map((m) => m.field), ['timezone', 'tax_registration']);
});
test('a read that throws keeps the switch open for the call (the gate pattern); never a 500', async () => {
  shop('AU', 'AUD', null);
  const broken = { query: async () => { throw new Error('boom'); } };
  assert.equal(await M.requireAnswers(broken, 'E2'), null);
});
test('W-06 · AU offers the BAS period and the GST basis from its pack; cash is takeable where the pack reads it (AU 1.0.6) and refused in words where it does not, never the default', () => {
  const pack = regulation.packFor('AU');
  const noCash = Object.assign({}, pack, { returns: Object.assign({}, pack.returns, { basis: undefined }) }); /* a pack that cannot read the cash basis (before 1.0.6) */
  const asks = A.asksOf(pack);
  const period = asks.find((q) => q.key === 'period'), basis = asks.find((q) => q.key === 'basis');
  assert.deepEqual(period.options.map((o) => o.value), ['quarterly', 'monthly']);
  assert.match(period.label, /BAS/);
  assert.deepEqual(basis.options.map((o) => [o.value, !!o.coming]), [['cash', false], ['accrual', false]]);
  assert.deepEqual(A.asksOf(noCash).find((q) => q.key === 'basis').options.map((o) => [o.value, !!o.coming]), [['cash', true], ['accrual', false]]);
  assert.ok(basis.cite && /s\.29/.test(basis.cite));
  assert.deepEqual(A.mergeAsked({}, { basis: 'cash' }, pack).asked, { basis: 'cash' });
  assert.throws(() => A.mergeAsked({}, { basis: 'cash' }, noCash), (e) => e.status === 400 && /not supported yet/.test(e.message));
  assert.deepEqual(A.mergeAsked({}, { period: 'monthly', basis: 'accrual' }, pack).asked, { period: 'monthly', basis: 'accrual' });
  assert.deepEqual(A.asksOf(regulation.packFor('IN')), [], 'India offers one basis and no period choice: it asks nothing');
});
test('a held BAS frequency is the return query { frequency }; an AE stagger stays { stagger }', () => {
  assert.deepEqual(A.returnQueryOf({ period: 'monthly' }, {}, regulation.packFor('AU')), { frequency: 'monthly' });
  assert.deepEqual(A.returnQueryOf({ period: '4' }, {}, regulation.packFor('AE')), { frequency: 'monthly', stagger: '4' });
  assert.deepEqual(A.returnQueryOf({ period: 'monthly' }, { frequency: 'quarterly' }, regulation.packFor('AU')), { frequency: 'quarterly' });
});
test('the route asks the rule: POST /enable calls requireAnswers after the gate', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'books.js'), 'utf8');
  assert.match(src, /countrySetup\.gate\((\w+), ctx\(req\)\); await require\('\.\.\/lib\/country-setup-missing'\)\.requireAnswers\(\1, ctx\(req\)\)/);
});

test('W-41 · a refused setup answer names its field and carries its words (the one renderer), never the generic 400', () => {
  const pack = regulation.packFor('IN');
  assert.throws(() => A.mergeAsked({}, { period: 'monthly' }, pack), (e) => e.status === 400 && e.say === e.message && e.field === 'particulars.period');
  const au = Object.assign({}, regulation.packFor('AU'), { returns: Object.assign({}, regulation.packFor('AU').returns, { basis: undefined }) }); /* AU before 1.0.6: no cash reader */
  assert.throws(() => A.mergeAsked({}, { basis: 'cash' }, au), (e) => e.field === 'particulars.basis' && /not supported yet/.test(e.say));
  const { countrySetupFault } = require('../lib/governance-contract');
  const spec = countrySetupFault(Object.assign(new Error('x'), { say: 'This country does not ask for the period.', status: 400, code: 'COUNTRY_SETUP_BAD', field: 'particulars.period' }), {}, 'generic', 422);
  assert.equal(spec.field, 'particulars.period');
  assert.equal(spec.detail, 'This country does not ask for the period.');
});
