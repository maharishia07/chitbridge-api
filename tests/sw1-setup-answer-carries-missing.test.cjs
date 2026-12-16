// @guard
/**
 * tests/sw1-setup-answer-carries-missing.test.cjs — SWITCH-ON-SILENT-1 (14 Dec 2026): the answer the Switch-on card reads (GET and PUT /governance/country-setup) carries the SAME list the switch refuses with.
 * The fault: sign-up stamps Country setup DONE (SET-38) while tax registration is unanswered, so `done` was true, the card drew a live Switch on, and POST /enable refused it (422 COUNTRY_SETUP_PENDING, missing[]).
 * Hand: a new AU shop stamped at sign-up, registration unanswered → done true AND missing = timezone, tax_registration, period, basis; the refusal's own list is the same list (two carried values compared);
 * answered → [] and /enable's rule passes. IN asks tax registration only; NZ and AE follow their packs. `done` keeps its meaning (the stamp).
 * Runs on CI (no DB, no network).
 * CARD      15-tax-and-country-packs/country-setup-and-country-lab
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const CS = require('../lib/country-setup');
const M = require('../lib/country-setup-missing');
const schema = require('../lib/schema');

let ID, GOV;
const h = {
  query: async (sql) => {
    const t = String(sql).trim();
    if (/^SELECT \/\* country-setup \*\/ country, currency_code/.test(t)) return { rows: [ID], rowCount: 1 };
    if (/^SELECT \/\* country-setup \*\/ fy_start_month/.test(t)) return { rows: [GOV], rowCount: 1 };
    throw new Error('sw1 test ran unexpected SQL: ' + t.slice(0, 90));
  }
};
const hadColumn = schema.hasColumn;
test.beforeEach(() => { schema.hasColumn = async () => true; CS._reset(); });
test.afterEach(() => { schema.hasColumn = hadColumn; CS._reset(); });
/** a shop whose sign-up stamped the setup (country_setup_at set) with the given governance answers */
const stamped = (country, currency, tz, gov) => {
  ID = { country, currency_code: currency, gstn: null, timezone: tz, policy_flags: {} };
  GOV = Object.assign({ fy_start_month: country === 'AU' ? 7 : 4, tax_registration: null, setup_source: {}, country_setup_at: new Date() }, gov);
};
const fieldsOf = (list) => list.map((item) => item.field);
/** what the card reads and what the switch refuses with, for the same shop */
const bothLists = async () => {
  const answer = await CS.profile(h, 'E1', { constitution: false });
  let refusal = [];
  try { await M.requireAnswers(h, 'E1'); } catch (failure) { refusal = failure.missing; }
  return { answer, shown: M.missingOf(answer), refusal };
};

test('AU stamped at sign-up, registration unanswered: done is true (the stamp keeps its meaning) AND the answer lists what the switch will refuse for', async () => {
  stamped('AU', 'AUD', 'Australia/Sydney');
  const { answer, shown, refusal } = await bothLists();
  assert.equal(answer.done, true);
  assert.deepEqual(fieldsOf(shown), ['tax_registration', 'period', 'basis']);
  assert.deepEqual(shown, refusal, 'the card list and the refusal list are the one rule');
});
test('AU answered: the list is empty and the switch is not refused', async () => {
  stamped('AU', 'AUD', 'Australia/Sydney', { tax_registration: { registered: false, asked: { period: 'quarterly', basis: 'accrual' } } });
  const { shown, refusal } = await bothLists();
  assert.deepEqual(shown, []);
  assert.deepEqual(refusal, []);
});
test('IN asks the tax registration and the filing period (pack 1.1.4); NZ and AE the same rule from their own packs', async () => {
  stamped('IN', 'INR', 'Asia/Kolkata');
  assert.deepEqual(fieldsOf((await bothLists()).shown), ['tax_registration', 'period']);
  CS._reset();
  stamped('AE', 'AED', 'Asia/Dubai');
  const ae = await bothLists();
  assert.deepEqual(ae.shown, ae.refusal);
  assert.ok(fieldsOf(ae.shown).includes('tax_registration'));
  CS._reset();
  stamped('NZ', 'NZD', 'Pacific/Auckland');
  const nz = await bothLists();
  assert.deepEqual(nz.shown, nz.refusal);
  assert.ok(fieldsOf(nz.shown).includes('tax_registration'));
});
test('a handle whose every query throws: requireAnswers returns null (the switch stays open, as before this change) and does not throw', async () => {
  const broken = { query: async () => { throw new Error('boom'); } };
  assert.equal(await M.requireAnswers(broken, 'E2'), null);
});
test('both answers of the route (GET and PUT) carry the list from the one rule', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'governance.js'), 'utf8');
  assert.equal((src.match(/missing: require\('\.\.\/lib\/country-setup-missing'\)\.missingOf\((setup|out)\)/g) || []).length, 2);
});
test('a repeated POST /enable on a shop whose books are ALREADY on is not locked out by a question added later (the header of requireAnswers); a switch that cannot be read is asked as off', async () => {
  const hooks = require('../lib/books');
  const real = hooks.settingOf;
  try {
    stamped('AU', 'AUD', 'Australia/Sydney');
    hooks.settingOf = async () => ({ enabled: true, walkin_grain: 'bill' });
    assert.equal(await M.requireAnswers(h, 'E1'), null, 'books already on: nothing is asked again');
    hooks.settingOf = async () => { throw new Error('unread'); };
    await assert.rejects(() => M.requireAnswers(h, 'E1'), (failure) => failure.code === 'COUNTRY_SETUP_PENDING');
    hooks.settingOf = async () => null;
    await assert.rejects(() => M.requireAnswers(h, 'E1'), (failure) => failure.code === 'COUNTRY_SETUP_PENDING');
  } finally { hooks.settingOf = real; }
});
